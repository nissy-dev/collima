// A stand-in for the browser in pipeline tests: each story "renders" the PNG (or the failure)
// the test registered for it.
import { browserDriver } from "../src/worker/capture";

type Render = Uint8Array | { error: string; retryable?: boolean };

export const fake = {
  renders: new Map<string, Render>(),
  /** Every capture attempt, as `storyId@viewport`. */
  calls: [] as string[],
  /** Stories whose next attempt times out once. */
  failOnce: new Set<string>(),
  browsers: 0,
  reset() {
    this.renders.clear();
    this.calls.length = 0;
    this.failOnce.clear();
    this.browsers = 0;
  },
};

const driver = {
  async acquireBrowser() {
    fake.browsers++;
    return { sessionId: () => "session-1", disconnect: async () => {}, close: async () => {} };
  },
  async closeBrowser() {},
  async openCapturePage(_browser: unknown, viewport: number) {
    return { viewport, close: async () => {} };
  },
  async captureStory(page: { viewport: number }, opts: { url: string }) {
    const id = new URL(opts.url).searchParams.get("id") ?? "";
    fake.calls.push(`${id}@${page.viewport}`);
    if (fake.failOnce.delete(id)) return { ok: false, error: "Timed out", retryable: true };
    const render = fake.renders.get(id);
    if (!render) return { ok: false, error: `No render registered for ${id}`, retryable: false };
    if (render instanceof Uint8Array) return { ok: true, png: render };
    return { ok: false, error: render.error, retryable: render.retryable ?? false };
  },
};

/** Make the pipeline use the fake browser from now on. Call it once, at the top of a test file. */
export function installFakeCapture(): void {
  Object.assign(browserDriver, driver);
}
