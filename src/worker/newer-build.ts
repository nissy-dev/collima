import type { Env } from "./env";

/**
 * Whether build `newer` replaces build `older`, as one SQL condition: a later build of the same branch that
 * CI finalized. Only the newest build of a branch is reviewed, so that a verdict is on what the branch looks
 * like now (design 0013). Pull requests are kept apart as a finalize does when it fails the older builds in
 * progress: forks may share a branch name, and a pull request from a branch named as the default one is not
 * a push to it.
 */
const replaces = (newer: string, older: string) => `(
  ${newer}.project_id = ${older}.project_id AND ${newer}.branch = ${older}.branch
  AND ${newer}.number > ${older}.number AND ${newer}.status != 'uploading'
  AND (${older}.branch != (SELECT default_branch FROM projects WHERE id = ${older}.project_id)
    OR ${newer}.pr_number IS ${older}.pr_number)
  AND (${newer}.pr_number IS NULL OR ${older}.pr_number IS NULL OR ${newer}.pr_number = ${older}.pr_number)
)`;

/** True when a build replaces build `x`, as one SQL expression. */
export const isReplaced = (x: string) => `EXISTS (SELECT 1 FROM builds newer WHERE ${replaces("newer", x)})`;

export interface NewerBuild {
  id: string;
  number: number;
}

export async function newerBuildOf(env: Env, buildId: string): Promise<NewerBuild | null> {
  return env.DB.prepare(
    `SELECT newer.id, newer.number FROM builds x JOIN builds newer ON ${replaces("newer", "x")}
     WHERE x.id = ? ORDER BY newer.number DESC LIMIT 1`,
  )
    .bind(buildId)
    .first<NewerBuild>();
}
