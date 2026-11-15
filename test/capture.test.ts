import puppeteer from "@cloudflare/puppeteer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireBrowser, captureStory, closeBrowser } from "../src/worker/capture";
import type { Env } from "../src/worker/env";
import { LOOKS_RENDERED, RENDER_STATE, SETTLE } from "../src/worker/inpage";

// The Browser Rendering client: each test decides what its calls do.
const client = {
  connect: vi.spyOn(puppeteer, "connect"),
  launch: vi.spyOn(puppeteer, "launch"),
  sessions: vi.spyOn(puppeteer, "sessions"),
};
const env = { BROWSER: {} } as Env;
const bytes = (...values: number[]) => new Uint8Array(values);

interface PageScript {
  /** HTTP status of the Storybook iframe. */
  status?: number;
  /** What the render watcher reports: "rendered", "error:<message>" or "" (nothing yet). */
  state?: string;
  looksRendered?: boolean;
  /** Content height reported once the page has settled. */
  height?: number;
  /** Successive screenshots; the last one repeats. */
  shots?: Uint8Array[];
  gotoError?: Error;
}

function fakePage(script: PageScript = {}) {
  const shots = [...(script.shots ?? [bytes(1)])];
  const clips: unknown[] = [];
  const page = {
    clips,
    viewport: () => ({ width: 1280, height: 800 }),
    async goto() {
      if (script.gotoError) throw script.gotoError;
      const status = script.status ?? 200;
      return { ok: () => status < 400, status: () => status };
    },
    async evaluate(source: string) {
      if (source === RENDER_STATE) return script.state ?? "rendered";
      if (source === LOOKS_RENDERED) return script.looksRendered ?? false;
      if (source === SETTLE) return script.height ?? 120;
      throw new Error("unexpected script");
    },
    async screenshot(options: { clip: unknown }) {
      clips.push(options.clip);
      return shots.length > 1 ? shots.shift()! : shots[0]!;
    },
  };
  return page;
}

const capture = (page: ReturnType<typeof fakePage>) =>
  captureStory(page as never, { url: "https://vrt.test/_sb/b/t/iframe.html?id=a--a" });

describe("captureStory", () => {
  it("returns a screenshot cropped to the height of the content", async () => {
    const page = fakePage({ height: 120, shots: [bytes(1, 2, 3)] });
    expect(await capture(page)).toEqual({ ok: true, png: bytes(1, 2, 3) });
    expect(page.clips[0]).toEqual({ x: 0, y: 0, width: 1280, height: 120 });
  });

  it("keeps shooting until two consecutive screenshots are identical", async () => {
    const page = fakePage({ shots: [bytes(1), bytes(2), bytes(3), bytes(3)] });
    expect(await capture(page)).toEqual({ ok: true, png: bytes(3) });
    expect(page.clips).toHaveLength(4);
  });

  it("reports a story that never stops changing", async () => {
    let n = 0;
    const page = fakePage();
    page.screenshot = async () => bytes(n++);
    const result = await capture(page);
    expect(result).toMatchObject({ ok: false, retryable: false });
    expect(result.ok || result.error).toMatch(/never stopped changing/);
  });

  it("caps the height of a runaway page and falls back to the viewport when it is unknown", async () => {
    const tall = fakePage({ height: 250_000 });
    await capture(tall);
    expect(tall.clips[0]).toMatchObject({ height: 10_000 });

    const unknown = fakePage({ height: 0 });
    await capture(unknown);
    expect(unknown.clips[0]).toMatchObject({ height: 800 });
  });

  it("reports the error a story threw, without retrying", async () => {
    const page = fakePage({ state: "error:TypeError: x is undefined" });
    expect(await capture(page)).toEqual({ ok: false, error: "TypeError: x is undefined", retryable: false });
    expect(page.clips).toEqual([]);
  });

  it("marks a navigation timeout as worth retrying", async () => {
    const page = fakePage({ gotoError: new Error("Navigation timeout of 30000 ms exceeded") });
    expect(await capture(page)).toMatchObject({ ok: false, retryable: true });
  });

  it("throws when the Storybook itself cannot be loaded, so the whole step is retried", async () => {
    // The message becomes the build's error, so it must not contain the capture URL.
    await expect(capture(fakePage({ status: 404 }))).rejects.toThrow(
      /^The hosted Storybook returned HTTP 404$/,
    );
    await expect(capture(fakePage({ gotoError: new Error("Target closed") }))).rejects.toThrow(
      "Target closed",
    );
  });

  describe("when the story never reports that it rendered", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("times out after 15 seconds if nothing is visible", async () => {
      const result = capture(fakePage({ state: "", looksRendered: false }));
      await vi.advanceTimersByTimeAsync(16_000);
      expect(await result).toEqual({
        ok: false,
        error: "Timed out waiting for the story to render",
        retryable: true,
      });
    });

    it("captures anyway if the page shows content", async () => {
      const result = capture(fakePage({ state: "", looksRendered: true, shots: [bytes(7)] }));
      await vi.advanceTimersByTimeAsync(16_000);
      expect(await result).toEqual({ ok: true, png: bytes(7) });
    });
  });
});

describe("acquireBrowser", () => {
  const browser = { id: "browser" };

  beforeEach(() => {
    client.connect.mockReset();
    client.launch.mockReset().mockResolvedValue(browser as never);
    client.sessions.mockReset().mockResolvedValue([]);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reconnects to the browser of the previous step", async () => {
    client.connect.mockResolvedValue(browser as never);
    expect(await acquireBrowser(env, "session-1", 10)).toBe(browser);
    expect(client.connect).toHaveBeenCalledWith(env.BROWSER, "session-1");
    expect(client.launch).not.toHaveBeenCalled();
  });

  it("launches a new browser when that session is gone", async () => {
    client.connect.mockRejectedValue(new Error("session not found"));
    expect(await acquireBrowser(env, "session-1", 10)).toBe(browser);
    expect(client.launch).toHaveBeenCalledTimes(1);
  });

  it("lets an abandoned browser close itself after a minute", async () => {
    await acquireBrowser(env, null, 10);
    expect(client.launch).toHaveBeenCalledWith(env.BROWSER, { keep_alive: 60_000 });
  });

  it("refuses to open more browsers than MAX_CONCURRENT_BROWSERS", async () => {
    client.sessions.mockResolvedValue([{}, {}, {}] as never);
    await expect(acquireBrowser(env, null, 3)).rejects.toThrow(/3 browsers are already open \(limit 3\)/);
    expect(client.launch).not.toHaveBeenCalled();

    expect(await acquireBrowser(env, null, 4)).toBe(browser);
  });

  it("still launches where open sessions cannot be listed", async () => {
    client.sessions.mockRejectedValue(new Error("not supported"));
    expect(await acquireBrowser(env, null, 1)).toBe(browser);
  });

  it("retries a launch that fails transiently", async () => {
    vi.useFakeTimers();
    client.launch
      .mockRejectedValueOnce(new Error("429 rate limit"))
      .mockRejectedValueOnce(new Error("429 rate limit"))
      .mockResolvedValue(browser as never);
    const result = acquireBrowser(env, null, 10);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toBe(browser);
    expect(client.launch).toHaveBeenCalledTimes(3);
  });

  it("gives up after four attempts", async () => {
    vi.useFakeTimers();
    client.launch.mockRejectedValue(new Error("429 rate limit"));
    const result = expect(acquireBrowser(env, null, 10)).rejects.toThrow("429 rate limit");
    await vi.advanceTimersByTimeAsync(20_000);
    await result;
    expect(client.launch).toHaveBeenCalledTimes(4);
  });
});

describe("closeBrowser", () => {
  it("closes the session, and does not mind if it is already gone", async () => {
    const close = vi.fn();
    client.connect.mockReset().mockResolvedValue({ close } as never);
    await closeBrowser(env, "session-1");
    expect(close).toHaveBeenCalled();

    client.connect.mockRejectedValue(new Error("gone"));
    await expect(closeBrowser(env, "session-1")).resolves.toBeUndefined();

    client.connect.mockClear();
    await closeBrowser(env, null);
    expect(client.connect).not.toHaveBeenCalled();
  });
});
