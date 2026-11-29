import { introspectWorkflowInstance } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SLOT_WAIT_MS } from "../src/worker/capture";
import { CAPTURE_STEP_DEADLINE_MS, STORY_TIMEOUT_MS } from "../src/worker/pipeline";
import { CAPTURE_STEP_OPTIONS } from "../src/worker/workflow";
import { fake, installFakeCapture } from "./fake-capture";
import {
  createProject,
  createTestEnv,
  detail,
  type Files,
  type Json,
  login,
  solid,
  storybook,
  type TestEnv,
  upload,
} from "./helpers";

installFakeCapture();

let t: TestEnv;
let cookie: string;
let token: string;

beforeAll(async () => {
  t = await createTestEnv({ realWorkflows: true });
});
afterAll(() => t.dispose());
beforeEach(async () => {
  await t.reset();
  fake.reset();
  cookie = await login(t);
  token = await createProject(t, cookie);
});

async function buildWithEngine(files: Files, branch: string): Promise<string> {
  let instance: Awaited<ReturnType<typeof introspectWorkflowInstance>> | undefined;
  try {
    const { id } = await upload(t, token, files, { branch }, async (buildId) => {
      instance = await introspectWorkflowInstance(t.env.CAPTURE_WORKFLOW, buildId);
    });
    await instance!.waitForStatus("complete");
    return id;
  } finally {
    await instance?.dispose();
  }
}

describe("capture workflow on the Workflows engine", () => {
  it("bounds retries after browser acquisition has handled rate limits", () => {
    expect(CAPTURE_STEP_OPTIONS).toEqual({
      retries: { limit: 3, delay: "1 second", backoff: "constant" },
      timeout: "10 minutes",
    });
  });

  it("ends a capture step before its timeout, after waiting for a browser and finishing the story in progress", () => {
    const stepTimeoutMs = 10 * 60_000;
    expect(SLOT_WAIT_MS, "a step that waited for a browser still captures").toBeLessThan(
      CAPTURE_STEP_DEADLINE_MS,
    );
    expect(CAPTURE_STEP_DEADLINE_MS + 2 * STORY_TIMEOUT_MS + 60_000).toBeLessThanOrEqual(stepTimeoutMs);
  });

  it("captures, compares and settles a build", async () => {
    fake.renders.set("a--a", await solid(40, 20, [255, 255, 255]));
    fake.renders.set("b--b", await solid(40, 20, [255, 255, 255]));
    const main = await buildWithEngine(storybook({ "a--a": {}, "b--b": {} }, { v: "1" }), "main");
    expect((await detail(t, cookie, main)).build.status).toBe("accepted");

    fake.renders.set("a--a", await solid(40, 20, [255, 0, 0]));
    const feature = await buildWithEngine(storybook({ "a--a": {}, "b--b": {} }, { v: "2" }), "feature");
    const d = await detail(t, cookie, feature);
    expect(d.build).toMatchObject({ status: "pending", baselineBuildId: main });
    expect(d.snapshots.map((s: Json) => [s.storyId, s.status])).toEqual([
      ["a--a", "changed"],
      ["b--b", "unchanged"],
    ]);
  });

  it("splits a build that needs several batches and several browsers", async () => {
    const ids = Array.from({ length: 120 }, (_, i) => `story--n${i}`);
    for (const id of ids) fake.renders.set(id, await solid(8, 8, [0, 0, 0]));
    const id = await buildWithEngine(storybook(Object.fromEntries(ids.map((s) => [s, {}]))), "main");
    const d = await detail(t, cookie, id);
    expect(d.build.status).toBe("accepted");
    expect(d.counts).toMatchObject({ total: 120, new: 120 });
    expect(fake.calls).toHaveLength(120);
  });

  it("gives the reason of a step that must not be retried without the engine's name for the error", async () => {
    const id = await buildWithEngine(storybook({ "a--docs": { type: "docs" } }), "main");
    expect((await detail(t, cookie, id)).build).toMatchObject({
      status: "failed",
      error: "The Storybook contains no stories to capture",
    });
  });

  it("ends the workflow normally when the build itself fails", async () => {
    fake.renders.set("a--a", { error: "boom" });
    const id = await buildWithEngine(storybook({ "a--a": {} }), "main");
    expect((await detail(t, cookie, id)).build).toMatchObject({
      status: "failed",
      error: "1 story failed to render",
    });
  });
});
