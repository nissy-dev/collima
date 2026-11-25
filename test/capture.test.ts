import puppeteer from "@cloudflare/puppeteer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acquireBrowser,
  browserCloseReason,
  captureStory,
  closeBrowser,
  openCapturePage,
  SLOT_WAIT_MS,
} from "../src/worker/capture";
import type { Env } from "../src/worker/env";
import { LOOKS_RENDERED, RENDER_STATE, SETTLE } from "../src/worker/inpage";

const client = {
  connect: vi.spyOn(puppeteer, "connect"),
  history: vi.spyOn(puppeteer, "history"),
  limits: vi.spyOn(puppeteer, "limits"),
  launch: vi.spyOn(puppeteer, "launch"),
  sessions: vi.spyOn(puppeteer, "sessions"),
};
const env = { BROWSER: {} } as Env;
const bytes = (...values: number[]) => new Uint8Array(values);
const acquire = acquireBrowser as unknown as (
  env: Env,
  sessionId: string | null,
  maxConcurrent: number,
  allowedHost: string,
) => ReturnType<typeof acquireBrowser>;

interface PageScript {
  status?: number;
  state?: "rendered" | `error:${string}` | "";
  looksRendered?: boolean;
  height?: number;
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
  captureStory(page as never, {
    url: "https://vrt.test/_sb/b/t/iframe.html?id=a--a",
  });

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
    expect(await capture(page)).toEqual({
      ok: false,
      error: "TypeError: x is undefined",
      retryable: false,
    });
    expect(page.clips).toEqual([]);
  });

  it("marks a navigation timeout as worth retrying", async () => {
    const page = fakePage({
      gotoError: new Error("Navigation timeout of 30000 ms exceeded"),
    });
    expect(await capture(page)).toMatchObject({ ok: false, retryable: true });
  });

  it("throws when the Storybook itself cannot be loaded, so the whole step is retried", async () => {
    await expect(
      capture(fakePage({ status: 404 })),
      "the build error must not include the capture URL",
    ).rejects.toThrow(/^The hosted Storybook returned HTTP 404$/);
    await expect(capture(fakePage({ gotoError: new Error("Target closed") }))).rejects.toThrow(
      "Target closed",
    );
  });

  it("keeps the capture URL out of a navigation error, which is stored on the build", async () => {
    const url = "https://vrt.test/_sb/b/t/iframe.html?id=a--a";
    const error = await capture(fakePage({ gotoError: new Error(`net::ERR_ABORTED at ${url}`) })).catch(
      (err: Error) => err.message,
    );
    expect(error).toBe("net::ERR_ABORTED at the story");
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
    client.limits.mockReset().mockResolvedValue({
      activeSessions: [],
      allowedBrowserAcquisitions: 1,
      maxConcurrentSessions: 200,
      timeUntilNextAllowedBrowserAcquisition: 0,
    });
    client.launch.mockReset().mockResolvedValue(browser as never);
    client.sessions.mockReset().mockResolvedValue([]);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reconnects to the browser of the previous step", async () => {
    client.connect.mockResolvedValue(browser as never);
    expect(await acquire(env, "session-1", 10, "vrt.test")).toBe(browser);
    expect(client.connect).toHaveBeenCalledWith(env.BROWSER, "session-1");
    expect(client.launch).not.toHaveBeenCalled();
  });

  it("launches a new browser when that session is gone", async () => {
    client.connect.mockRejectedValue(new Error("session not found"));
    expect(await acquire(env, "session-1", 10, "vrt.test")).toBe(browser);
    expect(client.launch).toHaveBeenCalledTimes(1);
  });

  it("lets an abandoned browser close itself after a minute", async () => {
    await acquire(env, null, 10, "vrt.test");
    expect(client.launch).toHaveBeenCalledWith(env.BROWSER, {
      keep_alive: 60_000,
      guardrails: { allowedDomains: ["vrt.test"] },
    });
  });

  it("waits, then refuses, rather than open more browsers than MAX_CONCURRENT_BROWSERS", async () => {
    vi.useFakeTimers();
    client.limits.mockResolvedValue({ activeSessions: [{}, {}, {}] } as never);
    const refused = expect(acquire(env, null, 3, "vrt.test")).rejects.toThrow(
      /3 browsers are already open \(limit 3\)/,
    );
    await vi.advanceTimersByTimeAsync(SLOT_WAIT_MS + 10_000);
    await refused;
    expect(client.launch).not.toHaveBeenCalled();

    expect(await acquire(env, null, 4, "vrt.test")).toBe(browser);
  });

  it("launches once another build closes a browser while it waits", async () => {
    vi.useFakeTimers();
    client.limits
      .mockResolvedValueOnce({ activeSessions: [{}, {}, {}] } as never)
      .mockResolvedValueOnce({ activeSessions: [{}, {}, {}] } as never)
      .mockResolvedValue({ activeSessions: [{}, {}], allowedBrowserAcquisitions: 1 } as never);
    const launched = acquire(env, null, 3, "vrt.test");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await launched).toBe(browser);
    expect(client.launch).toHaveBeenCalledTimes(1);
  });

  it("still launches where limits cannot be listed", async () => {
    client.limits.mockRejectedValue(new Error("not supported"));
    expect(await acquire(env, null, 1, "vrt.test")).toBe(browser);
  });

  it("still launches where limits come back without the open sessions, as in local development", async () => {
    client.limits.mockResolvedValue({} as never);
    expect(await acquire(env, null, 1, "vrt.test")).toBe(browser);
  });

  it("waits for Browser Run's reported acquisition delay", async () => {
    vi.useFakeTimers();
    client.limits.mockResolvedValue({
      activeSessions: [],
      allowedBrowserAcquisitions: 0,
      maxConcurrentSessions: 200,
      timeUntilNextAllowedBrowserAcquisition: 20_000,
    });
    const result = acquire(env, null, 10, "vrt.test");
    await vi.advanceTimersByTimeAsync(19_999);
    expect(client.launch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe(browser);
  });

  it("retries a launch that fails transiently", async () => {
    vi.useFakeTimers();
    client.launch
      .mockRejectedValueOnce(new Error("429 rate limit"))
      .mockRejectedValueOnce(new Error("429 rate limit"))
      .mockResolvedValue(browser as never);
    const result = acquire(env, null, 10, "vrt.test");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toBe(browser);
    expect(client.launch).toHaveBeenCalledTimes(3);
  });

  it("gives up after four attempts", async () => {
    vi.useFakeTimers();
    client.launch.mockRejectedValue(new Error("429 rate limit"));
    const result = expect(acquire(env, null, 10, "vrt.test")).rejects.toThrow("429 rate limit");
    await vi.advanceTimersByTimeAsync(20_000);
    await result;
    expect(client.launch).toHaveBeenCalledTimes(4);
  });
});

describe("openCapturePage", () => {
  it("isolates each page lane in its own browser context", async () => {
    const page = {
      createCDPSession: async () => ({ send: async () => {} }),
      setViewport: async () => {},
      screenshot: async () => bytes(1),
      emulateMediaFeatures: async () => {},
      evaluateOnNewDocument: async () => {},
    };
    const context = {
      newPage: vi.fn().mockResolvedValue(page),
      close: vi.fn(),
    };
    const browser = {
      createBrowserContext: vi.fn().mockResolvedValue(context),
      newPage: vi.fn(),
    };

    expect(await openCapturePage(browser as never, 1280)).toBe(page);
    expect(browser.createBrowserContext).toHaveBeenCalledOnce();
    expect(browser.newPage).not.toHaveBeenCalled();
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

describe("browserCloseReason", () => {
  it("returns the close reason for the failed session", async () => {
    client.history.mockReset().mockResolvedValue([
      { sessionId: "other", closeReasonText: "NormalClosure" },
      { sessionId: "session-1", closeReasonText: "ChromiumCrashed" },
    ] as never);
    expect(await browserCloseReason(env, "session-1")).toBe("ChromiumCrashed");
  });

  it("returns null when history is unavailable", async () => {
    client.history.mockReset().mockRejectedValue(new Error("unavailable"));
    expect(await browserCloseReason(env, "session-1")).toBeNull();
  });
});
