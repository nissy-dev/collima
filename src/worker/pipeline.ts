import { NonRetryableError } from "cloudflare:workflows";
import type { Page } from "@cloudflare/puppeteer";
import { browserDriver, type CaptureResult } from "./capture";
import { diffPng } from "./diff";
import type {
  BuildRow,
  BuildStatus,
  Env,
  ProjectRow,
  SnapshotRow,
} from "./env";
import { type Counts, reportToGitHub } from "./github";
import { browserMsToday, DAY_MS, limits, recordBrowserTime } from "./limits";
import { getManifest, type ImageKind, keys, storybookToken } from "./storage";
import { now, sha256Hex } from "./util";

/** A failed workflow step is retried as a whole. */
export const CAPTURE_BATCH = 48;
const COMPARE_BATCH = 20;
const REMOVED_COPY_BATCH = 100;
export const SKIP_TAG = "vrt-skip";

export async function getBuild(env: Env, buildId: string): Promise<BuildRow> {
  const build = await env.DB.prepare("SELECT * FROM builds WHERE id = ?")
    .bind(buildId)
    .first<BuildRow>();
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

export async function planSnapshots(
  env: Env,
  buildId: string,
): Promise<number> {
  const build = await getBuild(env, buildId);
  const manifest = await getManifest(env, buildId);
  const indexHash = manifest?.["index.json"];
  if (!indexHash)
    throw new Error("index.json is missing from the uploaded Storybook");
  const indexObj = await env.BUCKET.get(keys.file(build.project_id, indexHash));
  if (!indexObj) throw new Error("index.json was not uploaded");
  const index = (await indexObj.json()) as {
    entries?: Record<string, IndexEntry>;
    stories?: Record<string, IndexEntry>;
  };
  const stories = Object.values(index.entries ?? index.stories ?? {}).filter(
    (e) => (e.type ?? "story") === "story" && !e.tags?.includes(SKIP_TAG),
  );
  if (stories.length === 0)
    throw new NonRetryableError("The Storybook contains no stories to capture");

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
      `UPDATE snapshots SET copy_from = p.id
       FROM snapshots AS p
       WHERE snapshots.build_id = ? AND snapshots.status = 'queued'
         AND p.build_id = ? AND p.story_id = snapshots.story_id AND p.viewport = snapshots.viewport
         AND p.image_hash IS NOT NULL AND p.status != 'removed'`,
    ).bind(build.id, twin.id),
    env.DB.prepare("UPDATE builds SET reused_from = ? WHERE id = ?").bind(
      twin.id,
      build.id,
    ),
  ]);
}

function pngSize(png: Uint8Array): { width: number; height: number } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

type Browser = Awaited<ReturnType<typeof browserDriver.acquireBrowser>>;
type CaptureHeaders = Parameters<typeof browserDriver.openCapturePage>[2];

const PNG = { httpMetadata: { contentType: "image/png" } };

async function storeCapture(
  env: Env,
  buildId: string,
  snapshotId: number,
  result: Awaited<ReturnType<typeof browserDriver.captureStory>>,
): Promise<void> {
  if (!result.ok) {
    await env.DB.prepare(
      "UPDATE snapshots SET status = 'error', error = ? WHERE id = ?",
    )
      .bind(result.error.slice(0, 1000), snapshotId)
      .run();
    return;
  }
  const hash = await sha256Hex(result.png);
  await env.BUCKET.put(
    keys.snapshotImage(buildId, snapshotId, "current"),
    result.png,
    PNG,
  );
  const { width, height } = pngSize(result.png);
  await env.DB.prepare(
    "UPDATE snapshots SET status = 'captured', image_hash = ?, width = ?, height = ? WHERE id = ?",
  )
    .bind(hash, width, height, snapshotId)
    .run();
}

interface ImageSource {
  build_id: string;
  image_hash: string | null;
  width: number | null;
  height: number | null;
}

/** Copies the current image of snapshot `sourceId` to `dest`. Returns null when the source image is gone. */
async function copyImage(
  env: Env,
  dest: { buildId: string; snapshotId: number; kind: ImageKind },
  sourceId: number,
): Promise<ImageSource | null> {
  const source = await env.DB.prepare(
    "SELECT build_id, image_hash, width, height FROM snapshots WHERE id = ?",
  )
    .bind(sourceId)
    .first<ImageSource>();
  if (!source) return null;
  const obj = await env.BUCKET.get(
    keys.snapshotImage(source.build_id, sourceId, "current"),
  );
  if (!obj) return null;
  await env.BUCKET.put(
    keys.snapshotImage(dest.buildId, dest.snapshotId, dest.kind),
    await obj.arrayBuffer(),
    PNG,
  );
  return source;
}

const clearCopy = (env: Env, snapshotId: number) =>
  env.DB.prepare("UPDATE snapshots SET copy_from = NULL WHERE id = ?")
    .bind(snapshotId)
    .run();

/** Copies the screenshots of a reused build. Returns the rows that still need a browser. */
async function copyReused(
  env: Env,
  rows: SnapshotRow[],
): Promise<SnapshotRow[]> {
  const toCapture: SnapshotRow[] = [];
  for (const row of rows) {
    if (
      row.copy_from === null ||
      !(await copyReusedRow(env, row, row.copy_from))
    )
      toCapture.push(row);
  }
  return toCapture;
}

async function copyReusedRow(
  env: Env,
  row: SnapshotRow,
  sourceId: number,
): Promise<boolean> {
  const source = await copyImage(
    env,
    { buildId: row.build_id, snapshotId: row.id, kind: "current" },
    sourceId,
  );
  if (!source) {
    await clearCopy(env, row.id);
    return false;
  }
  await env.DB.prepare(
    "UPDATE snapshots SET status = 'captured', image_hash = ?, width = ?, height = ?, copy_from = NULL WHERE id = ?",
  )
    .bind(source.image_hash, source.width, source.height, row.id)
    .run();
  return true;
}

export async function captureBatch(
  env: Env,
  buildId: string,
  shard: { index: number; count: number },
  sessionId: string | null,
): Promise<{ remaining: number; sessionId: string | null }> {
  const build = await getBuild(env, buildId);
  // No longer capturing, so do not spend. See spec/build-lifecycle.ts.
  if (build.status !== "capturing")
    throw new NonRetryableError(build.error ?? "The build was cancelled");
  const { results: rows } = await env.DB.prepare(
    `SELECT * FROM snapshots WHERE build_id = ? AND status = 'queued' AND id % ? = ?
     ORDER BY viewport, id LIMIT ?`,
  )
    .bind(buildId, shard.count, shard.index, CAPTURE_BATCH)
    .all<SnapshotRow>();
  if (rows.length === 0) return { remaining: 0, sessionId };

  const toCapture = await copyReused(env, rows);
  const nextSessionId =
    toCapture.length > 0
      ? await captureInBrowser(env, build, toCapture, sessionId)
      : sessionId;
  const left = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM snapshots WHERE build_id = ? AND status = 'queued' AND id % ? = ?",
  )
    .bind(buildId, shard.count, shard.index)
    .first<{ n: number }>();
  return { remaining: left?.n ?? 0, sessionId: nextSessionId };
}

function captureHeaders(env: Env): CaptureHeaders {
  return env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET
    ? {
        "CF-Access-Client-Id": env.CF_ACCESS_CLIENT_ID,
        "CF-Access-Client-Secret": env.CF_ACCESS_CLIENT_SECRET,
      }
    : undefined;
}

async function captureInBrowser(
  env: Env,
  build: BuildRow,
  rows: SnapshotRow[],
  sessionId: string | null,
): Promise<string | null> {
  const { pages, browserMinutesPerDay, maxConcurrentBrowsers } = limits(env);
  if ((await browserMsToday(env)) >= browserMinutesPerDay * 60_000) {
    throw new NonRetryableError(
      `Today's browser budget of ${browserMinutesPerDay} minutes is used up. Captures resume at ` +
        "00:00 UTC; raise BROWSER_MINUTES_PER_DAY to allow more.",
    );
  }
  if (!build.origin)
    throw new NonRetryableError("The build has no capture origin");
  const startedAt = Date.now();
  const token = await storybookToken(env, build.id, "capture");
  const job = {
    base: `${build.origin}/_sb/${build.id}/${token}/iframe.html`,
    headers: captureHeaders(env),
  };
  const allowedHost = new URL(build.origin).hostname;

  const browser = await browserDriver.acquireBrowser(
    env,
    sessionId,
    maxConcurrentBrowsers,
    allowedHost,
  );
  const nextSessionId = browser.sessionId();
  try {
    const queue = [...rows];
    const lanes = await Promise.allSettled(
      Array.from({ length: Math.min(pages, rows.length) }, () =>
        captureQueue(env, build.id, browser, { ...job, queue }),
      ),
    );
    const failure = lanes.find((lane) => lane.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  } catch (err) {
    const closeReason = await browserDriver.browserCloseReason(
      env,
      nextSessionId,
    );
    await browser.close().catch(() => {});
    if (!closeReason) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`${message} (Browser Run: ${closeReason})`, { cause: err });
  } finally {
    await recordBrowserTime(env, build.id, Date.now() - startedAt);
  }
  await browser.disconnect();
  return nextSessionId;
}

async function captureQueue(
  env: Env,
  buildId: string,
  browser: Browser,
  job: { base: string; headers: CaptureHeaders; queue: SnapshotRow[] },
): Promise<void> {
  let page: Page | null = null;
  let pageViewport = 0;
  const freshPage = async (viewport: number) => {
    if (page) await browserDriver.closeCapturePage(page).catch(() => {});
    pageViewport = viewport;
    return browserDriver.openCapturePage(browser, viewport, job.headers);
  };
  try {
    for (let row = job.queue.shift(); row; row = job.queue.shift()) {
      if (!page || pageViewport !== row.viewport)
        page = await freshPage(row.viewport);
      const target = {
        url: `${job.base}?id=${encodeURIComponent(row.story_id)}&viewMode=story`,
      };
      let result = await captureRow(page, target, row);
      const pageMayBeStuck = !result.ok && result.retryable;
      if (pageMayBeStuck) {
        page = await freshPage(row.viewport);
        result = await captureRow(page, target, row);
      }
      await storeCapture(env, buildId, row.id, result);
    }
  } finally {
    if (page) await browserDriver.closeCapturePage(page).catch(() => {});
  }
}

async function captureRow(
  page: Page,
  target: { url: string },
  row: SnapshotRow,
): Promise<CaptureResult> {
  try {
    return await browserDriver.captureStory(page, target);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`${row.story_id}@${row.viewport}: ${message}`, {
      cause: err,
    });
  }
}

export async function chooseBaseline(
  env: Env,
  buildId: string,
): Promise<string | null> {
  const build = await getBuild(env, buildId);
  // One statement while still capturing, so a failed build cannot revive. See spec/build-lifecycle.ts.
  const moved = await env.DB.prepare(
    `UPDATE builds SET status = 'comparing', baseline_build_id = (
       SELECT b.id FROM builds b
       WHERE b.project_id = ?1 AND b.number < ?2 AND b.status IN ('passed', 'accepted')
         AND b.branch IN (?3, ?4)
         AND (b.branch = (SELECT default_branch FROM projects WHERE id = ?1) OR b.created_at >= ?6)
       ORDER BY b.number DESC LIMIT 1
     )
     WHERE id = ?5 AND status = 'capturing'
     RETURNING baseline_build_id`,
  )
    .bind(
      build.project_id,
      build.number,
      build.branch,
      build.base_branch,
      buildId,
      // A branch build this old may be deleted by the retention run before the comparison ends.
      Date.now() - (limits(env).branchIdleDays - 1) * DAY_MS,
    )
    .first<{ baseline_build_id: string | null }>();
  if (moved) return moved.baseline_build_id;
  const current = await getBuild(env, buildId);
  if (current.status === "comparing") return current.baseline_build_id;
  throw cancelledError(current);
}

const cancelledError = (build: BuildRow) =>
  new NonRetryableError(build.error ?? "The build was cancelled");

async function cancelled(
  env: Env,
  buildId: string,
): Promise<NonRetryableError> {
  return cancelledError(await getBuild(env, buildId));
}

async function readImage(
  env: Env,
  buildId: string,
  snapshotId: number,
  kind: ImageKind,
) {
  const obj = await env.BUCKET.get(
    keys.snapshotImage(buildId, snapshotId, kind),
  );
  return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
}

interface Comparison {
  status: "new" | "unchanged" | "changed";
  baselineHash: string | null;
  diffHash: string | null;
  diffPixels: number | null;
}

/** The snapshot of the baseline build that shows the same story and viewport. */
interface BaselineSnapshot {
  buildId: string;
  id: number;
  hash: string;
}

async function compareSnapshot(
  env: Env,
  row: SnapshotRow,
  baseline: BaselineSnapshot | undefined,
): Promise<Comparison> {
  const added: Comparison = {
    status: "new",
    baselineHash: null,
    diffHash: null,
    diffPixels: null,
  };
  if (!baseline) return added;
  const unchanged: Comparison = {
    status: "unchanged",
    baselineHash: baseline.hash,
    diffHash: null,
    diffPixels: 0,
  };
  if (baseline.hash === row.image_hash) return unchanged;
  const [before, after] = await Promise.all([
    readImage(env, baseline.buildId, baseline.id, "current"),
    readImage(env, row.build_id, row.id, "current"),
  ]);
  if (!before || !after) return added;
  const diff = diffPng(before, after);
  if (!diff.diffPng) return unchanged;
  const diffHash = await sha256Hex(diff.diffPng);
  await Promise.all([
    env.BUCKET.put(
      keys.snapshotImage(row.build_id, row.id, "baseline"),
      before,
      PNG,
    ),
    env.BUCKET.put(
      keys.snapshotImage(row.build_id, row.id, "diff"),
      diff.diffPng,
      PNG,
    ),
  ]);
  return {
    status: "changed",
    baselineHash: baseline.hash,
    diffHash,
    diffPixels: diff.diffPixels,
  };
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

  const baselines = new Map<string, BaselineSnapshot>();
  const baselineBuildId = build.baseline_build_id;
  if (baselineBuildId) {
    const { results } = await env.DB.prepare(
      `SELECT id, story_id, viewport, image_hash FROM snapshots
       WHERE build_id = ? AND status != 'removed' AND image_hash IS NOT NULL
         AND story_id IN (SELECT value FROM json_each(?))`,
    )
      .bind(baselineBuildId, JSON.stringify(rows.map((r) => r.story_id)))
      .all<{
        id: number;
        story_id: string;
        viewport: number;
        image_hash: string;
      }>();
    for (const b of results) {
      baselines.set(`${b.story_id}@${b.viewport}`, {
        buildId: baselineBuildId,
        id: b.id,
        hash: b.image_hash,
      });
    }
  }

  const update = env.DB.prepare(
    "UPDATE snapshots SET status = ?, baseline_hash = ?, diff_hash = ?, diff_pixels = ? WHERE id = ?",
  );
  for (const row of rows) {
    const c = await compareSnapshot(
      env,
      row,
      baselines.get(`${row.story_id}@${row.viewport}`),
    );
    await update
      .bind(c.status, c.baselineHash, c.diffHash, c.diffPixels, row.id)
      .run();
  }

  const left = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM snapshots WHERE build_id = ? AND status = 'captured'",
  )
    .bind(buildId)
    .first<{ n: number }>();
  return left?.n ?? 0;
}

async function acceptChangesReviewedOnPullRequest(
  env: Env,
  buildId: string,
): Promise<void> {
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
  if (build.branch === project.default_branch)
    await acceptChangesReviewedOnPullRequest(env, buildId);
  if (!(await settleBuild(env, buildId, ["comparing"])))
    throw await cancelled(env, buildId);
}

/** Adds a row for each story the baseline has and this build does not. Their baseline images are copied by copyRemovedBatch. */
export async function markRemoved(env: Env, buildId: string): Promise<void> {
  const build = await getBuild(env, buildId);
  if (FINISHED.includes(build.status) || !build.baseline_build_id) return;
  await env.DB.prepare(
    `INSERT OR IGNORE INTO snapshots (build_id, story_id, title, name, viewport, status, baseline_hash, copy_from)
     SELECT ?, b.story_id, b.title, b.name, b.viewport, 'removed', b.image_hash, b.id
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

/** Copies the baseline images of removed stories, a bounded batch per call. Returns how many it copied. */
export async function copyRemovedBatch(
  env: Env,
  buildId: string,
): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT id, copy_from FROM snapshots
     WHERE build_id = ? AND status = 'removed' AND copy_from IS NOT NULL
     ORDER BY id LIMIT ?`,
  )
    .bind(buildId, REMOVED_COPY_BATCH)
    .all<{ id: number; copy_from: number }>();
  for (const row of results) {
    await copyImage(
      env,
      { buildId, snapshotId: row.id, kind: "baseline" },
      row.copy_from,
    );
    await clearCopy(env, row.id);
  }
  return results.length;
}

export async function countSnapshots(
  env: Env,
  buildId: string,
): Promise<Counts> {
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
    if (status in counts)
      counts[status as "unchanged" | "changed" | "new" | "removed" | "error"] +=
        n;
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
export async function settleBuild(
  env: Env,
  buildId: string,
  from: BuildStatus[],
): Promise<BuildRow | null> {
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
  await reportToGitHub(
    env,
    await getProject(env, build.project_id),
    build,
    counts,
    buildUrl(build),
  );
  return build;
}

export const isReviewable = (build: BuildRow) =>
  REVIEWABLE.includes(build.status);

export async function reviewSnapshots(
  env: Env,
  buildId: string,
  opts: {
    snapshotIds?: number[];
    review: "accepted" | "rejected" | null;
    reviewer: string;
  },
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
  return (
    (await settleBuild(env, buildId, REVIEWABLE)) ?? getBuild(env, buildId)
  );
}

/** Fails only a build in progress: a finished build stays as it is, a failed one keeps its reason. */
export async function failBuild(
  env: Env,
  buildId: string,
  message: string,
): Promise<void> {
  const build = await env.DB.prepare(
    `UPDATE builds SET status = 'failed', error = ?, finished_at = ?
     WHERE id = ? AND status IN ('capturing', 'comparing')
     RETURNING *`,
  )
    .bind(message.slice(0, 1000), now(), buildId)
    .first<BuildRow>();
  if (!build) return;
  const counts = await countSnapshots(env, buildId);
  await reportToGitHub(
    env,
    await getProject(env, build.project_id),
    build,
    counts,
    buildUrl(build),
  );
}

export async function reportStarted(env: Env, buildId: string): Promise<void> {
  const build = await getBuild(env, buildId);
  const counts = await countSnapshots(env, buildId);
  await reportToGitHub(
    env,
    await getProject(env, build.project_id),
    build,
    counts,
    buildUrl(build),
  );
}
