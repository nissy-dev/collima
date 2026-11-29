import { BUILD_STATUSES, type BuildRow, type BuildStatus, type Env } from "./env";
import { isReplaced } from "./newer-build";

/**
 * What a list of projects says about the builds of project `p`. A build still uploading is left out: one
 * that CI never finalized would otherwise stay the project's last build until retention deletes it.
 */
export const PROJECT_BUILD_SUMMARY = `
  (SELECT COUNT(*) FROM builds b WHERE b.project_id = p.id AND b.status != 'uploading') AS build_count,
  (SELECT status FROM builds b WHERE b.project_id = p.id AND b.status != 'uploading'
   ORDER BY number DESC LIMIT 1) AS last_status,
  (SELECT created_at FROM builds b WHERE b.project_id = p.id AND b.status != 'uploading'
   ORDER BY number DESC LIMIT 1) AS last_build_at`;

export const BUILD_PAGE_SIZE = 50;
export const MAX_BUILD_QUERY_LENGTH = 200;

export interface BuildQuery {
  text: string | null;
  status: BuildStatus | null;
  before: number | null;
}

export type ParsedBuildQuery = { ok: true; query: BuildQuery } | { ok: false; error: string };

/** `outdated`: it waits for a review that a newer build of its branch now gets instead. */
export interface ListedBuild extends BuildRow {
  total: number;
  changes: number;
  outdated: 0 | 1;
}

export interface BuildPage {
  builds: ListedBuild[];
  next: number | null;
}

const isBuildStatus = (value: string): value is BuildStatus =>
  (BUILD_STATUSES as readonly string[]).includes(value);

function parseText(q: string | undefined): string | null {
  const text = q?.trim().toLowerCase();
  return text ? text : null;
}

function parseBefore(before: string | undefined): number | null | undefined {
  if (before === undefined || before === "") return null;
  if (!/^[1-9]\d{0,14}$/.test(before)) return undefined;
  return Number(before);
}

export function parseBuildQuery(params: { q?: string; status?: string; before?: string }): ParsedBuildQuery {
  if ((params.q?.length ?? 0) > MAX_BUILD_QUERY_LENGTH) {
    return { ok: false, error: `The search is longer than ${MAX_BUILD_QUERY_LENGTH} characters` };
  }
  const status = params.status || null;
  if (status !== null && !isBuildStatus(status)) {
    return { ok: false, error: `Unknown build status: ${status}` };
  }
  const before = parseBefore(params.before);
  if (before === undefined) return { ok: false, error: "before must be a positive build number" };
  return { ok: true, query: { text: parseText(params.q), status, before } };
}

function numberInText(text: string | null): number | null {
  const match = text?.match(/^#?(\d{1,15})$/);
  return match ? Number(match[1]) : null;
}

export async function listBuilds(env: Env, projectId: string, query: BuildQuery): Promise<BuildPage> {
  const { results } = await env.DB.prepare(
    `SELECT b.*,
       (SELECT COUNT(*) FROM snapshots s WHERE s.build_id = b.id AND s.status != 'removed') AS total,
       (SELECT COUNT(*) FROM snapshots s WHERE s.build_id = b.id AND s.status IN ('changed', 'new')) AS changes,
       (b.status = 'pending' AND ${isReplaced("b")}) AS outdated
     FROM builds b
     WHERE b.project_id = ?1
       AND (?2 IS NULL OR b.status = ?2)
       AND (?2 IS NOT 'pending' OR NOT ${isReplaced("b")})
       AND (?3 IS NULL OR b.number < ?3)
       AND (?4 IS NULL
         OR instr(lower(b.branch), ?4) > 0
         OR instr(lower(coalesce(b.commit_message, '')), ?4) > 0
         OR substr(lower(b.commit_sha), 1, length(?4)) = ?4
         OR b.number = ?5
         OR b.pr_number = ?5)
     ORDER BY b.number DESC
     LIMIT ?6`,
  )
    .bind(projectId, query.status, query.before, query.text, numberInText(query.text), BUILD_PAGE_SIZE + 1)
    .all<ListedBuild>();
  const builds = results.slice(0, BUILD_PAGE_SIZE);
  const last = builds.at(-1);
  return { builds, next: results.length > BUILD_PAGE_SIZE && last ? last.number : null };
}
