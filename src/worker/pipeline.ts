import { NonRetryableError } from "cloudflare:workflows";
import type { Page } from "@cloudflare/puppeteer";
import { browserDriver } from "./capture";
import { diffPng } from "./diff";
import type { BuildRow, BuildStatus, Env, ProjectRow, SnapshotRow } from "./env";
import { type Counts, reportToGitHub } from "./github";
import { browserMsToday, limits, recordBrowserTime } from "./limits";
import { getManifest, keys, storybookToken } from "./storage";
import { now, sha256Hex } from "./util";

/** Snapshots per workflow step. A step that fails is retried as a whole, so keep it modest. */
export const CAPTURE_BATCH = 48;
const COMPARE_BATCH = 20;
/** Add this tag to a story (or its meta) to exclude it from visual tests. */
export const SKIP_TAG = "vrt-skip";

export async function getBuild(env: Env, buildId: string): Promise<BuildRow> {
  const build = await env.DB.prepare("SELECT * FROM builds WHERE id = ?").bind(buildId).first<BuildRow>();
  if (!build) throw new Error(`Build ${buildId} not found`);
  return build;
}

async function getProject(env: Env, projectId: string): Promise<ProjectRow> {
  const project = await env.DB.prepare("SELECT * FROM projects WHERE id = ?")
    .bind(projectId)
    .first<ProjectRow>();
  if (!project) throw new Error(`Project ${projectId} not found`);
  return project;
}

interface IndexEntry {
  id: string;
  title: string;
  name: string;
  type?: string;
  tags?: string[];
}

/** Read the Storybook index and queue one snapshot per story and viewport. */
export async function planSnapshots(env: Env, buildId: string): Promise<number> {
  const build = await getBuild(env, buildId);
  const manifest = await getManifest(env, buildId);
  const indexHash = manifest?.["index.json"];
  if (!indexHash) throw new Error("index.json is missing from the uploaded Storybook");
  const indexObj = await env.BUCKET.get(keys.file(build.project_id, indexHash));
  if (!indexObj) throw new Error("index.json was not uploaded");
  const index = (await indexObj.json()) as {
    entries?: Record<string, IndexEntry>;
    stories?: Record<string, IndexEntry>;
  };
  const stories = Object.values(index.entries ?? index.stories ?? {}).filter(
    (e) => (e.type ?? "story") === "story" && !e.tags?.includes(SKIP_TAG),
  );
  if (stories.length === 0) throw new NonRetryableError("The Storybook contains no stories to capture");

  const viewports = JSON.parse(build.viewports) as number[];
  const { maxSnapshotsPerBuild } = limits(env);
  if (stories.length * viewports.length > maxSnapshotsPerBuild) {
    throw new NonRetryableError(
      `This build needs ${stories.length * viewports.length} snapshots (${stories.length} stories x ` +
        `${viewports.length} viewports), above the limit of ${maxSnapshotsPerBuild}. ` +
        "Tag stories with vrt-skip, use fewer viewports, or raise MAX_SNAPSHOTS_PER_BUILD.",
    );
  }
  const insert = env.DB.prepare(
    `INSERT OR IGNORE INTO snapshots (build_id, story_id, title, name, viewport, status)
     VALUES (?, ?, ?, ?, ?, 'queued')`,
  );
  const statements = stories.flatMap((s) =>
    viewports.map((vp) => insert.bind(buildId, s.id, s.title, s.name, vp)),
  );
  for (let i = 0; i < statements.length; i += 100) {
    await env.DB.batch(statements.slice(i, i + 100));
  }
  await reuseIdenticalBuild(env, build);
  const left = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM snapshots WHERE build_id = ? AND status = 'queued'",
  )
    .bind(buildId)
    .first<{ n: number }>();
  return left?.n ?? 0;
}

/**
 * If an earlier build uploaded exactly the same Storybook with the same viewports, its
 * screenshots are this build's screenshots: copy them instead of paying for a second capture.
 * This is the common case for re-runs and for the default-branch build right after a merge.
 */
async function reuseIdenticalBuild(env: Env, build: BuildRow): Promise<void> {
  if (!build.content_hash) return;
  const twin = await env.DB.prepare(
    `SELECT id FROM builds
     WHERE project_id = ? AND content_hash = ? AND id != ?
       AND status IN ('passed', 'pending', 'accepted', 'rejected')
     ORDER BY number DESC LIMIT 1`,
  )
    .bind(build.project_id, build.content_hash, build.id)
    .first<{ id: string }>();
  if (!twin) return;
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE snapshots
       SET status = 'captured', image_hash = p.image_hash, width = p.width, height = p.height
       FROM snapshots AS p
       WHERE snapshots.build_id = ? AND snapshots.status = 'queued'
         AND p.build_id = ? AND p.story_id = snapshots.story_id AND p.viewport = snapshots.viewport
         AND p.image_hash IS NOT NULL AND p.status != 'removed'`,
    ).bind(build.id, twin.id),
    env.DB.prepare("UPDATE builds SET reused_from = ? WHERE id = ?").bind(twin.id, build.id),
  ]);
}

function pngSize(png: Uint8Array): { width: number; height: number } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/**
 * Capture the next batch of queued snapshots of one shard. Each shard is driven by its own
 * browser, so shards run in parallel. Safe to retry: finished rows are no longer queued.
 */
export async function captureBatch(
  env: Env,
  buildId: string,
  shard: { index: number; count: number },
  sessionId: string | null,
): Promise<{ remaining: number; sessionId: string | null }> {
  const build = await getBuild(env, buildId);
  // A newer build of the same branch replaced this one: stop spending on it.
  if (build.status !== "capturing") throw new NonRetryableError(build.error ?? "The build was cancelled");
  const { pages, browserMinutesPerDay } = limits(env);
  const { results: rows } = await env.DB.prepare(
    `SELECT * FROM snapshots WHERE build_id = ? AND status = 'queued' AND id % ? = ?
     ORDER BY viewport, id LIMIT ?`,
  )
    .bind(buildId, shard.count, shard.index, CAPTURE_BATCH)
    .all<SnapshotRow>();
  if (rows.length === 0) return { remaining: 0, sessionId };

  if ((await browserMsToday(env)) >= browserMinutesPerDay * 60_000) {
    throw new NonRetryableError(
      `Today's browser budget of ${browserMinutesPerDay} minutes is used up. Captures resume at ` +
        "00:00 UTC; raise BROWSER_MINUTES_PER_DAY to allow more.",
    );
  }
  const startedAt = Date.now();

  const token = await storybookToken(env, buildId, "capture");
  const base = `${build.origin}/_sb/${buildId}/${token}/iframe.html`;
  const headers =
    env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET
      ? {
          "CF-Access-Client-Id": env.CF_ACCESS_CLIENT_ID,
          "CF-Access-Client-Secret": env.CF_ACCESS_CLIENT_SECRET,
        }
      : undefined;

  const browser = await browserDriver.acquireBrowser(env, sessionId, limits(env).maxConcurrentBrowsers);
  const nextSessionId = browser.sessionId();
  try {
    const queue = [...rows];
    const worker = async () => {
      let page: Page | null = null;
      let pageViewport = 0;
      const freshPage = async (viewport: number) => {
        await page?.close().catch(() => {});
        pageViewport = viewport;
        return browserDriver.openCapturePage(browser, viewport, headers);
      };
      for (let row = queue.shift(); row; row = queue.shift()) {
        // Rows arrive sorted by viewport, so a page is replaced only when the width changes.
        if (!page || pageViewport !== row.viewport) page = await freshPage(row.viewport);
        const target = { url: `${base}?id=${encodeURIComponent(row.story_id)}&viewMode=story` };
        let result = await browserDriver.captureStory(page, target);
        if (!result.ok && result.retryable) {
          // A timeout may come from load, or leave the page stuck: try once more on a fresh page.
          page = await freshPage(row.viewport);
          result = await browserDriver.captureStory(page, target);
        }
        if (!result.ok) {
          await env.DB.prepare("UPDATE snapshots SET status = 'error', error = ? WHERE id = ?")
            .bind(result.error.slice(0, 1000), row.id)
            .run();
          continue;
        }
        const hash = await sha256Hex(result.png);
        // Most snapshots are unchanged, so their image is already stored: skip the write.
        const known = await env.DB.prepare(
          `SELECT 1 FROM snapshots s JOIN builds b ON b.id = s.build_id
           WHERE s.image_hash = ? AND b.project_id = ? LIMIT 1`,
        )
          .bind(hash, build.project_id)
          .first();
        if (!known) {
          await env.BUCKET.put(keys.image(build.project_id, hash), result.png, {
            httpMetadata: { contentType: "image/png" },
          });
        }
        const { width, height } = pngSize(result.png);
        await env.DB.prepare(
          "UPDATE snapshots SET status = 'captured', image_hash = ?, width = ?, height = ? WHERE id = ?",
        )
          .bind(hash, width, height, row.id)
          .run();
      }
      await (page as Page | null)?.close().catch(() => {});
    };
    await Promise.all(Array.from({ length: Math.min(pages, rows.length) }, worker));
  } catch (err) {
    // Do not hand a possibly broken browser to the retry.
    await browser.close().catch(() => {});
    await recordBrowserTime(env, buildId, Date.now() - startedAt);
    throw err;
  }
  await browser.disconnect();
  await recordBrowserTime(env, buildId, Date.now() - startedAt);

  const left = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM snapshots WHERE build_id = ? AND status = 'queued' AND id % ? = ?",
  )
    .bind(buildId, shard.count, shard.index)
    .first<{ n: number }>();
  return { remaining: left?.n ?? 0, sessionId: nextSessionId };
}

/**
 * The baseline is the most recent earlier build, on this branch or on the base branch, whose
 * snapshots are all known-good (no changes, or every change accepted).
 */
export async function chooseBaseline(env: Env, buildId: string): Promise<string | null> {
  const build = await getBuild(env, buildId);
  if (build.status !== "capturing") throw new NonRetryableError(build.error ?? "The build was cancelled");
  const baseline = await env.DB.prepare(
    `SELECT id FROM builds
     WHERE project_id = ? AND number < ? AND status IN ('passed', 'accepted')
       AND branch IN (?, ?)
     ORDER BY number DESC LIMIT 1`,
  )
    .bind(build.project_id, build.number, build.branch, build.base_branch)
    .first<{ id: string }>();
  await env.DB.prepare("UPDATE builds SET status = 'comparing', baseline_build_id = ? WHERE id = ?")
    .bind(baseline?.id ?? null, buildId)
    .run();
  return baseline?.id ?? null;
}

async function readImage(env: Env, projectId: string, hash: string): Promise<Uint8Array | null> {
  const obj = await env.BUCKET.get(keys.image(projectId, hash));
  return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
}

/** Compare the next batch of captured snapshots with the baseline. Returns how many are left. */
export async function compareBatch(env: Env, buildId: string): Promise<number> {
  const build = await getBuild(env, buildId);
  const { results: rows } = await env.DB.prepare(
    "SELECT * FROM snapshots WHERE build_id = ? AND status = 'captured' ORDER BY id LIMIT ?",
  )
    .bind(buildId, COMPARE_BATCH)
    .all<SnapshotRow>();
  if (rows.length === 0) return 0;

  const baselines = new Map<string, string>();
  if (build.baseline_build_id) {
    const { results } = await env.DB.prepare(
      `SELECT story_id, viewport, image_hash FROM snapshots
       WHERE build_id = ? AND status != 'removed' AND image_hash IS NOT NULL
         AND story_id IN (SELECT value FROM json_each(?))`,
    )
      .bind(build.baseline_build_id, JSON.stringify(rows.map((r) => r.story_id)))
      .all<{ story_id: string; viewport: number; image_hash: string }>();
    for (const b of results) baselines.set(`${b.story_id}@${b.viewport}`, b.image_hash);
  }

  const update = env.DB.prepare(
    "UPDATE snapshots SET status = ?, baseline_hash = ?, diff_hash = ?, diff_pixels = ? WHERE id = ?",
  );
  for (const row of rows) {
    const baselineHash = baselines.get(`${row.story_id}@${row.viewport}`) ?? null;
    if (!baselineHash) {
      await update.bind("new", null, null, null, row.id).run();
      continue;
    }
    if (baselineHash === row.image_hash) {
      await update.bind("unchanged", baselineHash, null, 0, row.id).run();
      continue;
    }
    const [before, after] = await Promise.all([
      readImage(env, build.project_id, baselineHash),
      readImage(env, build.project_id, row.image_hash ?? ""),
    ]);
    if (!before || !after) {
      await update.bind("new", null, null, null, row.id).run();
      continue;
    }
    const diff = diffPng(before, after);
    if (!diff.diffPng) {
      await update.bind("unchanged", baselineHash, null, 0, row.id).run();
      continue;
    }
    const diffHash = await sha256Hex(diff.diffPng);
    await env.BUCKET.put(keys.image(build.project_id, diffHash), diff.diffPng, {
      httpMetadata: { contentType: "image/png" },
    });
    await update.bind("changed", baselineHash, diffHash, diff.diffPixels, row.id).run();
  }

  const left = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM snapshots WHERE build_id = ? AND status = 'captured'",
  )
    .bind(buildId)
    .first<{ n: number }>();
  return left?.n ?? 0;
}

/** Record stories that disappeared, auto-accept on the default branch, and settle the status. */
export async function finishBuild(env: Env, buildId: string): Promise<void> {
  const build = await getBuild(env, buildId);
  const project = await getProject(env, build.project_id);
  if (build.baseline_build_id) {
    await env.DB.prepare(
      `INSERT OR IGNORE INTO snapshots (build_id, story_id, title, name, viewport, status, baseline_hash)
       SELECT ?, b.story_id, b.title, b.name, b.viewport, 'removed', b.image_hash
       FROM snapshots b
       WHERE b.build_id = ? AND b.status != 'removed' AND b.image_hash IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM snapshots c
           WHERE c.build_id = ? AND c.story_id = b.story_id AND c.viewport = b.viewport
         )`,
    )
      .bind(buildId, build.baseline_build_id, buildId)
      .run();
  }
  if (build.branch === project.default_branch) {
    // What lands on the default branch was already reviewed on its pull request.
    await env.DB.prepare(
      `UPDATE snapshots SET review = 'accepted', reviewed_by = 'auto (default branch)', reviewed_at = ?
       WHERE build_id = ? AND status IN ('changed', 'new') AND review IS NULL`,
    )
      .bind(now(), buildId)
      .run();
  }
  await settleBuild(env, buildId);
}

export async function countSnapshots(env: Env, buildId: string): Promise<Counts> {
  const { results } = await env.DB.prepare(
    "SELECT status, review, COUNT(*) AS n FROM snapshots WHERE build_id = ? GROUP BY status, review",
  )
    .bind(buildId)
    .all<{ status: string; review: string | null; n: number }>();
  const counts: Counts = {
    total: 0,
    unchanged: 0,
    changed: 0,
    new: 0,
    removed: 0,
    error: 0,
    accepted: 0,
    rejected: 0,
    unreviewed: 0,
  };
  for (const { status, review, n } of results) {
    if (status !== "removed") counts.total += n;
    if (status in counts) counts[status as "unchanged" | "changed" | "new" | "removed" | "error"] += n;
    if (status === "changed" || status === "new") {
      if (review === "accepted") counts.accepted += n;
      else if (review === "rejected") counts.rejected += n;
      else counts.unreviewed += n;
    }
  }
  return counts;
}

export function statusFromCounts(counts: Counts): BuildStatus {
  if (counts.error > 0) return "failed";
  if (counts.changed + counts.new === 0) return "passed";
  if (counts.rejected > 0) return "rejected";
  if (counts.unreviewed === 0) return "accepted";
  return "pending";
}

export function buildUrl(build: BuildRow): string {
  return `${build.origin}/builds/${build.id}`;
}

/** Derive the build status from its snapshots, persist it and report it. Called after every review. */
export async function settleBuild(env: Env, buildId: string): Promise<BuildRow> {
  const counts = await countSnapshots(env, buildId);
  const status = statusFromCounts(counts);
  const error =
    status === "failed"
      ? `${counts.error} ${counts.error === 1 ? "story" : "stories"} failed to render`
      : null;
  await env.DB.prepare(
    "UPDATE builds SET status = ?, error = ?, finished_at = COALESCE(finished_at, ?) WHERE id = ?",
  )
    .bind(status, error, now(), buildId)
    .run();
  const build = await getBuild(env, buildId);
  await reportToGitHub(env, await getProject(env, build.project_id), build, counts, buildUrl(build));
  return build;
}

export const isReviewable = (build: BuildRow) => ["pending", "accepted", "rejected"].includes(build.status);

/**
 * Record a verdict on changed or new snapshots and settle the build again. Without ids the
 * verdict applies to everything that is still undecided; `null` withdraws a verdict.
 */
export async function reviewSnapshots(
  env: Env,
  buildId: string,
  opts: { snapshotIds?: number[]; review: "accepted" | "rejected" | null; reviewer: string },
): Promise<BuildRow> {
  const { snapshotIds, review, reviewer } = opts;
  const scope = snapshotIds
    ? "AND id IN (SELECT value FROM json_each(?))"
    : "AND review IS NULL AND ? IS NOT NULL";
  await env.DB.prepare(
    `UPDATE snapshots SET review = ?, reviewed_by = ?, reviewed_at = ?
     WHERE build_id = ? AND status IN ('changed', 'new') ${scope}`,
  )
    .bind(
      review,
      review ? reviewer : null,
      review ? now() : null,
      buildId,
      snapshotIds ? JSON.stringify(snapshotIds) : "all",
    )
    .run();
  return settleBuild(env, buildId);
}

export async function failBuild(env: Env, buildId: string, message: string): Promise<void> {
  // Already failed on purpose (superseded by a newer build): keep that reason, report nothing.
  if ((await getBuild(env, buildId)).status === "failed") return;
  await env.DB.prepare("UPDATE builds SET status = 'failed', error = ?, finished_at = ? WHERE id = ?")
    .bind(message.slice(0, 1000), now(), buildId)
    .run();
  const build = await getBuild(env, buildId);
  const counts = await countSnapshots(env, buildId);
  await reportToGitHub(env, await getProject(env, build.project_id), build, counts, buildUrl(build));
}

export async function reportStarted(env: Env, buildId: string): Promise<void> {
  const build = await getBuild(env, buildId);
  const counts = await countSnapshots(env, buildId);
  await reportToGitHub(env, await getProject(env, build.project_id), build, counts, buildUrl(build));
}
