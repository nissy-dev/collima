import { NonRetryableError } from "cloudflare:workflows";
import type { Page } from "@cloudflare/puppeteer";
import { browserDriver } from "./capture";
import { diffPng } from "./diff";
import type { BuildRow, BuildStatus, Env, ProjectRow, SnapshotRow } from "./env";
import { type Counts, reportToGitHub } from "./github";
import { browserMsToday, limits, recordBrowserTime } from "./limits";
import { getManifest, keys, storybookToken } from "./storage";
import { now, sha256Hex } from "./util";

/** A failed workflow step is retried as a whole. */
export const CAPTURE_BATCH = 48;
const COMPARE_BATCH = 20;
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

async function storeCapture(
  env: Env,
  projectId: string,
  snapshotId: number,
  result: Awaited<ReturnType<typeof browserDriver.captureStory>>,
): Promise<void> {
  if (!result.ok) {
    await env.DB.prepare("UPDATE snapshots SET status = 'error', error = ? WHERE id = ?")
      .bind(result.error.slice(0, 1000), snapshotId)
      .run();
    return;
  }
  const hash = await sha256Hex(result.png);
  const imageAlreadyStored = await env.DB.prepare(
    `SELECT 1 FROM snapshots s JOIN builds b ON b.id = s.build_id
     WHERE s.image_hash = ? AND b.project_id = ? LIMIT 1`,
  )
    .bind(hash, projectId)
    .first();
  if (!imageAlreadyStored) {
    await env.BUCKET.put(keys.image(projectId, hash), result.png, {
      httpMetadata: { contentType: "image/png" },
    });
  }
  const { width, height } = pngSize(result.png);
  await env.DB.prepare(
    "UPDATE snapshots SET status = 'captured', image_hash = ?, width = ?, height = ? WHERE id = ?",
  )
    .bind(hash, width, height, snapshotId)
    .run();
}

export async function captureBatch(
  env: Env,
  buildId: string,
  shard: { index: number; count: number },
  sessionId: string | null,
): Promise<{ remaining: number; sessionId: string | null }> {
  const build = await getBuild(env, buildId);
  // No longer capturing, so do not spend. See spec/build-lifecycle.ts.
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
  const closeBrokenBrowser = () => browser.close().catch(() => {});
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
        if (!page || pageViewport !== row.viewport) page = await freshPage(row.viewport);
        const target = { url: `${base}?id=${encodeURIComponent(row.story_id)}&viewMode=story` };
        let result = await browserDriver.captureStory(page, target);
        const pageMayBeStuck = !result.ok && result.retryable;
        if (pageMayBeStuck) {
          page = await freshPage(row.viewport);
          result = await browserDriver.captureStory(page, target);
        }
        await storeCapture(env, build.project_id, row.id, result);
      }
      await (page as Page | null)?.close().catch(() => {});
    };
    await Promise.all(Array.from({ length: Math.min(pages, rows.length) }, worker));
  } catch (err) {
    await closeBrokenBrowser();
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

export async function chooseBaseline(env: Env, buildId: string): Promise<string | null> {
  const build = await getBuild(env, buildId);
  // One statement while still capturing, so a failed build cannot revive. See spec/build-lifecycle.ts.
  const moved = await env.DB.prepare(
    `UPDATE builds SET status = 'comparing', baseline_build_id = (
       SELECT b.id FROM builds b
       WHERE b.project_id = ?1 AND b.number < ?2 AND b.status IN ('passed', 'accepted')
         AND b.branch IN (?3, ?4)
       ORDER BY b.number DESC LIMIT 1
     )
     WHERE id = ?5 AND status = 'capturing'
     RETURNING baseline_build_id`,
  )
    .bind(build.project_id, build.number, build.branch, build.base_branch, buildId)
    .first<{ baseline_build_id: string | null }>();
  if (moved) return moved.baseline_build_id;
  const current = await getBuild(env, buildId);
  if (current.status === "comparing") return current.baseline_build_id;
  throw cancelledError(current);
}

const cancelledError = (build: BuildRow) => new NonRetryableError(build.error ?? "The build was cancelled");

async function cancelled(env: Env, buildId: string): Promise<NonRetryableError> {
  return cancelledError(await getBuild(env, buildId));
}

async function readImage(env: Env, projectId: string, hash: string): Promise<Uint8Array | null> {
  const obj = await env.BUCKET.get(keys.image(projectId, hash));
  return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
}

interface Comparison {
  status: "new" | "unchanged" | "changed";
  baselineHash: string | null;
  diffHash: string | null;
  diffPixels: number | null;
}

async function compareSnapshot(
  env: Env,
  projectId: string,
  imageHash: string,
  baselineHash: string | null,
): Promise<Comparison> {
  const added: Comparison = { status: "new", baselineHash: null, diffHash: null, diffPixels: null };
  if (!baselineHash) return added;
  const unchanged: Comparison = { status: "unchanged", baselineHash, diffHash: null, diffPixels: 0 };
  if (baselineHash === imageHash) return unchanged;
  const [before, after] = await Promise.all([
    readImage(env, projectId, baselineHash),
    readImage(env, projectId, imageHash),
  ]);
  if (!before || !after) return added;
  const diff = diffPng(before, after);
  if (!diff.diffPng) return unchanged;
  const diffHash = await sha256Hex(diff.diffPng);
  await env.BUCKET.put(keys.image(projectId, diffHash), diff.diffPng, {
    httpMetadata: { contentType: "image/png" },
  });
  return { status: "changed", baselineHash, diffHash, diffPixels: diff.diffPixels };
}

export async function compareBatch(env: Env, buildId: string): Promise<number> {
  const build = await getBuild(env, buildId);
  if (build.status !== "comparing") throw await cancelled(env, buildId);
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
    const c = await compareSnapshot(env, build.project_id, row.image_hash ?? "", baselineHash);
    await update.bind(c.status, c.baselineHash, c.diffHash, c.diffPixels, row.id).run();
  }

  const left = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM snapshots WHERE build_id = ? AND status = 'captured'",
  )
    .bind(buildId)
    .first<{ n: number }>();
  return left?.n ?? 0;
}

async function acceptChangesReviewedOnPullRequest(env: Env, buildId: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE snapshots SET review = 'accepted', reviewed_by = 'auto (default branch)', reviewed_at = ?
     WHERE build_id = ? AND status IN ('changed', 'new') AND review IS NULL`,
  )
    .bind(now(), buildId)
    .run();
}

export async function finishBuild(env: Env, buildId: string): Promise<void> {
  const build = await getBuild(env, buildId);
  if (FINISHED.includes(build.status)) return;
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
  if (build.branch === project.default_branch) await acceptChangesReviewedOnPullRequest(env, buildId);
  if (!(await settleBuild(env, buildId, ["comparing"]))) throw await cancelled(env, buildId);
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

export function buildUrl(build: BuildRow): string {
  return `${build.origin}/builds/${build.id}`;
}

const REVIEWABLE: BuildStatus[] = ["pending", "accepted", "rejected"];
const FINISHED: BuildStatus[] = ["passed", ...REVIEWABLE];

/**
 * Counts the snapshots and writes the status they give in one statement, only while the status is in
 * `from`, so that a verdict written meanwhile cannot be overwritten. See spec/build-lifecycle.ts.
 */
export async function settleBuild(env: Env, buildId: string, from: BuildStatus[]): Promise<BuildRow | null> {
  const build = await env.DB.prepare(
    `UPDATE builds SET status = settled.status, error = settled.error,
                       finished_at = COALESCE(finished_at, ?1)
     FROM (
       SELECT
         CASE
           WHEN errors > 0 THEN 'failed'
           WHEN changes = 0 THEN 'passed'
           WHEN rejected > 0 THEN 'rejected'
           WHEN unreviewed = 0 THEN 'accepted'
           ELSE 'pending'
         END AS status,
         CASE
           WHEN errors = 0 THEN NULL
           WHEN errors = 1 THEN '1 story failed to render'
           ELSE errors || ' stories failed to render'
         END AS error
       FROM (
         SELECT
           COALESCE(SUM(status = 'error'), 0) AS errors,
           COALESCE(SUM(status IN ('changed', 'new')), 0) AS changes,
           COALESCE(SUM(status IN ('changed', 'new') AND review = 'rejected'), 0) AS rejected,
           COALESCE(SUM(status IN ('changed', 'new') AND COALESCE(review, '') NOT IN ('accepted', 'rejected')), 0)
             AS unreviewed
         FROM snapshots WHERE build_id = ?2
       )
     ) AS settled
     WHERE builds.id = ?2 AND builds.status IN (SELECT value FROM json_each(?3))
     RETURNING *`,
  )
    .bind(now(), buildId, JSON.stringify(from))
    .first<BuildRow>();
  if (!build) return null;
  const counts = await countSnapshots(env, buildId);
  await reportToGitHub(env, await getProject(env, build.project_id), build, counts, buildUrl(build));
  return build;
}

export const isReviewable = (build: BuildRow) => REVIEWABLE.includes(build.status);

export async function reviewSnapshots(
  env: Env,
  buildId: string,
  opts: { snapshotIds?: number[]; review: "accepted" | "rejected" | null; reviewer: string },
): Promise<BuildRow> {
  const { snapshotIds, review, reviewer } = opts;
  const withdrawing = review === null;
  const namedIds = "AND id IN (SELECT value FROM json_each(?))";
  const undecidedOnly = "AND review IS NULL AND ? IS NOT NULL";
  const scope = snapshotIds ? namedIds : undecidedOnly;
  const notNullSentinel = "all";
  await env.DB.prepare(
    `UPDATE snapshots SET review = ?, reviewed_by = ?, reviewed_at = ?
     WHERE build_id = ? AND status IN ('changed', 'new') ${scope}`,
  )
    .bind(
      review,
      withdrawing ? null : reviewer,
      withdrawing ? null : now(),
      buildId,
      snapshotIds ? JSON.stringify(snapshotIds) : notNullSentinel,
    )
    .run();
  return (await settleBuild(env, buildId, REVIEWABLE)) ?? getBuild(env, buildId);
}

/** Fails only a build in progress: a finished build stays as it is, a failed one keeps its reason. */
export async function failBuild(env: Env, buildId: string, message: string): Promise<void> {
  const build = await env.DB.prepare(
    `UPDATE builds SET status = 'failed', error = ?, finished_at = ?
     WHERE id = ? AND status IN ('capturing', 'comparing')
     RETURNING *`,
  )
    .bind(message.slice(0, 1000), now(), buildId)
    .first<BuildRow>();
  if (!build) return;
  const counts = await countSnapshots(env, buildId);
  await reportToGitHub(env, await getProject(env, build.project_id), build, counts, buildUrl(build));
}

export async function reportStarted(env: Env, buildId: string): Promise<void> {
  const build = await getBuild(env, buildId);
  const counts = await countSnapshots(env, buildId);
  await reportToGitHub(env, await getProject(env, build.project_id), build, counts, buildUrl(build));
}
