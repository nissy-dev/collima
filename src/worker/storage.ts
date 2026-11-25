import type { Env } from "./env";
import { signingKey } from "./secret";
import { hmacHex, safeEqual } from "./util";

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

const HOUR_MS = 60 * 60_000;
export const VIEW_LINK_MS = 24 * HOUR_MS;
const VIEW_TOKEN_RE = /^(\d{1,15})-([0-9a-f]{40})$/;

async function sign(env: Env, message: string): Promise<string> {
  return (await hmacHex(await signingKey(env), message)).slice(0, 40);
}

/**
 * The folder of a build's Storybook for people. A page can read its own URL, so the link only grants
 * sandboxed responses, and it expires. Links made in the same hour are equal, so the browser cache
 * keeps working.
 */
export async function storybookPath(env: Env, buildId: string, nowMs = Date.now()): Promise<string> {
  const expiresAt = Math.ceil(nowMs / HOUR_MS) * HOUR_MS + VIEW_LINK_MS;
  return `/_sb/${buildId}/${expiresAt}-${await sign(env, `storybook:view:${buildId}:${expiresAt}`)}/`;
}

/** Milliseconds the view token stays valid, or null when it is not a token of this build. */
export async function viewTokenLifetime(
  env: Env,
  buildId: string,
  token: string,
  nowMs = Date.now(),
): Promise<number | null> {
  const match = VIEW_TOKEN_RE.exec(token);
  if (!match) return null;
  const [, expiresAt = "", signature = ""] = match;
  const expected = await sign(env, `storybook:view:${buildId}:${expiresAt}`);
  if (!(await safeEqual(signature, expected))) return null;
  return Number(expiresAt) - nowMs;
}

/**
 * The folder the capturing browser loads. `captureKey` exists only while the build is capturing,
 * so the link stops working when the capture ends.
 */
export async function capturePath(env: Env, buildId: string, captureKey: string): Promise<string> {
  return `/_capture/${buildId}/${await captureToken(env, buildId, captureKey)}/`;
}

export async function captureToken(env: Env, buildId: string, captureKey: string): Promise<string> {
  return sign(env, `storybook:capture:${buildId}:${captureKey}`);
}
