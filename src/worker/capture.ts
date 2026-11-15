import puppeteer, { type Browser, type Page } from "@cloudflare/puppeteer";
import type { Env } from "./env";
import { INSTALL_RENDER_WATCHER, LOOKS_RENDERED, RENDER_STATE, SETTLE } from "./inpage";

const NAVIGATION_TIMEOUT_MS = 30_000;
const RENDER_TIMEOUT_MS = 15_000;
const VIEWPORT_HEIGHT = 800;
/** Keeps a runaway page from producing an image too large to decode in a Worker. */
const MAX_HEIGHT = 10_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Reconnect to a browser left open by a previous batch, or start a new one. */
export async function acquireBrowser(
  env: Env,
  sessionId: string | null,
  maxConcurrent: number,
): Promise<Browser> {
  if (sessionId) {
    try {
      return await puppeteer.connect(env.BROWSER, sessionId);
    } catch {
      // The session timed out or was recycled; fall through to a fresh browser.
    }
  }
  // Concurrent browsers above the plan's allowance are billed per browser, so builds queue
  // here (the workflow step retries) rather than open one more.
  let open = 0;
  try {
    open = (await puppeteer.sessions(env.BROWSER)).length;
  } catch {
    // Not available (e.g. local development): nothing to enforce.
  }
  if (open >= maxConcurrent) {
    throw new Error(`${open} browsers are already open (limit ${maxConcurrent}); waiting for one to finish`);
  }
  // Launching can fail transiently (rate limits, several shards starting at once). A few quick
  // attempts here are much cheaper than failing the workflow step and waiting for its retry.
  for (let attempt = 0; ; attempt++) {
    try {
      // keep_alive only has to bridge the gap between two workflow steps; an abandoned
      // browser then closes itself (and stops costing) after a minute.
      return await puppeteer.launch(env.BROWSER, { keep_alive: 60_000 });
    } catch (err) {
      if (attempt >= 3) throw err;
      await sleep(1000 * 2 ** attempt);
    }
  }
}

export async function closeBrowser(env: Env, sessionId: string | null): Promise<void> {
  if (!sessionId) return;
  try {
    const browser = await puppeteer.connect(env.BROWSER, sessionId);
    await browser.close();
  } catch {
    // Already gone.
  }
}

/**
 * Open a page that can be reused for many stories and captured in parallel with other pages.
 *
 * Chrome throttles pages that are not in front: animation frames stop and screenshots stall.
 * Focus emulation makes every page behave as the visible, focused one, which is what allows
 * several pages of one browser to render and be captured at the same time.
 */
export async function openCapturePage(
  browser: Browser,
  viewport: number,
  headers?: Record<string, string>,
): Promise<Page> {
  const page = await browser.newPage();
  const cdp = await page.createCDPSession();
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  // The width is fixed for the life of the page. Resizing a page between stories races with
  // the compositor and occasionally yields a screenshot of the old surface.
  await page.setViewport({ width: viewport, height: VIEWPORT_HEIGHT, deviceScaleFactor: 1 });
  // A new page starts at Chrome's default window size. One throwaway screenshot forces the
  // compositor to adopt the new size before any story is captured.
  await page.screenshot({ type: "png", clip: { x: 0, y: 0, width: viewport, height: 1 } });
  // Pin what would otherwise follow the machine the browser happens to run on.
  await page.emulateMediaFeatures([
    { name: "prefers-reduced-motion", value: "reduce" },
    { name: "prefers-color-scheme", value: "light" },
  ]);
  if (headers) await page.setExtraHTTPHeaders(headers);
  await page.evaluateOnNewDocument(INSTALL_RENDER_WATCHER);
  return page;
}

export type CaptureResult =
  | { ok: true; png: Uint8Array }
  /** `retryable` marks failures that may be caused by load rather than by the story. */
  | { ok: false; error: string; retryable: boolean };

const STABLE_ATTEMPTS = 5;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Render one story on a page opened with `openCapturePage` and take a screenshot cropped to
 * its content. Story-level problems are returned as `{ ok: false }`; infrastructure problems throw.
 */
export async function captureStory(page: Page, opts: { url: string }): Promise<CaptureResult> {
  try {
    const width = page.viewport()?.width;
    if (!width) throw new Error("The page was not opened with openCapturePage");
    const response = await page.goto(opts.url, {
      waitUntil: "load",
      timeout: NAVIGATION_TIMEOUT_MS,
    });
    if (!response?.ok()) {
      // The Storybook itself is unreachable: that is not this story's fault.
      // (The URL carries the capture token, and this message ends up in the build's error.)
      throw new Error(`The hosted Storybook returned HTTP ${response?.status() ?? "no response"}`);
    }

    let state = "";
    const deadline = Date.now() + RENDER_TIMEOUT_MS;
    while (Date.now() < deadline) {
      state = (await page.evaluate(RENDER_STATE)) as string;
      if (state) break;
      await sleep(25);
    }
    if (!state) {
      const visible = (await page.evaluate(LOOKS_RENDERED)) as boolean;
      if (!visible) {
        return { ok: false, error: "Timed out waiting for the story to render", retryable: true };
      }
    } else if (state.startsWith("error:")) {
      return { ok: false, error: state.slice("error:".length), retryable: false };
    }

    const height = Math.min(Number(await page.evaluate(SETTLE)) || VIEWPORT_HEIGHT, MAX_HEIGHT);
    const shoot = async () =>
      new Uint8Array(
        (await page.screenshot({
          type: "png",
          clip: { x: 0, y: 0, width, height },
          captureBeyondViewport: true,
        })) as Uint8Array,
      );
    // Keep shooting until two consecutive screenshots are identical, so a frame caught
    // mid-paint (late image, font swap, resize) never becomes a snapshot.
    let png = await shoot();
    for (let attempt = 0; attempt < STABLE_ATTEMPTS; attempt++) {
      const next = await shoot();
      if (sameBytes(png, next)) return { ok: true, png };
      png = next;
      await sleep(50 * (attempt + 1));
    }
    return { ok: false, error: "The story never stopped changing between screenshots", retryable: false };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // A page-level timeout is attributable to the story; anything else is retried by the workflow.
    if (/timeout|timed out/i.test(message)) return { ok: false, error: message, retryable: true };
    throw err;
  }
}

/**
 * Everything the pipeline needs from a browser. The pipeline goes through this object, which
 * is the one place where tests put a stand-in for the browser.
 */
export const browserDriver = { acquireBrowser, closeBrowser, openCapturePage, captureStory };
