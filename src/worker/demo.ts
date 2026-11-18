import type { BuildRow, Env, ProjectRow, SnapshotRow } from "./env";
import { type ImageKind, keys } from "./storage";

const PROJECT_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export type DemoAvailability = { enabled: false } | { enabled: true; projectId: string };

export interface DemoProject {
  project: ProjectRow;
  builds: (BuildRow & { total: number; changes: number })[];
}

export interface DemoBuild {
  project: ProjectRow;
  build: BuildRow;
  baseline: { id: string; number: number; branch: string } | null;
  snapshots: SnapshotRow[];
}

export function demoAvailability(env: Env): DemoAvailability {
  const projectId = env.DEMO_PROJECT_ID?.trim();
  return projectId && PROJECT_ID_RE.test(projectId) ? { enabled: true, projectId } : { enabled: false };
}

export async function readDemoProject(env: Env): Promise<DemoProject | null> {
  const availability = demoAvailability(env);
  if (!availability.enabled) return null;
  const project = await env.DB.prepare("SELECT * FROM projects WHERE id = ?")
    .bind(availability.projectId)
    .first<ProjectRow>();
  if (!project) return null;
  const { results } = await env.DB.prepare(
    `SELECT b.*,
       (SELECT COUNT(*) FROM snapshots s WHERE s.build_id = b.id AND s.status != 'removed') AS total,
       (SELECT COUNT(*) FROM snapshots s WHERE s.build_id = b.id AND s.status IN ('changed', 'new')) AS changes
     FROM builds b WHERE b.project_id = ? ORDER BY b.number DESC LIMIT 100`,
  )
    .bind(project.id)
    .all<BuildRow & { total: number; changes: number }>();
  return { project, builds: results };
}

export async function readDemoBuild(env: Env, buildId: string): Promise<DemoBuild | null> {
  const availability = demoAvailability(env);
  if (!availability.enabled) return null;
  const build = await env.DB.prepare("SELECT * FROM builds WHERE id = ? AND project_id = ?")
    .bind(buildId, availability.projectId)
    .first<BuildRow>();
  if (!build) return null;
  const project = await env.DB.prepare("SELECT * FROM projects WHERE id = ?")
    .bind(availability.projectId)
    .first<ProjectRow>();
  if (!project) return null;
  const { results } = await env.DB.prepare(
    "SELECT * FROM snapshots WHERE build_id = ? ORDER BY title, name, viewport",
  )
    .bind(build.id)
    .all<SnapshotRow>();
  const baseline = build.baseline_build_id
    ? await env.DB.prepare("SELECT id, number, branch FROM builds WHERE id = ? AND project_id = ?")
        .bind(build.baseline_build_id, availability.projectId)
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
  const availability = demoAvailability(env);
  if (!availability.enabled) return null;
  const exists = await env.DB.prepare(
    `SELECT 1 FROM snapshots s
     JOIN builds b ON b.id = s.build_id
     WHERE s.id = ? AND s.build_id = ? AND b.project_id = ?`,
  )
    .bind(snapshotId, buildId, availability.projectId)
    .first();
  return exists ? env.BUCKET.get(keys.snapshotImage(buildId, snapshotId, kind)) : null;
}

export async function latestDemoBuildId(env: Env, branch?: string): Promise<string | null> {
  const availability = demoAvailability(env);
  if (!availability.enabled) return null;
  const project = await env.DB.prepare("SELECT default_branch FROM projects WHERE id = ?")
    .bind(availability.projectId)
    .first<{ default_branch: string }>();
  if (!project) return null;
  const build = await env.DB.prepare(
    `SELECT id FROM builds WHERE project_id = ? AND branch = ? AND status != 'uploading'
     ORDER BY number DESC LIMIT 1`,
  )
    .bind(availability.projectId, branch || project.default_branch)
    .first<{ id: string }>();
  return build?.id ?? null;
}
