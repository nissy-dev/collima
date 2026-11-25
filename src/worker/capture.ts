import puppeteer, { type Browser, type Page } from "@cloudflare/puppeteer";
import type { Env } from "./env";
import { INSTALL_RENDER_WATCHER, LOOKS_RENDERED, RENDER_STATE, SETTLE } from "./inpage";

const NAVIGATION_TIMEOUT_MS = 30_000;
const RENDER_TIMEOUT_MS = 15_000;
const VIEWPORT_HEIGHT = 800;
const WORKER_MAX_PNG_HEIGHT = 10_000;
const SLOT_POLL_MS = 10_000;
export const SLOT_WAIT_MS = 5 * 60_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function connectIfSessionAlive(env: Env, sessionId: string): Promise<Browser | null> {
  try {
    return await puppeteer.connect(env.BROWSER, sessionId);
  } catch {
    return null;
  }
}

function isStoryTimeout(message: string): boolean {
  return /timeout|timed out/i.test(message);
}

export async function acquireBrowser(
  env: Env,
  sessionId: string | null,
  maxConcurrent: number,
  allowedHost: string,
): Promise<Browser> {
  if (sessionId) {
    const existing = await connectIfSessionAlive(env, sessionId);
    if (existing) return existing;
  }
  await waitForBrowserSlot(env, maxConcurrent);
  for (let attempt = 0; ; attempt++) {
    try {
      // Stays open across the next workflow step, then closes and stops billing.
      return await puppeteer.launch(env.BROWSER, {
        keep_alive: 60_000,
        guardrails: { allowedDomains: [allowedHost] },
      });
    } catch (err) {
      if (attempt >= 3) throw err;
      await sleep(1000 * 2 ** attempt);
    }
  }
}

async function openBrowsers(env: Env): Promise<Awaited<ReturnType<typeof puppeteer.limits>> | null> {
  try {
    const current = await puppeteer.limits(env.BROWSER);
    return Array.isArray(current?.activeSessions) ? current : null;
  } catch {
    return null;
  }
}

/**
 * Waits while other builds hold every browser, for less than the capture step's timeout, so that the
 * step's own retries keep waiting before the build fails.
 */
async function waitForBrowserSlot(env: Env, maxConcurrent: number): Promise<void> {
  for (let waited = 0; ; waited += SLOT_POLL_MS) {
    const current = await openBrowsers(env);
    if (!current) return;
    const open = current.activeSessions.length;
    if (open < maxConcurrent) {
      if (current.allowedBrowserAcquisitions < 1) await sleep(current.timeUntilNextAllowedBrowserAcquisition);
      return;
    }
    if (waited >= SLOT_WAIT_MS) {
      throw new Error(
        `${open} browsers are already open (limit ${maxConcurrent}); waiting for one to finish`,
      );
    }
    await sleep(SLOT_POLL_MS);
  }
}

export async function closeBrowser(env: Env, sessionId: string | null): Promise<void> {
  if (!sessionId) return;
  try {
    const browser = await puppeteer.connect(env.BROWSER, sessionId);
    await browser.close();
  } catch {
    // Session already closed.
  }
}

export async function browserCloseReason(env: Env, sessionId: string): Promise<string | null> {
  try {
    const session = (await puppeteer.history(env.BROWSER)).find((item) => item.sessionId === sessionId);
    return session?.closeReasonText ?? null;
  } catch {
    return null;
  }
}

export async function openCapturePage(
  browser: Browser,
  viewport: number,
  headers?: Record<string, string>,
): Promise<Page> {
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    const cdp = await page.createCDPSession();
    // A background page gets no frames, and its screenshots stall.
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    // Resizing later races the compositor and can screenshot the old surface.
    await page.setViewport({
      width: viewport,
      height: VIEWPORT_HEIGHT,
      deviceScaleFactor: 1,
    });
    // The compositor adopts the viewport only after a screenshot.
    await page.screenshot({
      type: "png",
      clip: { x: 0, y: 0, width: viewport, height: 1 },
    });
    // Otherwise these follow the host machine.
    await page.emulateMediaFeatures([
      { name: "prefers-reduced-motion", value: "reduce" },
      { name: "prefers-color-scheme", value: "light" },
    ]);
    if (headers) await page.setExtraHTTPHeaders(headers);
    await page.evaluateOnNewDocument(INSTALL_RENDER_WATCHER);
    return page;
  } catch (err) {
    await context.close().catch(() => {});
    throw err;
  }
}

export async function closeCapturePage(page: Page): Promise<void> {
  await page.browserContext().close();
}

export type CaptureResult =
  | { ok: true; png: Uint8Array }
  /** `retryable`: the failure may be load, not the story. */
  | { ok: false; error: string; retryable: boolean };

const STABLE_ATTEMPTS = 5;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

async function waitForRender(page: Page): Promise<CaptureResult | null> {
  let state = "";
  const deadline = Date.now() + RENDER_TIMEOUT_MS;
  while (Date.now() < deadline) {
    state = (await page.evaluate(RENDER_STATE)) as string;
    if (state) break;
    await sleep(25);
  }
  if (state.startsWith("error:")) {
    return { ok: false, error: state.slice("error:".length), retryable: false };
  }
  if (!state && !((await page.evaluate(LOOKS_RENDERED)) as boolean)) {
    return {
      ok: false,
      error: "Timed out waiting for the story to render",
      retryable: true,
    };
  }
  return null;
}

async function stableScreenshot(
  page: Page,
  clip: { x: number; y: number; width: number; height: number },
): Promise<CaptureResult> {
  const shoot = async () =>
    new Uint8Array(
      (await page.screenshot({
        type: "png",
        clip,
        captureBeyondViewport: true,
      })) as Uint8Array,
    );
  let png = await shoot();
  for (let attempt = 0; attempt < STABLE_ATTEMPTS; attempt++) {
    const next = await shoot();
    if (sameBytes(png, next)) return { ok: true, png };
    png = next;
    await sleep(50 * (attempt + 1));
  }
  return {
    ok: false,
    error: "The story never stopped changing between screenshots",
    retryable: false,
  };
}

/** Story failures return `{ ok: false }`; other failures throw. */
export async function captureStory(page: Page, opts: { url: string }): Promise<CaptureResult> {
  try {
    const width = page.viewport()?.width;
    if (!width) throw new Error("The page was not opened with openCapturePage");
    const response = await page.goto(opts.url, {
      waitUntil: "load",
      timeout: NAVIGATION_TIMEOUT_MS,
    });
    if (!response?.ok()) {
      // The URL holds the capture token, and this text is stored on the build.
      throw new Error(`The hosted Storybook returned HTTP ${response?.status() ?? "no response"}`);
    }

    const problem = await waitForRender(page);
    if (problem) return problem;
    const height = Math.min(Number(await page.evaluate(SETTLE)) || VIEWPORT_HEIGHT, WORKER_MAX_PNG_HEIGHT);
    return await stableScreenshot(page, { x: 0, y: 0, width, height });
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    // The URL holds the capture token, and this text is stored on the build.
    const message = raw.replaceAll(opts.url, "the story");
    if (isStoryTimeout(message)) return { ok: false, error: message, retryable: true };
    throw message === raw ? err : new Error(message);
  }
}

/** Tests replace this object, so the pipeline must go through it. */
export const browserDriver = {
  acquireBrowser,
  closeBrowser,
  browserCloseReason,
  openCapturePage,
  closeCapturePage,
  captureStory,
};
