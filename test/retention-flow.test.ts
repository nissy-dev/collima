import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cleanup } from "../src/worker/retention";
import { fake, installFakeCapture } from "./fake-capture";
import {
  build,
  call,
  createProject,
  createTestEnv,
  describeFiles,
  detail,
  type Json,
  login,
  runWorkflow,
  solid,
  storybook,
  type TestEnv,
} from "./helpers";

installFakeCapture();

const WHITE = await solid(40, 20, [255, 255, 255]);
const DAY = 24 * 60 * 60 * 1000;

let t: TestEnv;
let cookie: string;
let token: string;

beforeAll(async () => {
  t = await createTestEnv();
});
afterAll(() => t.dispose());
beforeEach(async () => {
  await t.reset();
  fake.reset();
  const stored = await t.env.BUCKET.list();
  if (stored.objects.length) await t.env.BUCKET.delete(stored.objects.map((o) => o.key));
  cookie = await login(t);
  token = await createProject(t, cookie);
  fake.renders.set("a--a", WHITE);
});

const iframeOf = async (buildId: string) =>
  (await detail(t, cookie, buildId)).storybookUrl.replace("index.html", "iframe.html") as string;

describe("retention and the Storybooks of the builds it keeps", () => {
  it("keeps serving the Storybook of the newest good default-branch build, however old it gets", async () => {
    const id = await build(t, token, storybook({ "a--a": {} }), { branch: "main" });
    const url = await iframeOf(id);

    await cleanup(t.env, Date.now() + 31 * DAY);

    expect(await t.env.DB.prepare("SELECT status FROM builds WHERE id = ?").bind(id).first()).toEqual({
      status: "accepted",
    });
    expect((await call(t, url)).status).toBe(200);
  });

  it("answers 404 for the Storybook of a build it deleted", async () => {
    const id = await build(t, token, storybook({ "a--a": {} }), { branch: "feature" });
    const url = await iframeOf(id);
    expect((await call(t, url)).status).toBe(200);

    expect(await cleanup(t.env, Date.now() + 10 * DAY)).toMatchObject({ builds: 1 });

    expect((await call(t, url)).status).toBe(404);
  });

  it("makes an upload send again the files it deleted, so the next build still finds them", async () => {
    const files = storybook({ "a--a": {} });
    await build(t, token, files, { branch: "feature" });
    await cleanup(t.env, Date.now() + 40 * DAY);

    const described = await describeFiles(files);
    const created = (await (
      await call(t, "/api/ci/builds", {
        method: "POST",
        token,
        body: {
          branch: "main",
          commit: "bbbb222",
          files: described.map(({ path, hash, size }) => ({ path, hash, size })),
        },
      })
    ).json()) as Json;
    expect(created.missing.length).toBeGreaterThan(0);
    for (const hash of created.missing) {
      const file = described.find((f) => f.hash === hash)!;
      await call(t, `/api/ci/builds/${created.id}/files/${hash}`, { method: "PUT", token, raw: file.bytes });
    }
    expect((await call(t, `/api/ci/builds/${created.id}/finalize`, { method: "POST", token })).status).toBe(
      200,
    );
    await runWorkflow(t, created.id);
    expect((await detail(t, cookie, created.id)).build).toMatchObject({ error: null, status: "accepted" });
  });
});

describe("finalize when Workflows cannot start the capture", () => {
  async function declared() {
    const described = await describeFiles(storybook({ "a--a": {} }));
    const created = (await (
      await call(t, "/api/ci/builds", {
        method: "POST",
        token,
        body: {
          branch: "main",
          commit: "abcdef1",
          files: described.map(({ path, hash, size }) => ({ path, hash, size })),
        },
      })
    ).json()) as Json;
    for (const f of described) {
      await call(t, `/api/ci/builds/${created.id}/files/${f.hash}`, { method: "PUT", token, raw: f.bytes });
    }
    return created.id as string;
  }

  it("leaves the build uploading, so that finalizing again starts the capture", async () => {
    const workflows = t.env.CAPTURE_WORKFLOW;
    const create = workflows.create.bind(workflows);
    let attempts = 0;
    workflows.create = (async (options: Parameters<typeof create>[0]) => {
      attempts++;
      if (attempts === 1) throw new Error("Workflows unavailable");
      return create(options);
    }) as typeof workflows.create;
    const id = await declared();

    expect((await call(t, `/api/ci/builds/${id}/finalize`, { method: "POST", token })).status).toBe(500);
    expect(await t.env.DB.prepare("SELECT status FROM builds WHERE id = ?").bind(id).first()).toEqual({
      status: "uploading",
    });
    expect((await call(t, `/api/ci/builds/${id}/finalize`, { method: "POST", token })).status).toBe(200);
    expect(t.startedWorkflows).toEqual([id]);
  });

  it("keeps the build capturing when the instance exists although creating it reported an error", async () => {
    const workflows = t.env.CAPTURE_WORKFLOW;
    const create = workflows.create.bind(workflows);
    workflows.create = (async (options: Parameters<typeof create>[0]) => {
      await create(options);
      throw new Error("The response was lost");
    }) as typeof workflows.create;
    const id = await declared();

    expect((await call(t, `/api/ci/builds/${id}/finalize`, { method: "POST", token })).status).toBe(200);
    expect(await t.env.DB.prepare("SELECT status FROM builds WHERE id = ?").bind(id).first()).toEqual({
      status: "capturing",
    });
  });
});
