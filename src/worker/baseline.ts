import { DAY_MS } from "./limits";

/**
 * The build that build `x` compares with, as one SQL expression: the newest passed or accepted build
 * before it, from its own branch and pull request, its base branch or its pull request on another branch
 * (a merge queue), else from the default branch's pushes. Retention keeps this build for every build in
 * progress, so both read it from here. spec/baselines.ts models the rules.
 */
export function baselineOf(x: string, freshSince: string): string {
  return `(
  SELECT b.id FROM builds b JOIN projects p ON p.id = b.project_id
  WHERE b.project_id = ${x}.project_id AND b.number < ${x}.number AND b.status IN ('passed', 'accepted')
    AND (b.branch IN (${x}.branch, ${x}.base_branch) OR b.pr_number = ${x}.pr_number
      OR (b.branch = p.default_branch AND b.pr_number IS NULL))
    AND (b.branch != p.default_branch OR b.pr_number IS NULL OR b.pr_number = ${x}.pr_number)
    AND NOT (b.branch = ${x}.branch AND b.pr_number IS NOT NULL AND ${x}.pr_number IS NOT NULL
      AND b.pr_number != ${x}.pr_number)
    AND (
      (b.branch = p.default_branch AND b.pr_number IS NULL)
      OR ${freshSince} <= (
        SELECT MAX(a.created_at) FROM builds a
        WHERE a.project_id = b.project_id AND a.branch = b.branch
          AND COALESCE(a.pr_number, 0) = COALESCE(b.pr_number, 0)
          AND (a.status != 'uploading' OR a.id = ${x}.id)
      )
    )
  ORDER BY COALESCE(
    (b.branch = ${x}.branch AND (${x}.branch != p.default_branch OR ${x}.pr_number IS NULL
      OR b.pr_number = ${x}.pr_number))
      OR b.branch = ${x}.base_branch OR b.pr_number = ${x}.pr_number,
    0
  ) DESC, b.number DESC
  LIMIT 1
)`;
}

/**
 * Only a branch active more recently than this is a baseline. It is a day inside the idle period after
 * which retention deletes a branch, so retention never deletes a build a comparison could still pick.
 * Uploads that have not finished do not count, since retention may delete them after a day.
 */
export function freshSince(nowMs: number, branchIdleDays: number): number {
  return nowMs - (branchIdleDays - 1) * DAY_MS;
}
