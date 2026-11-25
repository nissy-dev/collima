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
    retentionDays: int(env.RETENTION_DAYS, 30, 1, 3650),
    /** A branch with no build for this long is deleted, whatever its commits. */
    branchIdleDays: int(env.BRANCH_IDLE_DAYS, 7, 1, 3650),
    /** A build on another branch this recent is kept, however many newer commits the branch has. */
    branchKeepDays: int(env.BRANCH_KEEP_DAYS, 7, 1, 3650),
  };
}

export const utcDay = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);

export async function browserMsToday(env: Env): Promise<number> {
  const row = await env.DB.prepare("SELECT browser_ms FROM usage WHERE day = ?")
    .bind(utcDay())
    .first<{ browser_ms: number }>();
  return row?.browser_ms ?? 0;
}

export async function recordBrowserTime(env: Env, buildId: string, ms: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO usage (day, browser_ms) VALUES (?, ?)
       ON CONFLICT (day) DO UPDATE SET browser_ms = browser_ms + excluded.browser_ms`,
    ).bind(utcDay(), ms),
    env.DB.prepare("UPDATE builds SET browser_ms = browser_ms + ? WHERE id = ?").bind(ms, buildId),
  ]);
}
