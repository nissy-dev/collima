import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../src/worker/env";
import { runCapture } from "../src/worker/workflow";
import { fake, installFakeCapture } from "./fake-capture";
import {
  build,
  call,
  createProject,
  createTestEnv,
  detail,
  type Files,
  login,
  solid,
  storybook,
  type TestEnv,
  upload,
} from "./helpers";
import { integrityProblems } from "./integrity";

installFakeCapture();

const WHITE = await solid(40, 20, [255, 255, 255]);
const RED = await solid(40, 20, [255, 0, 0]);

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
  cookie = await login(t);
  token = await createProject(t, cookie);
});
afterEach(async () => {
  expect(await integrityProblems(t.env)).toEqual([]);
});

const oneStory = (version: string): Files => storybook({ "a--a": {} }, { "version.txt": version });

/** Runs the workflow, running `retried` a second time after its first run committed. */
async function runRetrying(buildId: string, retried: string): Promise<void> {
  const step = {
    async do(name: string, a: unknown, b?: unknown) {
      const run = (b ?? a) as () => Promise<unknown>;
      if (name === retried) await run();
      return run();
    },
  };
  await runCapture(t.env, buildId, step as unknown as Parameters<typeof runCapture>[2]);
}

describe("a workflow step that Workflows runs again after it committed", () => {
  it.each(["choose baseline", "finish"])("does not fail the build when %s is retried", async (retried) => {
    fake.renders.set("a--a", WHITE);
    const { id } = await upload(t, token, oneStory("1"), { branch: "main" });
    await runRetrying(id, retried);
    expect((await detail(t, cookie, id)).build).toMatchObject({ status: "accepted", error: null });
  });
});

/** Holds the first status write of a review until `release` is called. */
function holdFirstReviewSettle(): { reached: Promise<void>; release: () => void } {
  const db = t.env.DB;
  let reach!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = false;
  const prepare = (sql: string) => {
    const statement = db.prepare(sql);
    if (held || !/^\s*UPDATE builds SET status\b/.test(sql)) return statement;
    held = true;
    return {
      bind: (...values: unknown[]) => {
        const bound = statement.bind(...values);
        return {
          first: async () => {
            reach();
            await released;
            return bound.first();
          },
        };
      },
    };
  };
  t.env.DB = new Proxy(db, {
    get: (target, key) => (key === "prepare" ? prepare : Reflect.get(target, key, target)),
  }) as Env["DB"];
  return { reached, release };
}

describe("two reviewers answering the same build at once", () => {
  it("leaves the build status matching the last verdict", async () => {
    fake.renders.set("a--a", WHITE);
    await build(t, token, oneStory("1"), { branch: "main" });
    fake.renders.set("a--a", RED);
    const id = await build(t, token, oneStory("2"), { branch: "feature" });
    const pending = await detail(t, cookie, id);
    expect(pending.build.status).toBe("pending");
    const snapshotIds = pending.snapshots.map((s: { id: number }) => s.id);

    const review = (verdict: string) =>
      call(t, `/api/builds/${id}/review`, { method: "POST", cookie, body: { review: verdict, snapshotIds } });
    const { reached, release } = holdFirstReviewSettle();
    const accepting = review("accepted");
    await reached;
    expect((await review("rejected")).status).toBe(200);
    release();
    expect((await accepting).status).toBe(200);

    const d = await detail(t, cookie, id);
    expect(d.snapshots.map((s: { review: string }) => s.review)).toEqual(["rejected"]);
    expect(d.build.status).toBe("rejected");
  });
});
