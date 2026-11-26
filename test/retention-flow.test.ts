import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
  storybookLink,
  type TestEnv,
  upload,
} from "./helpers";
import { integrityProblems } from "./integrity";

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
afterEach(async () => {
  expect(await integrityProblems(t.env)).toEqual([]);
});

const iframeOf = async (buildId: string) =>
  (await storybookLink(t, cookie, buildId)).replace("index.html", "iframe.html");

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

  it("keeps the default-branch build that a build still capturing will compare with", async () => {
    const old = await build(t, token, storybook({ "a--a": {} }, { v: "1" }), { branch: "main" });
    await t.env.DB.prepare("UPDATE builds SET created_at = ? WHERE id = ?")
      .bind(Date.now() - 40 * DAY, old)
      .run();
    const pr = await upload(t, token, storybook({ "a--a": {} }, { v: "2" }), {
      branch: "feature",
      pr: 5,
      commit: "bbbb222",
    });
    await build(t, token, storybook({ "a--a": {} }, { v: "3" }), { branch: "main", commit: "cccc333" });

    await cleanup(t.env, Date.now());
    await runWorkflow(t, pr.id);
    expect((await detail(t, cookie, pr.id)).build).toMatchObject({ baselineBuildId: old, status: "passed" });
  });

  it("forgets a file that an upload stored again while the run deleted it, so the next upload sends it", async () => {
    const files = storybook({ "a--a": {} });
    await build(t, token, files, { branch: "feature" });
    await t.env.DB.prepare("DELETE FROM builds").run();
    await t.env.DB.prepare("UPDATE files SET last_used_at = ?")
      .bind(Date.now() - 40 * DAY)
      .run();

    const bucket = t.env.BUCKET;
    const racing = Object.create(bucket) as R2Bucket;
    let raced = false;
    racing.delete = async (objectKeys: string | string[]) => {
      if (!raced) {
        raced = true;
        t.env.BUCKET = bucket;
        await upload(t, token, files, { branch: "feature", commit: "bbbb222" });
        t.env.BUCKET = racing;
      }
      return bucket.delete(objectKeys);
    };
    t.env.BUCKET = racing;
    await cleanup(t.env, Date.now());
    t.env.BUCKET = bucket;
    expect(raced).toBe(true);

    const next = await build(t, token, files, { branch: "feature", commit: "cccc333" });
    expect((await detail(t, cookie, next)).build).toMatchObject({ error: null });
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

  it("hands the build back to finalize when stopping older builds fails after it was claimed", async () => {
    const db = t.env.DB;
    let failed = false;
    t.env.DB = new Proxy(db, {
      get(target, prop) {
        const value = Reflect.get(target, prop);
        if (prop !== "prepare") return typeof value === "function" ? value.bind(target) : value;
        return (sql: string) => {
          if (!failed && sql.includes("SET status = 'failed', error = ?1, finished_at = ?2")) {
            failed = true;
            throw new Error("D1_ERROR: transient");
          }
          return target.prepare(sql);
        };
      },
    });
    const id = await declared();
    const first = await call(t, `/api/ci/builds/${id}/finalize`, { method: "POST", token });
    t.env.DB = db;

    expect(failed).toBe(true);
    expect(first.status).toBe(500);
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
