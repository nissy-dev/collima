import { type BuildPage, type BuildQuery, listBuilds } from "./build-list";
import type { BuildRow, Env, ProjectRow, SnapshotRow } from "./env";
import { type ImageKind, keys } from "./storage";

const PROJECT_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export type DemoAvailability = { enabled: false } | { enabled: true; projectIds: string[] };

export interface DemoProject extends BuildPage {
  project: ProjectRow;
}

export interface DemoProjectSummary extends ProjectRow {
  build_count: number;
  last_status: string | null;
  last_build_at: number | null;
}

export interface DemoBuild {
  project: ProjectRow;
  build: BuildRow;
  baseline: { id: string; number: number; branch: string } | null;
  snapshots: SnapshotRow[];
}

export function demoAvailability(env: Env): DemoAvailability {
  const projectIds = [...new Set((env.DEMO_PROJECT_ID ?? "").split(",").map((id) => id.trim()))].filter(
    (id) => PROJECT_ID_RE.test(id),
  );
  return projectIds.length > 0 ? { enabled: true, projectIds } : { enabled: false };
}

/** Every demo query binds this, so a row of a project outside the configured list is never selected. */
function demoScope(env: Env): string | null {
  const availability = demoAvailability(env);
  return availability.enabled ? JSON.stringify(availability.projectIds) : null;
}

const IN_DEMO = "IN (SELECT value FROM json_each(?))";

export async function listDemoProjects(env: Env): Promise<DemoProjectSummary[] | null> {
  const scope = demoScope(env);
  if (!scope) return null;
  const { results } = await env.DB.prepare(
    `SELECT p.*, (SELECT COUNT(*) FROM builds b WHERE b.project_id = p.id) AS build_count,
            (SELECT status FROM builds b WHERE b.project_id = p.id ORDER BY number DESC LIMIT 1) AS last_status,
            (SELECT created_at FROM builds b WHERE b.project_id = p.id ORDER BY number DESC LIMIT 1) AS last_build_at
     FROM projects p JOIN json_each(?) AS listed ON listed.value = p.id
     ORDER BY listed.key`,
  )
    .bind(scope)
    .all<DemoProjectSummary>();
  return results;
}

async function demoProjectRow(env: Env, projectId: string): Promise<ProjectRow | null> {
  const scope = demoScope(env);
  if (!scope) return null;
  return env.DB.prepare(`SELECT * FROM projects WHERE id = ? AND id ${IN_DEMO}`)
    .bind(projectId, scope)
    .first<ProjectRow>();
}

export async function readDemoProject(
  env: Env,
  projectId: string,
  query: BuildQuery,
): Promise<DemoProject | null> {
  const project = await demoProjectRow(env, projectId);
  if (!project) return null;
  return { project, ...(await listBuilds(env, project.id, query)) };
}

export async function readDemoBuild(env: Env, buildId: string): Promise<DemoBuild | null> {
  const scope = demoScope(env);
  if (!scope) return null;
  const build = await env.DB.prepare(`SELECT * FROM builds WHERE id = ? AND project_id ${IN_DEMO}`)
    .bind(buildId, scope)
    .first<BuildRow>();
  if (!build) return null;
  const project = await demoProjectRow(env, build.project_id);
  if (!project) return null;
  const { results } = await env.DB.prepare(
    "SELECT * FROM snapshots WHERE build_id = ? ORDER BY title, name, viewport",
  )
    .bind(build.id)
    .all<SnapshotRow>();
  const baseline = build.baseline_build_id
    ? await env.DB.prepare("SELECT id, number, branch FROM builds WHERE id = ? AND project_id = ?")
        .bind(build.baseline_build_id, project.id)
        .first<{ id: string; number: number; branch: string }>()
    : null;
  return { project, build, baseline, snapshots: results };
}

export async function readDemoImage(
  env: Env,
  buildId: string,
  snapshotId: number,
  kind: ImageKind,
): Promise<R2ObjectBody | null> {
  const scope = demoScope(env);
  if (!scope) return null;
  const exists = await env.DB.prepare(
    `SELECT 1 FROM snapshots s
     JOIN builds b ON b.id = s.build_id
     WHERE s.id = ? AND s.build_id = ? AND b.project_id ${IN_DEMO}`,
  )
    .bind(snapshotId, buildId, scope)
    .first();
  return exists ? env.BUCKET.get(keys.snapshotImage(buildId, snapshotId, kind)) : null;
}

export async function latestDemoStorybookBuildId(
  env: Env,
  projectId: string,
  branch?: string,
): Promise<string | null> {
  const project = await demoProjectRow(env, projectId);
  if (project?.capture !== "storybook") return null;
  const build = await env.DB.prepare(
    `SELECT id FROM builds WHERE project_id = ? AND branch = ? AND status != 'uploading'
       AND (branch != ? OR pr_number IS NULL)
     ORDER BY number DESC LIMIT 1`,
  )
    .bind(project.id, branch || project.default_branch, project.default_branch)
    .first<{ id: string }>();
  return build?.id ?? null;
}

export async function demoStorybookBuildId(env: Env, buildId: string): Promise<string | null> {
  const scope = demoScope(env);
  if (!scope) return null;
  const build = await env.DB.prepare(
    `SELECT b.id FROM builds b JOIN projects p ON p.id = b.project_id
     WHERE b.id = ? AND p.capture = 'storybook' AND p.id ${IN_DEMO}`,
  )
    .bind(buildId, scope)
    .first<{ id: string }>();
  return build?.id ?? null;
}
