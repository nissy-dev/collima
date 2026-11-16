import type { Env } from "./env";
import { signingKey } from "./secret";
import { hmacHex } from "./util";

/** Storybook path to its sha256. */
export type Manifest = Record<string, string>;

export const IMAGE_KINDS = ["current", "baseline", "diff"] as const;
export type ImageKind = (typeof IMAGE_KINDS)[number];

export const keys = {
  file: (projectId: string, hash: string) => `files/${projectId}/${hash}`,
  buildPrefix: (buildId: string) => `builds/${buildId}/`,
  manifest: (buildId: string) => `builds/${buildId}/manifest.json`,
  snapshotImage: (buildId: string, snapshotId: number, kind: ImageKind) =>
    `builds/${buildId}/snapshots/${snapshotId}/${kind}.png`,
};

const manifestCache = new Map<string, Manifest>();

export async function getManifest(env: Env, buildId: string): Promise<Manifest | null> {
  const cached = manifestCache.get(buildId);
  if (cached) return cached;
  const obj = await env.BUCKET.get(keys.manifest(buildId));
  if (!obj) return null;
  const manifest = (await obj.json()) as Manifest;
  const oldest = manifestCache.keys().next().value;
  if (manifestCache.size >= 8 && oldest !== undefined) manifestCache.delete(oldest);
  manifestCache.set(buildId, manifest);
  return manifest;
}

/** A page can read its own URL, so this only grants sandboxed responses. */
export async function storybookToken(env: Env, buildId: string, kind: "view" | "capture"): Promise<string> {
  return (await hmacHex(await signingKey(env), `storybook:${kind}:${buildId}`)).slice(0, 40);
}
