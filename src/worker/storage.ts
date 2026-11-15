import type { Env } from "./env";
import { signingKey } from "./secret";
import { hmacHex } from "./util";

/** path -> sha256 of every file in an uploaded Storybook build. */
export type Manifest = Record<string, string>;

export const keys = {
  file: (projectId: string, hash: string) => `files/${projectId}/${hash}`,
  manifest: (buildId: string) => `builds/${buildId}/manifest.json`,
  image: (projectId: string, hash: string) => `images/${projectId}/${hash}.png`,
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

/**
 * Two capability tokens guard the hosted Storybook of a build:
 * - `view` is handed to signed-in reviewers.
 * - `capture` is used by the screenshot browser, so that captures can be told apart from views.
 *
 * Neither is a secret from the uploaded Storybook itself (a page can read its own URL), which is
 * why both only ever give access to sandboxed responses.
 */
export async function storybookToken(env: Env, buildId: string, kind: "view" | "capture"): Promise<string> {
  return (await hmacHex(await signingKey(env), `storybook:${kind}:${buildId}`)).slice(0, 40);
}
