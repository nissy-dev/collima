import type { Env } from "./env";

function int(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) && n >= min ? Math.min(n, max) : fallback;
}

/**
 * Every knob that bounds what a deployment can spend. Defaults keep a Workers Paid account
 * within, or a few dollars above, the usage that is already included in the plan.
 */
export function limits(env: Env) {
  return {
    /** Browsers capturing one build in parallel. */
    browsers: int(env.CAPTURE_BROWSERS, 2, 1, 64),
    /** Pages each browser drives in parallel. Pages are free; browsers are not. */
    pages: int(env.CAPTURE_PAGES, 4, 1, 16),
    /**
     * Browsers open across the whole account before a build waits instead of launching another.
     * Workers Paid includes 10 concurrent browsers; each one above that is billed monthly.
     */
    maxConcurrentBrowsers: int(env.MAX_CONCURRENT_BROWSERS, 10, 1, 200),
    /** Browser minutes per UTC day after which new captures are refused. */
    browserMinutesPerDay: int(env.BROWSER_MINUTES_PER_DAY, 120, 1, 100_000),
    /** Snapshots (stories x viewports) a single build may capture. */
    maxSnapshotsPerBuild: int(env.MAX_SNAPSHOTS_PER_BUILD, 5000, 1, 100_000),
    /** Total size of one uploaded Storybook. */
    maxBuildBytes: int(env.MAX_BUILD_MB, 300, 1, 10_000) * 1024 * 1024,
    /** Builds older than this are deleted together with images and files nothing else uses. */
    retentionDays: int(env.RETENTION_DAYS, 30, 1, 3650),
  };
}

export const utcDay = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);

/** Browser milliseconds already spent today (UTC). */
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
