import { browserDriver } from "../src/worker/capture";

type Outcome = Uint8Array | Error | { error: string; retryable?: boolean };
type Render = Outcome | (() => Promise<Outcome>);

export const fake = {
  renders: new Map<string, Render>(),
  calls: [] as string[],
  urls: [] as string[],
  failOnce: new Set<string>(),
  browsers: 0,
  allowedHosts: [] as string[],
  closedBrowsers: 0,
  closedPages: 0,
  closeReason: null as string | null,
  reset() {
    this.renders.clear();
    this.calls.length = 0;
    this.urls.length = 0;
    this.failOnce.clear();
    this.browsers = 0;
    this.allowedHosts.length = 0;
    this.closedBrowsers = 0;
    this.closedPages = 0;
    this.closeReason = null;
  },
};

const driver = {
  async acquireBrowser(_env: unknown, _sessionId: unknown, _maxConcurrent: unknown, allowedHost: string) {
    fake.browsers++;
    fake.allowedHosts.push(allowedHost);
    return {
      sessionId: () => "session-1",
      disconnect: async () => {},
      close: async () => {
        fake.closedBrowsers++;
      },
    };
  },
  async closeBrowser() {},
  async browserCloseReason() {
    return fake.closeReason;
  },
  async openCapturePage(_browser: unknown, viewport: number) {
    return { viewport };
  },
  async closeCapturePage() {
    fake.closedPages++;
  },
  async captureStory(page: { viewport: number }, opts: { url: string }) {
    const id = new URL(opts.url).searchParams.get("id") ?? "";
    fake.calls.push(`${id}@${page.viewport}`);
    fake.urls.push(opts.url);
    if (fake.failOnce.delete(id)) return { ok: false, error: "Timed out", retryable: true };
    const configured = fake.renders.get(id);
    const render = typeof configured === "function" ? await configured() : configured;
    if (!render)
      return {
        ok: false,
        error: `No render registered for ${id}`,
        retryable: false,
      };
    if (render instanceof Error) throw render;
    if (render instanceof Uint8Array) return { ok: true, png: render };
    return {
      ok: false,
      error: render.error,
      retryable: render.retryable ?? false,
    };
  },
};

export function installFakeCapture(): void {
  Object.assign(browserDriver, driver);
}
