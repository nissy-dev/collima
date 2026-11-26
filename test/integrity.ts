import type { BuildRow, Env, SnapshotRow } from "../src/worker/env";
import { type ImageKind, keys, type Manifest } from "../src/worker/storage";

const IN_PROGRESS = ["capturing", "comparing"];
const FINISHED = ["passed", "pending", "accepted", "rejected"];

/** The images a snapshot of a finished build has to have, by its status. */
const IMAGES: Record<string, ImageKind[]> = {
  unchanged: ["current"],
  new: ["current"],
  changed: ["current", "baseline", "diff"],
  removed: ["baseline"],
};

async function exists(env: Env, key: string): Promise<boolean> {
  return (await env.BUCKET.head(key)) !== null;
}

async function manifestProblems(env: Env, build: BuildRow): Promise<string[]> {
  const object = await env.BUCKET.get(keys.manifest(build.id));
  if (!object) return [`build ${build.number} has no manifest`];
  if (build.status === "uploading") return [];
  const manifest = (await object.json()) as Manifest;
  const problems: string[] = [];
  for (const [path, hash] of Object.entries(manifest)) {
    const row = await env.DB.prepare("SELECT 1 FROM files WHERE project_id = ? AND hash = ?")
      .bind(build.project_id, hash)
      .first();
    if (!row || !(await exists(env, keys.file(build.project_id, hash)))) {
      problems.push(`build ${build.number} (${build.status}) lost its file ${path}`);
    }
  }
  return problems;
}

async function snapshotProblems(env: Env, build: BuildRow, snapshot: SnapshotRow): Promise<string[]> {
  const name = `snapshot ${snapshot.story_id}@${snapshot.viewport} of build ${build.number} (${build.status})`;
  const problems: string[] = [];
  if (snapshot.copy_from !== null) {
    if (FINISHED.includes(build.status)) problems.push(`${name} still waits for a copy`);
    const source = await env.DB.prepare("SELECT 1 FROM snapshots WHERE id = ?")
      .bind(snapshot.copy_from)
      .first();
    if (IN_PROGRESS.includes(build.status) && !source)
      problems.push(`${name} copies from a deleted snapshot`);
  }
  if (!FINISHED.includes(build.status)) return problems;
  if (["queued", "captured"].includes(snapshot.status)) problems.push(`${name} was never compared`);
  for (const kind of IMAGES[snapshot.status] ?? []) {
    if (!(await exists(env, keys.snapshotImage(build.id, snapshot.id, kind)))) {
      problems.push(`${name} has no ${kind} image`);
    }
  }
  return problems;
}

async function buildProblems(env: Env, build: BuildRow): Promise<string[]> {
  const problems = await manifestProblems(env, build);
  if ((build.capture_key !== null) !== (build.status === "capturing")) {
    problems.push(`build ${build.number} (${build.status}) has a capture key: ${build.capture_key !== null}`);
  }
  if (IN_PROGRESS.includes(build.status) && build.baseline_build_id) {
    const baseline = await env.DB.prepare("SELECT 1 FROM builds WHERE id = ?")
      .bind(build.baseline_build_id)
      .first();
    if (!baseline) problems.push(`build ${build.number} compares with a deleted build`);
  }
  const { results } = await env.DB.prepare("SELECT * FROM snapshots WHERE build_id = ?")
    .bind(build.id)
    .all<SnapshotRow>();
  for (const snapshot of results) problems.push(...(await snapshotProblems(env, build, snapshot)));
  return problems;
}

/**
 * What D1 and R2 have to agree on whatever happened before: the references no foreign key
 * guards, and the objects rows point to.
 */
export async function integrityProblems(env: Env): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT * FROM builds ORDER BY number").all<BuildRow>();
  const problems: string[] = [];
  for (const build of results) problems.push(...(await buildProblems(env, build)));
  return problems;
}
