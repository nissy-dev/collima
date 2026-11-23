import type { Env } from "./env";
import { DAY_MS, limits } from "./limits";
import { getManifest, keys } from "./storage";

const MAX_BUILDS_PER_RUN = 25;
const MAX_FILES_PER_RUN = 5000;
const MAX_OLD_BUILDS_PER_RUN = 200;
const R2_MAX_KEYS_PER_DELETE = 1000;

/**
 * Builds the run deletes, by the rules in docs/design/0001-per-build-images.md. The default branch keeps
 * its newest good build; other branches keep the two newest commits and their newest good build, and
 * go once idle. A build that a build in progress reads is never picked.
 */
const EXPIRED = `
WITH commit_rank AS (
  SELECT project_id, branch, commit_sha,
         ROW_NUMBER() OVER (PARTITION BY project_id, branch ORDER BY MAX(created_at) DESC) AS rnk
  FROM builds
  GROUP BY project_id, branch, commit_sha
),
branch_activity AS (
  SELECT project_id, branch, MAX(created_at) AS last_at FROM builds GROUP BY project_id, branch
),
newest_good AS (
  SELECT project_id, branch, MAX(number) AS number
  FROM builds WHERE status IN ('passed', 'accepted')
  GROUP BY project_id, branch
),
in_use AS (
  SELECT id FROM builds WHERE status IN ('capturing', 'comparing')
  UNION SELECT baseline_build_id FROM builds
    WHERE status IN ('capturing', 'comparing') AND baseline_build_id IS NOT NULL
  UNION SELECT src.build_id FROM snapshots s
    JOIN snapshots src ON src.id = s.copy_from
    JOIN builds x ON x.id = s.build_id
    WHERE x.status IN ('capturing', 'comparing')
)
SELECT b.id FROM builds b
JOIN projects p ON p.id = b.project_id
LEFT JOIN commit_rank c ON c.project_id = b.project_id AND c.branch = b.branch AND c.commit_sha = b.commit_sha
LEFT JOIN branch_activity a ON a.project_id = b.project_id AND a.branch = b.branch
LEFT JOIN newest_good g ON g.project_id = b.project_id AND g.branch = b.branch AND g.number = b.number
WHERE b.id NOT IN (SELECT id FROM in_use)
  AND (
    (b.branch = p.default_branch AND b.created_at < ?1 AND g.number IS NULL)
    OR (b.branch != p.default_branch AND (a.last_at < ?2 OR (c.rnk > 2 AND g.number IS NULL)))
    OR (b.status = 'uploading' AND b.created_at < ?3)
  )
ORDER BY b.created_at
LIMIT ?4`;

async function deleteKeys(env: Env, objectKeys: string[]): Promise<void> {
  for (let i = 0; i < objectKeys.length; i += R2_MAX_KEYS_PER_DELETE) {
    await env.BUCKET.delete(objectKeys.slice(i, i + R2_MAX_KEYS_PER_DELETE));
  }
}

async function listKeys(env: Env, prefix: string): Promise<string[]> {
  const found: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ prefix, cursor });
    found.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return found;
}

export async function cleanup(env: Env, nowMs = Date.now()) {
  const { retentionDays, branchIdleDays } = limits(env);
  const { results: expired } = await env.DB.prepare(EXPIRED)
    .bind(nowMs - retentionDays * DAY_MS, nowMs - branchIdleDays * DAY_MS, nowMs - DAY_MS, MAX_BUILDS_PER_RUN)
    .all<{ id: string }>();

  let objects = 0;
  for (const build of expired) {
    const buildKeys = await listKeys(env, keys.buildPrefix(build.id));
    await deleteKeys(env, buildKeys);
    objects += buildKeys.length;
    // snapshots.build_id references this row ON DELETE CASCADE.
    await env.DB.prepare("DELETE FROM builds WHERE id = ?").bind(build.id).run();
  }

  const cutoff = nowMs - retentionDays * DAY_MS;
  const files = (await refreshFilesOfOldBuilds(env, cutoff, nowMs)) ? await deleteStaleFiles(env, cutoff) : 0;

  await env.DB.prepare("DELETE FROM usage WHERE day < ?")
    .bind(new Date(nowMs - 90 * DAY_MS).toISOString().slice(0, 10))
    .run();

  return { builds: expired.length, objects, files };
}

/**
 * An upload refreshes last_used_at of its files, so only builds older than the cutoff can still use a
 * stale file. Returns false when there are too many of them to read in one run.
 */
async function refreshFilesOfOldBuilds(env: Env, cutoff: number, nowMs: number): Promise<boolean> {
  const { results } = await env.DB.prepare("SELECT id, project_id FROM builds WHERE created_at < ? LIMIT ?")
    .bind(cutoff, MAX_OLD_BUILDS_PER_RUN + 1)
    .all<{ id: string; project_id: string }>();
  if (results.length > MAX_OLD_BUILDS_PER_RUN) return false;
  for (const build of results) {
    const manifest = await getManifest(env, build.id);
    if (!manifest) continue;
    await env.DB.prepare(
      `UPDATE files SET last_used_at = ?
       WHERE project_id = ? AND hash IN (SELECT value FROM json_each(?))`,
    )
      .bind(nowMs, build.project_id, JSON.stringify([...new Set(Object.values(manifest))]))
      .run();
  }
  return true;
}

/** The row goes first, in one statement that rechecks the age, so a file an upload just refreshed stays. */
async function deleteStaleFiles(env: Env, cutoff: number): Promise<number> {
  const { results } = await env.DB.prepare(
    `DELETE FROM files
     WHERE (project_id, hash) IN (SELECT project_id, hash FROM files WHERE last_used_at < ?1 LIMIT ?2)
       AND last_used_at < ?1
     RETURNING project_id, hash`,
  )
    .bind(cutoff, MAX_FILES_PER_RUN)
    .all<{ project_id: string; hash: string }>();
  await deleteKeys(
    env,
    results.map((f) => keys.file(f.project_id, f.hash)),
  );
  return results.length;
}
