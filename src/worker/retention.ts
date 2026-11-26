import { baselineOf, freshSince } from "./baseline";
import type { Env } from "./env";
import { DAY_MS, limits } from "./limits";
import { getManifest, keys } from "./storage";

const MAX_BUILDS_PER_RUN = 25;
const MAX_FILES_PER_RUN = 5000;
const MAX_OLD_BUILDS_PER_RUN = 200;
const R2_MAX_KEYS_PER_DELETE = 1000;

/**
 * Builds the run deletes, by the rules in docs/design/0001-per-build-images.md. The default branch keeps
 * its newest good build. On other branches, each pull request and the pushes count apart, since forks share
 * branch names and a long-lived branch opens many pull requests: each keeps its builds of the last
 * BRANCH_KEEP_DAYS, its two newest commits and its newest good build, and goes once it has had no build for
 * BRANCH_IDLE_DAYS. A pull request from a branch named like the default branch (a fork's main) follows these
 * rules, not the default branch's. A build that a build in progress reads or would compare with is never
 * picked. spec/baselines.ts models the rules.
 */
const EXPIRED = `
WITH commit_rank AS (
  SELECT project_id, branch, COALESCE(pr_number, 0) AS pr, commit_sha,
         ROW_NUMBER() OVER (PARTITION BY project_id, branch, COALESCE(pr_number, 0) ORDER BY MAX(created_at) DESC)
           AS rnk
  FROM builds
  GROUP BY project_id, branch, COALESCE(pr_number, 0), commit_sha
),
change_activity AS (
  SELECT project_id, branch, COALESCE(pr_number, 0) AS pr, MAX(created_at) AS last_at
  FROM builds GROUP BY project_id, branch, COALESCE(pr_number, 0)
),
newest_good AS (
  SELECT project_id, branch, COALESCE(pr_number, 0) AS pr, MAX(number) AS number
  FROM builds WHERE status IN ('passed', 'accepted')
  GROUP BY project_id, branch, COALESCE(pr_number, 0)
),
in_use AS (
  SELECT id FROM builds WHERE status IN ('capturing', 'comparing')
  UNION SELECT baseline_build_id FROM builds
    WHERE status IN ('capturing', 'comparing') AND baseline_build_id IS NOT NULL
  UNION SELECT src.build_id FROM snapshots s
    JOIN snapshots src ON src.id = s.copy_from
    JOIN builds x ON x.id = s.build_id
    WHERE x.status IN ('capturing', 'comparing')
  UNION SELECT id FROM (
    SELECT ${baselineOf("x", "?4")} AS id FROM builds x WHERE x.status IN ('uploading', 'capturing')
  ) WHERE id IS NOT NULL
)
SELECT b.id FROM builds b
JOIN projects p ON p.id = b.project_id
LEFT JOIN commit_rank c ON c.project_id = b.project_id AND c.branch = b.branch
  AND c.pr = COALESCE(b.pr_number, 0) AND c.commit_sha = b.commit_sha
LEFT JOIN change_activity ca ON ca.project_id = b.project_id AND ca.branch = b.branch
  AND ca.pr = COALESCE(b.pr_number, 0)
LEFT JOIN newest_good g ON g.project_id = b.project_id AND g.branch = b.branch
  AND g.pr = COALESCE(b.pr_number, 0) AND g.number = b.number
WHERE b.id NOT IN (SELECT id FROM in_use)
  AND (
    (b.branch = p.default_branch AND b.pr_number IS NULL AND b.created_at < ?1 AND g.number IS NULL)
    OR (NOT (b.branch = p.default_branch AND b.pr_number IS NULL)
      AND (ca.last_at < ?2 OR (c.rnk > 2 AND g.number IS NULL AND b.created_at < ?5)))
    OR (b.status = 'uploading' AND b.created_at < ?3)
  )`;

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
  const { retentionDays, branchIdleDays, branchKeepDays } = limits(env);
  const rules = [
    nowMs - retentionDays * DAY_MS,
    nowMs - branchIdleDays * DAY_MS,
    nowMs - DAY_MS,
    freshSince(nowMs, branchIdleDays),
    nowMs - branchKeepDays * DAY_MS,
  ];
  const { results: picked } = await env.DB.prepare(`${EXPIRED} ORDER BY b.created_at LIMIT ?6`)
    .bind(...rules, MAX_BUILDS_PER_RUN)
    .all<{ id: string }>();

  let builds = 0;
  let objects = 0;
  for (const build of picked) {
    // The rules are checked again: a build may have started using this one since it was picked.
    // snapshots.build_id references this row ON DELETE CASCADE.
    const deleted = await env.DB.prepare(
      `DELETE FROM builds WHERE id = ?6 AND id IN (${EXPIRED}) RETURNING id`,
    )
      .bind(...rules, build.id)
      .first();
    if (!deleted) continue;
    const buildKeys = await listKeys(env, keys.buildPrefix(build.id));
    await deleteKeys(env, buildKeys);
    builds++;
    objects += buildKeys.length;
  }

  const cutoff = nowMs - retentionDays * DAY_MS;
  const files = (await refreshFilesOfOldBuilds(env, cutoff, nowMs)) ? await deleteStaleFiles(env, cutoff) : 0;

  await env.DB.prepare("DELETE FROM usage WHERE day < ?")
    .bind(new Date(nowMs - 90 * DAY_MS).toISOString().slice(0, 10))
    .run();

  return { builds, objects, files };
}

/**
 * An upload refreshes last_used_at of its files, so only a build that has not marked its files since the
 * cutoff can still use a stale file. Each run marks some of them, so that a backlog shrinks over runs;
 * returns true once none is left.
 */
async function refreshFilesOfOldBuilds(env: Env, cutoff: number, nowMs: number): Promise<boolean> {
  const { results } = await env.DB.prepare(
    `SELECT id, project_id FROM builds WHERE COALESCE(files_used_at, created_at) < ?
     ORDER BY created_at LIMIT ?`,
  )
    .bind(cutoff, MAX_OLD_BUILDS_PER_RUN)
    .all<{ id: string; project_id: string }>();
  for (const build of results) {
    const manifest = await getManifest(env, build.id);
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE files SET last_used_at = ?
         WHERE project_id = ? AND hash IN (SELECT value FROM json_each(?))`,
      ).bind(nowMs, build.project_id, JSON.stringify([...new Set(Object.values(manifest ?? {}))])),
      env.DB.prepare("UPDATE builds SET files_used_at = ? WHERE id = ?").bind(nowMs, build.id),
    ]);
  }
  return results.length < MAX_OLD_BUILDS_PER_RUN;
}

/**
 * The row goes first, in one statement that rechecks the age, so a file an upload just refreshed stays. An
 * upload can store the file again between that and the object's deletion; its row then goes too, so that
 * the next upload sends the file instead of trusting a row whose object is gone.
 */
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
  if (results.length > 0) {
    await env.DB.prepare(
      `DELETE FROM files WHERE (project_id, hash) IN (
         SELECT json_extract(value, '$.project_id'), json_extract(value, '$.hash') FROM json_each(?)
       )`,
    )
      .bind(JSON.stringify(results))
      .run();
  }
  return results.length;
}
