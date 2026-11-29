import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearTemplateCheckCache, templateCacheFresh } from "../src/worker/template-update";
import { call, createTestEnv, type Json, type TestEnv } from "./helpers";

const INCLUDED = "a".repeat(40);
const NEWER = "b".repeat(40);
const TEMPLATE_MAIN = "https://api.github.com/repos/nissy-dev/collima/commits/main";
const HOUR_MS = 60 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;

let t: TestEnv;
let now = 0;

beforeAll(async () => {
  t = await createTestEnv();
});
afterAll(() => t.dispose());
beforeEach(async () => {
  await t.reset();
  clearTemplateCheckCache();
  now = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function github(body: string, status = 200) {
  const fetch = vi.fn(async () => new Response(body, { status }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function lastRequest(fetch: ReturnType<typeof vi.fn>): { url: string; headers: Headers } {
  const [url, init] = fetch.mock.calls.at(-1) as [string, RequestInit | undefined];
  return { url, headers: new Headers(init?.headers) };
}

const updateAvailable = async () => ((await (await call(t, "/api/me")).json()) as Json).updateAvailable;

describe("template update notice", () => {
  it("stays hidden when this deployment recorded no template commit", async () => {
    const fetch = github(`${NEWER}\n`);
    expect(await updateAvailable()).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("stays hidden when the template has not moved", async () => {
    t.env.TEMPLATE_REVISION = INCLUDED;
    github(`${INCLUDED.toUpperCase()}\n`);
    expect(await updateAvailable()).toBe(false);
  });

  it("shows when the template main commit is different", async () => {
    t.env.TEMPLATE_REVISION = INCLUDED;
    const fetch = github(`${NEWER}\n`);
    expect(await updateAvailable()).toBe(true);
    const request = lastRequest(fetch);
    expect(request.url).toBe(TEMPLATE_MAIN);
    expect(request.headers.get("authorization")).toBeNull();
    expect(request.headers.get("accept")).toBe("application/vnd.github.sha");
  });

  it("hides the notice when GitHub returns nothing usable, and does not ask again immediately", async () => {
    t.env.TEMPLATE_REVISION = INCLUDED;
    const fetch = github("nope");
    expect(await updateAvailable()).toBe(false);
    expect(await updateAvailable()).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);

    now = RETRY_MS;
    expect(await updateAvailable()).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("reuses a template commit until the hour is up", async () => {
    t.env.TEMPLATE_REVISION = INCLUDED;
    const fetch = github(`${NEWER}\n`);
    expect(await updateAvailable()).toBe(true);
    expect(await updateAvailable()).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(templateCacheFresh({ sha: NEWER, at: 0 }, HOUR_MS - 1)).toBe(true);
    expect(templateCacheFresh({ sha: NEWER, at: 0 }, HOUR_MS)).toBe(false);
    expect(templateCacheFresh({ sha: null, at: 0 }, RETRY_MS)).toBe(false);
  });

  it("hides the notice when GitHub is unavailable", async () => {
    t.env.TEMPLATE_REVISION = INCLUDED;
    github("", 503);
    expect(await updateAvailable()).toBe(false);
  });
});
