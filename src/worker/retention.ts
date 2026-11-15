import type { Env } from "./env";
import { limits } from "./limits";
import { keys } from "./storage";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Work per cron run is bounded; anything left over is picked up by the next run. */
const MAX_BUILDS_PER_RUN = 25;
const MAX_FILES_PER_RUN = 5000;
/** R2 deletes up to 1000 keys in one call. */
const DELETE_CHUNK = 1000;

async function deleteKeys(env: Env, objectKeys: string[]): Promise<void> {
  for (let i = 0; i < objectKeys.length; i += DELETE_CHUNK) {
    await env.BUCKET.delete(objectKeys.slice(i, i + DELETE_CHUNK));
  }
}

/**
 * Storage is the one cost that grows without anyone doing anything, so old data is removed:
 *
 * - builds older than the retention period, except each project's newest known-good build
 *   on its default branch (the baseline everything else is compared with);
 * - builds whose upload was abandoned;
 * - images that only the deleted builds referenced;
 * - Storybook files that no build has used during the retention period.
 */
export async function cleanup(env: Env, nowMs = Date.now()) {
  const { retentionDays } = limits(env);
  const cutoff = nowMs - retentionDays * DAY_MS;

  const { results: expired } = await env.DB.prepare(
    `SELECT b.id, b.project_id FROM builds b
     WHERE (b.created_at < ?1 OR (b.status = 'uploading' AND b.created_at < ?2))
       AND b.id NOT IN (
         SELECT k.id FROM builds k JOIN projects p ON p.id = k.project_id
         WHERE k.branch = p.default_branch AND k.status IN ('passed', 'accepted')
           AND k.number = (
             SELECT MAX(m.number) FROM builds m
             WHERE m.project_id = k.project_id AND m.branch = k.branch
               AND m.status IN ('passed', 'accepted')
           )
       )
     ORDER BY b.created_at LIMIT ?3`,
  )
    .bind(cutoff, nowMs - DAY_MS, MAX_BUILDS_PER_RUN)
    .all<{ id: string; project_id: string }>();

  let images = 0;
  for (const build of expired) {
    // Images are content-addressed and shared between builds: delete only those that no
    // other build's snapshots point at.
    const { results: orphans } = await env.DB.prepare(
      `WITH mine AS (
         SELECT image_hash AS h FROM snapshots WHERE build_id = ?1
         UNION SELECT baseline_hash FROM snapshots WHERE build_id = ?1
         UNION SELECT diff_hash FROM snapshots WHERE build_id = ?1
       )
       SELECT h FROM mine
       WHERE h IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM snapshots s WHERE s.image_hash = mine.h AND s.build_id != ?1)
         AND NOT EXISTS (SELECT 1 FROM snapshots s WHERE s.baseline_hash = mine.h AND s.build_id != ?1)
         AND NOT EXISTS (SELECT 1 FROM snapshots s WHERE s.diff_hash = mine.h AND s.build_id != ?1)`,
    )
      .bind(build.id)
      .all<{ h: string }>();
    await deleteKeys(env, [
      keys.manifest(build.id),
      ...orphans.map((o) => keys.image(build.project_id, o.h)),
    ]);
    // Snapshots go with the build (ON DELETE CASCADE).
    await env.DB.prepare("DELETE FROM builds WHERE id = ?").bind(build.id).run();
    images += orphans.length;
  }

  // A file still used by a recent build had `last_used_at` refreshed when that build was created.
  const { results: staleFiles } = await env.DB.prepare(
    "SELECT project_id, hash FROM files WHERE last_used_at < ? LIMIT ?",
  )
    .bind(cutoff, MAX_FILES_PER_RUN)
    .all<{ project_id: string; hash: string }>();
  await deleteKeys(
    env,
    staleFiles.map((f) => keys.file(f.project_id, f.hash)),
  );
  for (let i = 0; i < staleFiles.length; i += 50) {
    await env.DB.batch(
      staleFiles
        .slice(i, i + 50)
        .map((f) =>
          env.DB.prepare("DELETE FROM files WHERE project_id = ? AND hash = ?").bind(f.project_id, f.hash),
        ),
    );
  }

  await env.DB.prepare("DELETE FROM usage WHERE day < ?")
    .bind(new Date(nowMs - 90 * DAY_MS).toISOString().slice(0, 10))
    .run();

  return { builds: expired.length, images, files: staleFiles.length };
}
