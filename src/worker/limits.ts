import type { Env } from "./env";

function int(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) && n >= min ? Math.min(n, max) : fallback;
}

export const DAY_MS = 24 * 60 * 60 * 1000;

export function limits(env: Env) {
  const maxConcurrentBrowsers = int(env.MAX_CONCURRENT_BROWSERS, 10, 1, 200);
  return {
    /** One build never opens more than the account may. */
    browsers: Math.min(int(env.CAPTURE_BROWSERS, 2, 1, 64), maxConcurrentBrowsers),
    /** Pages are free; browsers are not. */
    pages: int(env.CAPTURE_PAGES, 4, 1, 16),
    /** Workers Paid includes 10; each browser above that is billed monthly. */
    maxConcurrentBrowsers,
    browserMinutesPerDay: int(env.BROWSER_MINUTES_PER_DAY, 120, 1, 100_000),
    maxSnapshotsPerBuild: int(env.MAX_SNAPSHOTS_PER_BUILD, 5000, 1, 100_000),
    maxBuildBytes: int(env.MAX_BUILD_MB, 300, 1, 10_000) * 1024 * 1024,
    /** One screenshot uploaded by CI; a Storybook file may be larger. */
    maxImageBytes: int(env.MAX_IMAGE_MB, 20, 1, 95) * 1024 * 1024,
    uploadBytesPerDay: int(env.UPLOAD_MB_PER_DAY, 2000, 1, 1_000_000) * 1024 * 1024,
    maxBuildsPerDay: int(env.MAX_BUILDS_PER_DAY, 500, 1, 100_000),
    /** Snapshot rows of one day's builds; with the build limit alone, a day could fill the database. */
    maxSnapshotsPerDay: int(env.MAX_SNAPSHOTS_PER_DAY, 50_000, 1, 10_000_000),
    retentionDays: int(env.RETENTION_DAYS, 30, 1, 3650),
    /** A branch with no build for this long is deleted, whatever its commits. */
    branchIdleDays: int(env.BRANCH_IDLE_DAYS, 7, 1, 3650),
    /** A build on another branch this recent is kept, however many newer commits the branch has. */
    branchKeepDays: int(env.BRANCH_KEEP_DAYS, 7, 1, 3650),
  };
}

export const utcDay = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);

const startOfUtcDay = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;

/**
 * Snapshot rows of the builds created today, other than `buildId`. Counted from the rows themselves, so
 * that the rows of removed stories count too and a plan step that runs again does not count twice.
 */
export async function snapshotsOfOtherBuildsToday(
  env: Env,
  buildId: string,
  nowMs = Date.now(),
): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM snapshots
     WHERE build_id IN (SELECT id FROM builds WHERE created_at >= ? AND id != ?)`,
  )
    .bind(startOfUtcDay(nowMs), buildId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function browserMsToday(env: Env): Promise<number> {
  const row = await env.DB.prepare("SELECT browser_ms FROM usage WHERE day = ?")
    .bind(utcDay())
    .first<{ browser_ms: number }>();
  return row?.browser_ms ?? 0;
}

/** Counts `amount` against today's `column` unless that would pass `max`; false when it would. */
async function reserveToday(
  env: Env,
  column: "uploaded_bytes" | "builds",
  amount: number,
  max: number,
): Promise<boolean> {
  const reserved = await env.DB.prepare(
    `INSERT INTO usage (day, ${column}) SELECT ?1, ?2 WHERE ?2 <= ?3
     ON CONFLICT (day) DO UPDATE SET ${column} = ${column} + excluded.${column}
     WHERE ${column} + excluded.${column} <= ?3`,
  )
    .bind(utcDay(), amount, max)
    .run();
  return reserved.meta.changes > 0;
}

export const reserveBuildToday = (env: Env) => reserveToday(env, "builds", 1, limits(env).maxBuildsPerDay);

export const reserveUploadToday = (env: Env, bytes: number) =>
  reserveToday(env, "uploaded_bytes", bytes, limits(env).uploadBytesPerDay);

export async function recordBrowserTime(env: Env, buildId: string, ms: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO usage (day, browser_ms) VALUES (?, ?)
       ON CONFLICT (day) DO UPDATE SET browser_ms = browser_ms + excluded.browser_ms`,
    ).bind(utcDay(), ms),
    env.DB.prepare("UPDATE builds SET browser_ms = browser_ms + ? WHERE id = ?").bind(ms, buildId),
  ]);
}
