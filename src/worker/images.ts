import { NonRetryableError } from "cloudflare:workflows";
import { HTTPException } from "hono/http-exception";
import type { Env, SnapshotRow } from "./env";
import { CAPTURE_BATCH, getBuild, refuseAboveDailySnapshots } from "./pipeline";
import { inspectPng } from "./png";
import { getManifest, keys, type Manifest } from "./storage";

export type Declaration =
  | { kind: "storybook"; manifest: Manifest; viewports: number[] }
  | { kind: "images"; manifest: Manifest };

/** An images snapshot has no viewport: CI chose its size. */
export const NO_VIEWPORT = 0;

const HASH_RE = /^[0-9a-f]{64}$/;
const MAX_NAME_CHARS = 1000;
const NAME_RE = /^[^\p{Cc}/](?:[^\p{Cc}]*[^\p{Cc}/])?$/u;

export interface ImageLimits {
  maxImages: number;
  maxImageBytes: number;
  maxBuildBytes: number;
}

const badRequest = (message: string) => new HTTPException(400, { message });

function imageName(value: unknown): string {
  const valid =
    typeof value === "string" &&
    value.length <= MAX_NAME_CHARS &&
    NAME_RE.test(value) &&
    value.split("/").every((part) => part.trim() !== "");
  if (valid) return value;
  throw badRequest(
    `Invalid image name: ${String(value).slice(0, 100)}. A name is 1 to ${MAX_NAME_CHARS} characters, ` +
      "without control characters, empty or blank folders or a leading or trailing slash.",
  );
}

function imageEntry(value: unknown, maxImageBytes: number): { name: string; hash: string; size: number } {
  const entry = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const name = imageName(entry.name);
  if (typeof entry.hash !== "string" || !HASH_RE.test(entry.hash))
    throw badRequest(`Invalid hash for ${name}`);
  const size = entry.size;
  if (!Number.isInteger(size) || (size as number) < 1) throw badRequest(`Invalid size for ${name}`);
  if ((size as number) > maxImageBytes) {
    throw new HTTPException(413, {
      message: `${name} is above the limit of ${maxImageBytes / 1024 / 1024} MB per image (MAX_IMAGE_MB).`,
    });
  }
  return { name, hash: entry.hash, size: size as number };
}

export function imageManifestOf(value: unknown, limits: ImageLimits): Manifest {
  if (!Array.isArray(value) || value.length === 0 || value.length > limits.maxImages) {
    throw badRequest(
      `images must contain between 1 and ${limits.maxImages} entries (MAX_SNAPSHOTS_PER_BUILD)`,
    );
  }
  // Names come from CI; without a prototype, a name such as __proto__ is an ordinary key.
  const manifest: Manifest = Object.create(null);
  let totalBytes = 0;
  for (const raw of value) {
    const { name, hash, size } = imageEntry(raw, limits.maxImageBytes);
    if (Object.hasOwn(manifest, name)) throw badRequest(`The image ${name} is declared twice`);
    manifest[name] = hash;
    totalBytes += size;
  }
  if (totalBytes > limits.maxBuildBytes) {
    throw new HTTPException(413, {
      message:
        `The images are ${Math.ceil(totalBytes / 1024 / 1024)} MB, above the limit of ` +
        `${limits.maxBuildBytes / 1024 / 1024} MB (MAX_BUILD_MB).`,
    });
  }
  return manifest;
}

/**
 * What the store step will copy into the build: the stored size of every name's image, so a hash
 * declared under many names counts once per name. Declared sizes are CI's word and are not used.
 */
export async function bytesToStore(env: Env, projectId: string, manifest: Manifest): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COALESCE(SUM(f.size), 0) AS n FROM json_each(?1) AS j
     JOIN files AS f ON f.project_id = ?2 AND f.hash = j.value`,
  )
    .bind(JSON.stringify(Object.values(manifest)), projectId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export function snapshotLabels(name: string): { title: string; name: string } {
  const slash = name.lastIndexOf("/");
  if (slash === -1) return { title: name, name };
  return { title: name.slice(0, slash), name: name.slice(slash + 1) };
}

async function manifestOfBuild(env: Env, buildId: string): Promise<Manifest> {
  const manifest = await getManifest(env, buildId);
  if (!manifest) throw new Error("The list of images is missing");
  return manifest;
}

export async function planImages(env: Env, buildId: string): Promise<number> {
  const manifest = await manifestOfBuild(env, buildId);
  await refuseAboveDailySnapshots(env, buildId, Object.keys(manifest).length);
  const insert = env.DB.prepare(
    `INSERT OR IGNORE INTO snapshots (build_id, story_id, title, name, viewport, status)
     VALUES (?, ?, ?, ?, ?, 'queued')`,
  );
  const statements = Object.keys(manifest).map((id) => {
    const { title, name } = snapshotLabels(id);
    return insert.bind(buildId, id, title, name, NO_VIEWPORT);
  });
  for (let i = 0; i < statements.length; i += 100) {
    await env.DB.batch(statements.slice(i, i + 100));
  }
  const left = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM snapshots WHERE build_id = ? AND status = 'queued'",
  )
    .bind(buildId)
    .first<{ n: number }>();
  return left?.n ?? 0;
}

const PNG = { httpMetadata: { contentType: "image/png" } };

async function storeImage(env: Env, projectId: string, row: SnapshotRow, hash: string | undefined) {
  const obj = hash ? await env.BUCKET.get(keys.file(projectId, hash)) : null;
  if (!obj || !hash) {
    return env.DB.prepare("UPDATE snapshots SET status = 'error', error = ? WHERE id = ?")
      .bind("The image was not uploaded", row.id)
      .run();
  }
  const png = new Uint8Array(await obj.arrayBuffer());
  const { width, height } = inspectPng(png);
  await env.BUCKET.put(keys.snapshotImage(row.build_id, row.id, "current"), png, PNG);
  return env.DB.prepare(
    "UPDATE snapshots SET status = 'captured', image_hash = ?, width = ?, height = ? WHERE id = ?",
  )
    .bind(hash, width, height, row.id)
    .run();
}

export async function storeImagesBatch(env: Env, buildId: string): Promise<number> {
  const build = await getBuild(env, buildId);
  if (build.status !== "capturing") throw new NonRetryableError(build.error ?? "The build was cancelled");
  const manifest = await manifestOfBuild(env, buildId);
  const { results: rows } = await env.DB.prepare(
    "SELECT * FROM snapshots WHERE build_id = ? AND status = 'queued' ORDER BY id LIMIT ?",
  )
    .bind(buildId, CAPTURE_BATCH)
    .all<SnapshotRow>();
  for (const row of rows) await storeImage(env, build.project_id, row, manifest[row.story_id]);
  const left = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM snapshots WHERE build_id = ? AND status = 'queued'",
  )
    .bind(buildId)
    .first<{ n: number }>();
  return left?.n ?? 0;
}
