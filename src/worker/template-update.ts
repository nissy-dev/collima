import type { Env } from "./env";

export const TEMPLATE_CHECK_CACHE = "collima.templateCheck";
const TEMPLATE_MAIN = "https://api.github.com/repos/nissy-dev/collima/commits/main";
const SHA = /^[0-9a-f]{40}$/;
const FRESH_MS = 60 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;

interface TemplateCache {
  sha: string | null;
  at: number;
}

export function clearTemplateCheckCache(): void {
  delete (globalThis as Record<string, unknown>)[TEMPLATE_CHECK_CACHE];
}

export function templateCacheFresh(cache: TemplateCache, nowMs: number): boolean {
  return nowMs - cache.at < (cache.sha === null ? RETRY_MS : FRESH_MS);
}

export async function templateUpdateAvailable(env: Env): Promise<boolean> {
  const included = env.TEMPLATE_REVISION?.trim().toLowerCase() ?? "";
  if (!SHA.test(included)) return false;
  const current = await currentTemplateSha(Date.now());
  return current !== null && current !== included;
}

async function currentTemplateSha(nowMs: number): Promise<string | null> {
  const cache = readCache();
  if (cache && templateCacheFresh(cache, nowMs)) return cache.sha;
  const sha = await fetchTemplateSha();
  (globalThis as Record<string, unknown>)[TEMPLATE_CHECK_CACHE] = { sha, at: nowMs } satisfies TemplateCache;
  return sha;
}

function readCache(): TemplateCache | null {
  const value = (globalThis as Record<string, unknown>)[TEMPLATE_CHECK_CACHE];
  if (!value || typeof value !== "object") return null;
  const cache = value as TemplateCache;
  if (typeof cache.at !== "number") return null;
  if (cache.sha !== null && typeof cache.sha !== "string") return null;
  return cache;
}

async function fetchTemplateSha(): Promise<string | null> {
  try {
    const response = await fetch(TEMPLATE_MAIN, {
      headers: { accept: "application/vnd.github.sha", "user-agent": "collima" },
      cache: "no-store",
    });
    if (!response.ok) return null;
    const sha = (await response.text()).trim().toLowerCase();
    return SHA.test(sha) ? sha : null;
  } catch {
    return null;
  }
}
