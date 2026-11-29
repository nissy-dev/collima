import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SnapshotStatus } from "../src/worker/env";
import { utcDay } from "../src/worker/limits";
import {
  CAPTURE_STEP_DEADLINE_MS,
  captureBatch,
  chooseBaseline,
  compareBatch,
  copyRemovedBatch,
  markRemoved,
  planSnapshots,
  reviewSnapshots,
  STORY_TIMEOUT_MS,
  settleBuild,
} from "../src/worker/pipeline";
import { cleanup } from "../src/worker/retention";
import { fake, installFakeCapture } from "./fake-capture";
import {
  build,
  call,
  createProject,
  createTestEnv,
  detail,
  type Files,
  type Json,
  login,
  runWorkflow,
  solid,
  storybook,
  type TestEnv,
  upload,
} from "./helpers";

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

const versionedStorybook = (version: string, ids: string[]): Files =>
  storybook(Object.fromEntries(ids.map((id) => [id, {}])), {
    "version.txt": version,
  });

const render = (renders: Record<string, Uint8Array>) => {
  for (const [id, png] of Object.entries(renders)) fake.renders.set(id, png);
};

const byStory = (d: Json) =>
  Object.fromEntries(d.snapshots.map((s: Json) => [`${s.storyId}@${s.viewport}`, s]));

const review = (buildId: string, body: unknown) =>
  call(t, `/api/builds/${buildId}/review`, {
    method: "POST",
    cookie,
    body,
  }).then((r) => r.json() as Json);

describe("first build on the default branch", () => {
  it("restricts the browser session to the capture origin", async () => {
    render({ "a--a": WHITE });
    await build(t, token, versionedStorybook("1", ["a--a"]), {
      branch: "main",
    });
    expect(fake.allowedHosts).toEqual(["vrt.test"]);
  });

  it("accepts the changes of a default-branch build automatically, with the upload token alone", async () => {
    render({ "button--primary": WHITE, "button--ghost": RED });
    const id = await build(t, token, versionedStorybook("1", ["button--primary", "button--ghost"]), {
      branch: "main",
    });

    const d = await detail(t, cookie, id);
    expect(d.build).toMatchObject({ number: 1, status: "accepted", baselineBuildId: null });
    expect(d.counts).toMatchObject({ total: 2, new: 2, accepted: 2, unreviewed: 0 });
    expect(d.snapshots.map((s: Json) => [s.status, s.review, s.reviewedBy])).toEqual([
      ["new", "accepted", "auto (default branch)"],
      ["new", "accepted", "auto (default branch)"],
    ]);
    expect(d.snapshots[0]).toMatchObject({ width: 40, height: 20 });
  });

  it("does not auto-accept a pull request build whose branch is the default branch", async () => {
    render({ "button--primary": WHITE });
    const id = await build(t, token, versionedStorybook("1", ["button--primary"]), {
      branch: "main",
      pr: 12,
    });

    const d = await detail(t, cookie, id);
    expect(d.build).toMatchObject({ status: "pending" });
    expect(d.snapshots[0]).toMatchObject({ review: null, reviewedBy: null });
  });

  it("does not auto-accept a build on another branch", async () => {
    render({ "button--primary": WHITE });
    const id = await build(t, token, versionedStorybook("1", ["button--primary"]), { branch: "feature" });

    expect((await detail(t, cookie, id)).build).toMatchObject({ status: "pending" });
  });

  it("records the browser time it used", async () => {
    render({ "a--a": WHITE });
    const id = await build(t, token, versionedStorybook("1", ["a--a"]), {
      branch: "main",
    });
    const usage = await t.env.DB.prepare("SELECT browser_ms FROM usage WHERE day = ?").bind(utcDay()).first();
    const row = await t.env.DB.prepare("SELECT browser_ms FROM builds WHERE id = ?").bind(id).first();
    expect(usage).not.toBeNull();
    expect(row!.browser_ms).toBe(usage!.browser_ms);
  });
});

describe("comparison with the baseline", () => {
  it("passes when nothing changed", async () => {
    render({ "a--a": WHITE, "b--b": RED });
    const main = await build(t, token, versionedStorybook("1", ["a--a", "b--b"]), { branch: "main" });
    const feature = await build(t, token, versionedStorybook("2", ["a--a", "b--b"]), { branch: "feature" });

    const d = await detail(t, cookie, feature);
    expect(d.build).toMatchObject({ status: "passed", baselineBuildId: main });
    expect(d.baseline).toMatchObject({ id: main, number: 1, branch: "main" });
    expect(d.counts).toMatchObject({
      total: 2,
      unchanged: 2,
      changed: 0,
      new: 0,
    });
  });

  it("finds changed, new and removed stories and waits for a review", async () => {
    render({ "a--a": WHITE, "b--b": WHITE, "c--c": WHITE });
    await build(t, token, versionedStorybook("1", ["a--a", "b--b", "c--c"]), {
      branch: "main",
    });

    render({ "a--a": RED, "d--d": WHITE });
    const id = await build(t, token, versionedStorybook("2", ["a--a", "b--b", "d--d"]), {
      branch: "feature",
    });

    const d = await detail(t, cookie, id);
    expect(d.build.status).toBe("pending");
    expect(d.counts).toEqual({
      total: 3,
      unchanged: 1,
      changed: 1,
      new: 1,
      removed: 1,
      error: 0,
      accepted: 0,
      rejected: 0,
      unreviewed: 2,
    });
    const s = byStory(d);
    expect(s["a--a@1280"]).toMatchObject({
      status: "changed",
      diffPixels: 40 * 20,
      review: null,
    });
    expect(s["b--b@1280"]).toMatchObject({
      status: "unchanged",
      diffPixels: 0,
      diff: null,
    });
    expect(s["c--c@1280"]).toMatchObject({ status: "removed", image: null });
    expect(s["d--d@1280"]).toMatchObject({ status: "new", baseline: null });
    expect(s["c--c@1280"].baseline).toBe(s["b--b@1280"].image);

    const changedShot = s["a--a@1280"];
    for (const kind of ["current", "baseline", "diff"]) {
      const res = await call(t, `/img/${id}/${changedShot.id}/${kind}`, {
        cookie,
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
    }
    const removedShot = s["c--c@1280"];
    expect((await call(t, `/img/${id}/${removedShot.id}/baseline`, { cookie })).status).toBe(200);
    expect((await call(t, `/img/${id}/${changedShot.id}/diff`)).status).toBe(401);
    expect((await call(t, `/img/${id}/${s["b--b@1280"].id}/diff`, { cookie })).status).toBe(404);
  });

  it("treats a change of size as a change", async () => {
    render({ "a--a": WHITE });
    await build(t, token, versionedStorybook("1", ["a--a"]), {
      branch: "main",
    });
    render({ "a--a": await solid(40, 30, [255, 255, 255]) });
    const id = await build(t, token, versionedStorybook("2", ["a--a"]), {
      branch: "feature",
    });
    const d = await detail(t, cookie, id);
    expect(d.snapshots[0]).toMatchObject({
      status: "changed",
      diffPixels: 40 * 10,
      height: 30,
    });
  });

  it("captures every story at every viewport", async () => {
    render({ "a--a": WHITE, "b--b": RED });
    const id = await build(t, token, versionedStorybook("1", ["a--a", "b--b"]), {
      branch: "main",
      viewports: [375, 1280],
    });
    const d = await detail(t, cookie, id);
    expect(Object.keys(byStory(d)).sort()).toEqual(["a--a@1280", "a--a@375", "b--b@1280", "b--b@375"]);
    expect([...fake.calls].sort()).toEqual(["a--a@1280", "a--a@375", "b--b@1280", "b--b@375"]);
  });
});

describe("review", () => {
  let id: string;
  let changed: number;
  let added: number;

  beforeEach(async () => {
    render({ "a--a": WHITE, "b--b": WHITE });
    await build(t, token, versionedStorybook("1", ["a--a", "b--b"]), {
      branch: "main",
    });
    render({ "a--a": RED, "c--c": WHITE });
    id = await build(t, token, versionedStorybook("2", ["a--a", "b--b", "c--c"]), { branch: "feature" });
    const s = byStory(await detail(t, cookie, id));
    changed = s["a--a@1280"].id;
    added = s["c--c@1280"].id;
  });

  it("accepts the build once every change is accepted", async () => {
    expect(await review(id, { snapshotIds: [changed], review: "accepted" })).toEqual({ status: "pending" });
    expect(await review(id, { snapshotIds: [added], review: "accepted" })).toEqual({ status: "accepted" });
    const s = byStory(await detail(t, cookie, id));
    expect(s["a--a@1280"]).toMatchObject({
      review: "accepted",
      reviewedBy: "reviewer",
    });
  });

  it("rejects the build as soon as one change is rejected, and can undo it", async () => {
    expect(await review(id, { snapshotIds: [changed], review: "rejected" })).toEqual({ status: "rejected" });
    expect(await review(id, { snapshotIds: [changed], review: null })).toEqual({
      status: "pending",
    });
    const s = byStory(await detail(t, cookie, id));
    expect(s["a--a@1280"]).toMatchObject({ review: null, reviewedBy: null });
  });

  it("replaces GitHub success with pending when a review is undone", async () => {
    await t.env.DB.prepare("UPDATE projects SET repo = ?").bind("acme/app").run();
    t.env.GITHUB_TOKEN = "ghp_test";
    const states: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        states.push(JSON.parse(init.body as string).state);
        return Response.json({}, { status: 201 });
      }),
    );
    try {
      await review(id, { snapshotIds: [changed, added], review: "accepted" });
      await review(id, { snapshotIds: [changed], review: null });
      expect(states).toEqual(["success", "pending"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("leaves the pull request comment to the newest build when an older one on another branch is reviewed", async () => {
    render({ "a--a": RED });
    const older = await build(t, token, versionedStorybook("3", ["a--a"]), { branch: "feature", pr: 5 });
    render({ "a--a": WHITE });
    await build(t, token, versionedStorybook("4", ["a--a"]), {
      branch: "gh-readonly-queue/main/pr-5-abc1234",
      pr: 5,
    });
    await t.env.DB.prepare("UPDATE projects SET repo = ?").bind("acme/app").run();
    t.env.GITHUB_TOKEN = "ghp_test";
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        requests.push(`${init.method} ${url.replace("https://api.github.com", "")}`);
        return init.method === "GET" ? Response.json([]) : Response.json({}, { status: 201 });
      }),
    );
    try {
      await review(older, { review: "rejected" });
      expect(requests).toEqual([expect.stringMatching(/^POST \/repos\/acme\/app\/statuses\//)]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("still updates the pull request comment when the newer build was never finalized", async () => {
    render({ "a--a": RED });
    const older = await build(t, token, versionedStorybook("3", ["a--a"]), { branch: "feature", pr: 5 });
    const abandoned = await call(t, "/api/ci/builds", {
      method: "POST",
      token,
      body: {
        branch: "feature",
        pr: 5,
        commit: "c".repeat(40),
        files: [
          { path: "index.json", hash: "1".repeat(64), size: 1 },
          { path: "iframe.html", hash: "2".repeat(64), size: 1 },
        ],
      },
    });
    expect(abandoned.status).toBe(200);
    await t.env.DB.prepare("UPDATE projects SET repo = ?").bind("acme/app").run();
    t.env.GITHUB_TOKEN = "ghp_test";
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        requests.push(`${init.method} ${url.replace("https://api.github.com", "")}`);
        return init.method === "GET" ? Response.json([]) : Response.json({}, { status: 201 });
      }),
    );
    try {
      await review(older, { review: "accepted" });
      expect(requests).toContain("POST /repos/acme/app/issues/5/comments");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("applies a review without ids to everything still undecided", async () => {
    await review(id, { snapshotIds: [changed], review: "rejected" });
    expect(await review(id, { review: "accepted" })).toEqual({
      status: "rejected",
    });
    const s = byStory(await detail(t, cookie, id));
    expect(s["a--a@1280"].review).toBe("rejected");
    expect(s["c--c@1280"].review).toBe("accepted");
    expect(s["b--b@1280"].review, "an unchanged snapshot is not reviewed").toBeNull();
  });

  it("refuses an unknown verdict and requires a session", async () => {
    const bad = await call(t, `/api/builds/${id}/review`, {
      method: "POST",
      cookie,
      body: { review: "maybe" },
    });
    expect(bad.status).toBe(400);
    const anonymous = await call(t, `/api/builds/${id}/review`, {
      method: "POST",
      body: { review: "accepted" },
    });
    expect(anonymous.status).toBe(401);
  });

  it("refuses a review of a build once CI finalized a newer one on its branch", async () => {
    const newer = await build(t, token, versionedStorybook("3", ["a--a", "b--b", "c--c"]), {
      branch: "feature",
    });

    const res = await call(t, `/api/builds/${id}/review`, {
      method: "POST",
      cookie,
      body: { review: "accepted" },
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Build #3 is newer on this branch: review that one" });
    const older = await detail(t, cookie, id);
    expect(older.build.status).toBe("pending");
    expect(older.newerBuild).toEqual({ id: newer, number: 3 });
    expect(older.snapshots.map((s: Json) => s.review)).toEqual([null, null, null]);

    expect((await detail(t, cookie, newer)).newerBuild).toBeNull();
    expect(await review(newer, { review: "accepted" })).toEqual({ status: "accepted" });
  });

  it("writes no verdict on a build that a newer one replaced while the review was on its way", async () => {
    await build(t, token, versionedStorybook("3", ["a--a", "b--b", "c--c"]), { branch: "feature" });

    const settled = await reviewSnapshots(t.env, id, { review: "accepted", reviewer: "reviewer" });

    expect(settled.status).toBe("pending");
    expect((await detail(t, cookie, id)).snapshots.map((s: Json) => s.review)).toEqual([null, null, null]);
  });

  it("keeps a build reviewable while the newer builds are on another branch or were never finalized", async () => {
    await build(t, token, versionedStorybook("3", ["a--a"]), { branch: "other" });
    const unfinished = await call(t, "/api/ci/builds", {
      method: "POST",
      token,
      body: {
        branch: "feature",
        commit: "c".repeat(40),
        files: [
          { path: "index.json", hash: "1".repeat(64), size: 1 },
          { path: "iframe.html", hash: "2".repeat(64), size: 1 },
        ],
      },
    });
    expect(unfinished.status).toBe(200);

    expect((await detail(t, cookie, id)).newerBuild).toBeNull();
    expect(await review(id, { review: "accepted" })).toEqual({ status: "accepted" });
  });

  it("refuses to review a build that is still running", async () => {
    const running = await upload(t, token, versionedStorybook("3", ["a--a"]), {
      branch: "other",
    });
    const res = await call(t, `/api/builds/${running.id}/review`, {
      method: "POST",
      cookie,
      body: { review: "accepted" },
    });
    expect(res.status).toBe(409);
  });
});

describe("choice of baseline", () => {
  const baselineOf = async (id: string) => (await detail(t, cookie, id)).build.baselineBuildId;

  it("skips unaccepted builds, then baselines the next one on an accepted build", async () => {
    render({ "a--a": WHITE });
    const main = await build(t, token, versionedStorybook("1", ["a--a"]), {
      branch: "main",
    });
    render({ "a--a": RED });
    const pending = await build(t, token, versionedStorybook("2", ["a--a"]), {
      branch: "feature",
    });
    expect((await detail(t, cookie, pending)).build.status).toBe("pending");

    const next = await build(t, token, versionedStorybook("3", ["a--a"]), {
      branch: "feature",
    });
    expect(await baselineOf(next)).toBe(main);

    await review(next, { review: "accepted" });
    const later = await build(t, token, versionedStorybook("4", ["a--a"]), {
      branch: "feature",
    });
    expect(await baselineOf(later)).toBe(next);
    expect((await detail(t, cookie, later)).build.status).toBe("passed");
  });

  it("never uses another feature branch", async () => {
    render({ "a--a": WHITE });
    const main = await build(t, token, versionedStorybook("1", ["a--a"]), {
      branch: "main",
    });
    await build(t, token, versionedStorybook("2", ["a--a"]), {
      branch: "feature",
    });
    const other = await build(t, token, versionedStorybook("3", ["a--a"]), {
      branch: "other",
    });
    expect(await baselineOf(other)).toBe(main);
  });

  it("uses the base branch given by the pull request", async () => {
    render({ "a--a": WHITE });
    await build(t, token, versionedStorybook("1", ["a--a"]), {
      branch: "main",
    });
    const feature = await build(t, token, versionedStorybook("2", ["a--a"]), {
      branch: "feature",
    });
    const stacked = await build(t, token, versionedStorybook("3", ["a--a"]), {
      branch: "stacked",
      baseBranch: "feature",
    });
    expect(await baselineOf(stacked)).toBe(feature);
  });

  it("never takes an accepted pull request whose head branch shares the default branch's name", async () => {
    render({ "a--a": WHITE });
    const main = await build(t, token, versionedStorybook("1", ["a--a"]), { branch: "main" });
    render({ "a--a": RED });
    const forkMain = await build(t, token, versionedStorybook("2", ["a--a"]), {
      branch: "main",
      pr: 5,
      baseBranch: "release",
    });
    await review(forkMain, { review: "accepted" });

    const feature = await build(t, token, versionedStorybook("3", ["a--a"]), {
      branch: "feature",
      pr: 9,
      baseBranch: "main",
    });
    expect(await baselineOf(feature)).toBe(main);
    const again = await build(t, token, versionedStorybook("4", ["a--a"]), { branch: "main", pr: 5 });
    expect(await baselineOf(again), "the pull request still builds on its own accepted build").toBe(forkMain);
  });

  it("keeps comparing a pull request open for more than a week with the changes accepted on it", async () => {
    const DAY = 24 * 60 * 60 * 1000;
    render({ "a--a": WHITE });
    await build(t, token, versionedStorybook("1", ["a--a"]), { branch: "main" });
    render({ "a--a": RED });
    const accepted = await build(t, token, versionedStorybook("2", ["a--a"]), { branch: "feature", pr: 5 });
    await review(accepted, { review: "accepted" });
    await t.env.DB.prepare("UPDATE builds SET created_at = ? WHERE id = ?")
      .bind(Date.now() - 9 * DAY, accepted)
      .run();

    const later = await build(t, token, versionedStorybook("3", ["a--a"]), { branch: "feature", pr: 5 });
    expect(await baselineOf(later)).toBe(accepted);
    expect((await detail(t, cookie, later)).build.status).toBe("passed");
  });

  it("keeps the changes accepted on a fork's main pull request while it stays open for more than a week", async () => {
    const DAY = 24 * 60 * 60 * 1000;
    render({ "a--a": WHITE });
    await build(t, token, versionedStorybook("1", ["a--a"]), { branch: "main" });
    render({ "a--a": RED });
    const accepted = await build(t, token, versionedStorybook("2", ["a--a"]), { branch: "main", pr: 5 });
    await review(accepted, { review: "accepted" });
    await t.env.DB.prepare("UPDATE builds SET created_at = ? WHERE id = ?")
      .bind(Date.now() - 9 * DAY, accepted)
      .run();
    render({ "a--a": WHITE });
    const pending = await build(t, token, versionedStorybook("3", ["a--a"]), { branch: "main", pr: 5 });
    await t.env.DB.prepare("UPDATE builds SET created_at = ? WHERE id = ?")
      .bind(Date.now() - 4 * DAY, pending)
      .run();

    await cleanup(t.env, Date.now());
    render({ "a--a": RED });
    const later = await build(t, token, versionedStorybook("4", ["a--a"]), { branch: "main", pr: 5 });
    expect(await baselineOf(later)).toBe(accepted);
  });

  it("compares a fork's main proposed for another branch with that branch, not with newer main pushes", async () => {
    render({ "a--a": WHITE });
    const release = await build(t, token, versionedStorybook("1", ["a--a"]), { branch: "release" });
    await review(release, { review: "accepted" });
    render({ "a--a": RED });
    await build(t, token, versionedStorybook("2", ["a--a"]), { branch: "main" });
    render({ "a--a": WHITE });
    const forkMain = await build(t, token, versionedStorybook("3", ["a--a"]), {
      branch: "main",
      pr: 7,
      baseBranch: "release",
    });
    expect(await baselineOf(forkMain)).toBe(release);
  });

  it("keeps pull requests from forks with the same branch name apart", async () => {
    render({ "a--a": WHITE });
    const main = await build(t, token, versionedStorybook("1", ["a--a"]), { branch: "main" });
    render({ "a--a": RED });
    const alice = await build(t, token, versionedStorybook("2", ["a--a"]), { branch: "patch-1", pr: 7 });
    await review(alice, { review: "accepted" });
    const mallory = await build(t, token, versionedStorybook("3", ["a--a"]), { branch: "patch-1", pr: 8 });
    expect(await baselineOf(mallory)).toBe(main);
    expect((await detail(t, cookie, mallory)).build.status).toBe("pending");

    const running = await upload(t, token, versionedStorybook("4", ["a--a"]), { branch: "patch-1", pr: 7 });
    await upload(t, token, versionedStorybook("5", ["a--a"]), { branch: "patch-1", pr: 8 });
    expect((await detail(t, cookie, running.id)).build.status).toBe("capturing");
  });

  it("falls back to the default branch when the pull request below has no good build", async () => {
    render({ "a--a": WHITE });
    const main = await build(t, token, versionedStorybook("1", ["a--a"]), { branch: "main" });
    render({ "a--a": RED });
    await build(t, token, versionedStorybook("2", ["a--a"]), { branch: "feat1", pr: 5 });
    const stacked = await build(t, token, versionedStorybook("3", ["a--a"]), {
      branch: "feat2",
      pr: 6,
      baseBranch: "feat1",
    });
    expect(await baselineOf(stacked)).toBe(main);
  });

  it("compares a merge queue build with the accepted build of its pull request", async () => {
    render({ "a--a": WHITE });
    await build(t, token, versionedStorybook("1", ["a--a"]), { branch: "main" });
    render({ "a--a": RED });
    const reviewed = await build(t, token, versionedStorybook("2", ["a--a"]), { branch: "feature", pr: 12 });
    await review(reviewed, { review: "accepted" });
    const queued = await build(t, token, versionedStorybook("3", ["a--a"]), {
      branch: "gh-readonly-queue/main/pr-12-0123abcd",
      pr: 12,
      baseBranch: "main",
    });
    expect(await baselineOf(queued)).toBe(reviewed);
    expect((await detail(t, cookie, queued)).build.status).toBe("passed");
  });

  it("compares a pull request stacked on another one with that pull request's accepted build", async () => {
    render({ "a--a": WHITE });
    await build(t, token, versionedStorybook("1", ["a--a"]), { branch: "main" });
    render({ "a--a": RED });
    const parent = await build(t, token, versionedStorybook("2", ["a--a"]), { branch: "feat1", pr: 5 });
    await review(parent, { review: "accepted" });
    const stacked = await build(t, token, versionedStorybook("3", ["a--a"]), {
      branch: "feat2",
      pr: 6,
      baseBranch: "feat1",
    });
    expect(await baselineOf(stacked)).toBe(parent);
  });

  it("does not count an upload that never finished as activity of the pull request below", async () => {
    const DAY = 24 * 60 * 60 * 1000;
    render({ "a--a": WHITE });
    const main = await build(t, token, versionedStorybook("1", ["a--a"]), { branch: "main" });
    render({ "a--a": RED });
    const parent = await build(t, token, versionedStorybook("2", ["a--a"]), { branch: "feat1", pr: 5 });
    await review(parent, { review: "accepted" });
    const abandoned = await upload(t, token, versionedStorybook("3", ["a--a"]), { branch: "feat1", pr: 5 });
    const age = t.env.DB.prepare("UPDATE builds SET created_at = ? WHERE id = ?");
    await t.env.DB.batch([
      age.bind(Date.now() - 6.5 * DAY, parent),
      t.env.DB.prepare("UPDATE builds SET status = 'uploading', created_at = ? WHERE id = ?").bind(
        Date.now() - 1.5 * DAY,
        abandoned.id,
      ),
    ]);

    const stacked = await build(t, token, versionedStorybook("4", ["a--a"]), {
      branch: "feat2",
      pr: 6,
      baseBranch: "feat1",
    });
    expect(await baselineOf(stacked), "retention may delete the upload, and then the parent").toBe(main);
  });
});

describe("what gets captured", () => {
  it("leaves out docs pages and stories tagged vrt-skip", async () => {
    render({ "a--a": WHITE });
    const files = storybook({
      "a--a": {},
      "a--flaky": { tags: ["vrt-skip"] },
      "a--docs": { type: "docs" },
    });
    const id = await build(t, token, files, { branch: "main" });
    expect((await detail(t, cookie, id)).snapshots.map((s: Json) => s.storyId)).toEqual(["a--a"]);
    expect(fake.calls).toEqual(["a--a@1280"]);
  });

  it("reuses the screenshots of an identical earlier build instead of capturing again", async () => {
    render({ "a--a": WHITE, "b--b": RED });
    const files = versionedStorybook("1", ["a--a", "b--b"]);
    const first = await build(t, token, files, { branch: "main" });
    expect(fake.calls).toHaveLength(2);

    const { id } = await upload(t, token, files, { branch: "feature" });
    await runWorkflow(t, id);
    expect(fake.calls, "copies the screenshots without a browser").toHaveLength(2);
    const reused = await detail(t, cookie, id);
    expect(reused.build.status).toBe("passed");
    for (const s of reused.snapshots) {
      const res = await call(t, `/img/${id}/${s.id}/current`, { cookie });
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(s.storyId === "a--a" ? WHITE : RED);
    }
    const row = await t.env.DB.prepare("SELECT reused_from FROM builds WHERE id = ?").bind(id).first();
    expect(row!.reused_from).toBe(first);

    await build(t, token, files, { branch: "feature", viewports: [375] });
    expect(fake.calls, "a different viewport is captured again").toHaveLength(4);
  });

  it("splits a large build between browsers", async () => {
    const ids = Array.from({ length: 100 }, (_, i) => `story--n${i}`);
    render(Object.fromEntries(ids.map((id) => [id, WHITE])));
    t.env.CAPTURE_BROWSERS = "2";
    const { id } = await upload(t, token, versionedStorybook("1", ids), {
      branch: "main",
    });
    const steps = await runWorkflow(t, id);

    expect(steps).toContain("capture 1/2 #0");
    expect(steps).toContain("capture 2/2 #0");
    expect(new Set(fake.calls).size).toBe(100);
    expect(fake.calls).toHaveLength(100);
    expect((await detail(t, cookie, id)).counts.total).toBe(100);
  });

  it("retries a story that timed out once", async () => {
    render({ "a--a": WHITE });
    fake.failOnce.add("a--a");
    const id = await build(t, token, versionedStorybook("1", ["a--a"]), {
      branch: "main",
    });
    expect(fake.calls).toEqual(["a--a@1280", "a--a@1280"]);
    expect((await detail(t, cookie, id)).build.status).toBe("accepted");
  });
});

describe("failures", () => {
  it("settles and closes sibling page lanes before closing a failed browser", async () => {
    t.env.CAPTURE_PAGES = "2";
    let release: (() => void) | undefined;
    let released = false;
    fake.renders.set("a--a", new Error("Target closed"));
    fake.renders.set(
      "b--b",
      () =>
        new Promise((resolve) => {
          release = () => {
            released = true;
            resolve(WHITE);
          };
        }),
    );
    const { id } = await upload(t, token, versionedStorybook("1", ["a--a", "b--b"]), {
      branch: "main",
    });
    await planSnapshots(t.env, id);

    const capture = captureBatch(t.env, id, { index: 0, count: 1 }, null);
    await vi.waitFor(() => expect(fake.calls).toHaveLength(2));
    await Promise.resolve();
    const browserClosedBeforeSibling = fake.closedBrowsers > 0 && !released;
    release?.();

    await expect(capture).rejects.toThrow("a--a@1280: Target closed");
    expect(browserClosedBeforeSibling).toBe(false);
    expect(fake.closedPages).toBe(2);
    expect(fake.closedBrowsers).toBe(1);
  });

  it("identifies the story when browser infrastructure fails", async () => {
    fake.renders.set("a--a", new Error("Target closed"));
    fake.closeReason = "ChromiumCrashed";
    const { id } = await upload(t, token, versionedStorybook("1", ["a--a"]), {
      branch: "main",
    });
    await planSnapshots(t.env, id);

    await expect(captureBatch(t.env, id, { index: 0, count: 1 }, null)).rejects.toThrow(
      "a--a@1280: Target closed (Browser Run: ChromiumCrashed)",
    );
  });

  it("fails the build when a story does not render", async () => {
    render({ "a--a": WHITE });
    fake.renders.set("b--b", { error: "ReferenceError: boom is not defined" });
    const id = await build(t, token, versionedStorybook("1", ["a--a", "b--b"]), { branch: "main" });

    const d = await detail(t, cookie, id);
    expect(d.build).toMatchObject({
      status: "failed",
      error: "1 story failed to render",
    });
    expect(byStory(d)["b--b@1280"]).toMatchObject({
      status: "error",
      error: "ReferenceError: boom is not defined",
    });

    const ci = (await (await call(t, `/api/ci/builds/${id}`, { token })).json()) as Json;
    expect(ci).toMatchObject({
      status: "failed",
      counts: { error: 1, total: 2 },
    });
  });

  it("gives up on a story that keeps timing out after one retry", async () => {
    fake.renders.set("a--a", {
      error: "Timed out waiting for the story to render",
      retryable: true,
    });
    const id = await build(t, token, versionedStorybook("1", ["a--a"]), {
      branch: "main",
    });
    expect(fake.calls).toHaveLength(2);
    expect((await detail(t, cookie, id)).build.status).toBe("failed");
  });

  it("fails a Storybook without stories", async () => {
    const id = await build(t, token, storybook({ "a--docs": { type: "docs" } }), { branch: "main" });
    expect((await detail(t, cookie, id)).build).toMatchObject({
      status: "failed",
      error: "The Storybook contains no stories to capture",
    });
  });

  it("fails a Storybook whose index.json has a story title longer than the limit, before storing it", async () => {
    const id = await build(t, token, storybook({ "a--a": { title: "t".repeat(1001) } }), {
      branch: "main",
    });
    expect((await detail(t, cookie, id)).build).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/a--a.*1000 characters/),
    });
    const rows = await t.env.DB.prepare("SELECT COUNT(*) AS n FROM snapshots").first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });
});

describe("spending limits", () => {
  it("refuses a build with more snapshots than MAX_SNAPSHOTS_PER_BUILD before capturing anything", async () => {
    t.env.MAX_SNAPSHOTS_PER_BUILD = "3";
    render({ "a--a": WHITE, "b--b": WHITE });
    const id = await build(t, token, versionedStorybook("1", ["a--a", "b--b"]), {
      branch: "main",
      viewports: [375, 1280],
    });

    const d = await detail(t, cookie, id);
    expect(d.build.status).toBe("failed");
    expect(d.build.error).toMatch(/needs 4 snapshots .* above the limit of 3/);
    expect(fake.calls).toEqual([]);
    expect(fake.browsers).toBe(0);
  });

  const snapshotRows = async () =>
    (await t.env.DB.prepare("SELECT COUNT(*) AS n FROM snapshots").first<{ n: number }>())?.n;

  it("refuses a build once today's builds hold MAX_SNAPSHOTS_PER_DAY snapshots, removed stories included", async () => {
    t.env.MAX_SNAPSHOTS_PER_DAY = "5";
    render({ "a--a": WHITE, "b--b": WHITE, "c--c": WHITE });
    await build(t, token, versionedStorybook("1", ["a--a", "b--b", "c--c"]), { branch: "main" });
    const shrunk = await build(t, token, versionedStorybook("2", ["a--a"]), { branch: "feature" });
    expect((await detail(t, cookie, shrunk)).counts.removed).toBe(2);
    expect(await snapshotRows()).toBe(6);
    fake.calls.length = 0;

    const refused = await build(t, token, versionedStorybook("3", ["a--a"]), { branch: "other" });

    const d = await detail(t, cookie, refused);
    expect(d.build.status).toBe("failed");
    expect(d.build.error).toMatch(/limit of 5 snapshots .*6 so far.* needs 1.*MAX_SNAPSHOTS_PER_DAY/);
    expect(await snapshotRows()).toBe(6);
    expect(fake.calls).toEqual([]);
  });

  it("counts only the snapshots of builds created today (UTC)", async () => {
    t.env.MAX_SNAPSHOTS_PER_DAY = "2";
    render({ "a--a": WHITE, "b--b": WHITE });
    await build(t, token, versionedStorybook("1", ["a--a", "b--b"]), { branch: "main" });
    await t.env.DB.prepare("UPDATE builds SET created_at = created_at - ?")
      .bind(24 * 60 * 60 * 1000)
      .run();

    const next = await build(t, token, versionedStorybook("2", ["a--a", "b--b"]), { branch: "main" });

    expect((await detail(t, cookie, next)).build.status).toBe("passed");
  });

  it("does not count a build's own snapshots against it when its plan step runs again", async () => {
    t.env.MAX_SNAPSHOTS_PER_DAY = "2";
    render({ "a--a": WHITE, "b--b": WHITE });
    const id = await build(t, token, versionedStorybook("1", ["a--a", "b--b"]), { branch: "main" });

    await expect(planSnapshots(t.env, id)).resolves.toBe(0);
  });

  it("stops capturing once the daily browser budget is used up", async () => {
    t.env.BROWSER_MINUTES_PER_DAY = "1";
    await t.env.DB.prepare("INSERT INTO usage (day, browser_ms) VALUES (?, ?)").bind(utcDay(), 60_000).run();
    render({ "a--a": WHITE });
    const id = await build(t, token, versionedStorybook("1", ["a--a"]), {
      branch: "main",
    });

    const d = await detail(t, cookie, id);
    expect(d.build.status).toBe("failed");
    expect(d.build.error).toMatch(/browser budget of 1 minutes is used up/);
    expect(fake.browsers).toBe(0);
  });

  describe("within one capture step", () => {
    const STORIES = Array.from({ length: 10 }, (_, i) => `s--${i}`);
    const browserMs = async () =>
      (
        await t.env.DB.prepare("SELECT browser_ms FROM usage WHERE day = ?").bind(utcDay()).first<{
          browser_ms: number;
        }>()
      )?.browser_ms ?? 0;
    const eachStoryTakes = (ms: number, during?: (n: number) => Promise<void>) => {
      for (const [n, id] of STORIES.entries()) {
        fake.renders.set(id, async () => {
          vi.setSystemTime(Date.now() + ms);
          await during?.(n);
          return WHITE;
        });
      }
    };
    const planned = async () => {
      const { id } = await upload(t, token, versionedStorybook("1", STORIES), { branch: "main" });
      await planSnapshots(t.env, id);
      return id;
    };

    beforeEach(() => {
      t.env.CAPTURE_PAGES = "1";
      vi.useFakeTimers({ toFake: ["Date"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("takes no new story after the step's deadline, and leaves the rest for the next step", async () => {
      eachStoryTakes(2 * 60_000);
      const id = await planned();

      const { remaining } = await captureBatch(t.env, id, { index: 0, count: 1 }, null);

      const taken = Math.ceil(CAPTURE_STEP_DEADLINE_MS / (2 * 60_000));
      expect(fake.calls).toHaveLength(taken);
      expect(remaining).toBe(STORIES.length - taken);
      expect(await browserMs()).toBe(taken * 2 * 60_000);
    });

    it("records browser time story by story, and stops when the day's budget is used up", async () => {
      t.env.BROWSER_MINUTES_PER_DAY = "3";
      const recordedBefore: number[] = [];
      eachStoryTakes(60_000, async () => {
        recordedBefore.push(await browserMs());
      });
      const id = await planned();

      const { remaining } = await captureBatch(t.env, id, { index: 0, count: 1 }, null);

      expect(recordedBefore).toEqual([0, 60_000, 120_000]);
      expect(remaining).toBe(STORIES.length - 3);
      await expect(captureBatch(t.env, id, { index: 0, count: 1 }, null)).rejects.toThrow(
        /browser budget of 3 minutes is used up/,
      );
    });
  });

  it("gives up on a story whose page stops answering, and replaces the page", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      fake.renders.set("a--a", () => new Promise(() => {}));
      const { id } = await upload(t, token, versionedStorybook("1", ["a--a"]), { branch: "main" });
      await planSnapshots(t.env, id);

      let settled = false;
      const run = captureBatch(t.env, id, { index: 0, count: 1 }, null).finally(() => {
        settled = true;
      });
      while (!settled) await vi.advanceTimersByTimeAsync(STORY_TIMEOUT_MS);
      await run;

      expect(fake.calls).toEqual(["a--a@1280", "a--a@1280"]);
      expect(fake.closedPages).toBe(2);
      const row = await t.env.DB.prepare("SELECT status, error FROM snapshots WHERE build_id = ?")
        .bind(id)
        .first();
      expect(row).toEqual({ status: "error", error: "Timed out capturing the story" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops an older build of the same branch when a newer one arrives", async () => {
    render({ "a--a": WHITE });
    const old = await upload(t, token, versionedStorybook("1", ["a--a"]), {
      branch: "feature",
    });
    const unrelated = await upload(t, token, versionedStorybook("2", ["a--a"]), { branch: "other" });
    const latest = await upload(t, token, versionedStorybook("3", ["a--a"]), {
      branch: "feature",
    });

    expect(t.terminatedWorkflows).toEqual([old.id]);
    const status = async (id: string) => (await detail(t, cookie, id)).build;
    expect(await status(old.id)).toMatchObject({
      status: "failed",
      error: "Superseded by build #3",
    });
    expect((await status(unrelated.id)).status).toBe("capturing");
    expect((await status(latest.id)).status).toBe("capturing");

    await runWorkflow(t, old.id);
    expect(fake.calls, "a superseded build captures nothing more").toEqual([]);
    expect(await status(old.id), "a superseded build keeps its reason").toMatchObject({
      status: "failed",
      error: "Superseded by build #3",
    });
  });

  it("lets a push and a pull request with the same branch name run side by side", async () => {
    render({ "a--a": WHITE });
    const push = await upload(t, token, versionedStorybook("1", ["a--a"]), { branch: "main" });
    const pr = await upload(t, token, versionedStorybook("2", ["a--a"]), { branch: "main", pr: 5 });
    await upload(t, token, versionedStorybook("3", ["a--a"]), { branch: "main", pr: 5 });

    const status = async (id: string) => (await detail(t, cookie, id)).build;
    expect((await status(push.id)).status).toBe("capturing");
    expect(await status(pr.id)).toMatchObject({ status: "failed", error: "Superseded by build #3" });
    expect(t.terminatedWorkflows).toEqual([pr.id]);
  });

  it("adds no removed stories and copies no images into a build stopped while it compared", async () => {
    render({ "a--a": WHITE, "b--b": WHITE });
    await build(t, token, versionedStorybook("1", ["a--a", "b--b"]), { branch: "main" });
    const { id } = await upload(t, token, versionedStorybook("2", ["a--a"]), { branch: "main" });
    await planSnapshots(t.env, id);
    await captureBatch(t.env, id, { index: 0, count: 1 }, null);
    await chooseBaseline(t.env, id);
    await compareBatch(t.env, id);
    await t.env.DB.prepare(
      "UPDATE builds SET status = 'failed', error = 'Superseded by build #9' WHERE id = ?",
    )
      .bind(id)
      .run();

    await expect(markRemoved(t.env, id)).rejects.toThrow(/Superseded/);
    await expect(copyRemovedBatch(t.env, id)).rejects.toThrow(/Superseded/);
    const removed = await t.env.DB.prepare(
      "SELECT COUNT(*) AS n FROM snapshots WHERE build_id = ? AND status = 'removed'",
    )
      .bind(id)
      .first<{ n: number }>();
    expect(removed?.n).toBe(0);
  });
});

describe("settleBuild", () => {
  type Row = [SnapshotStatus, "accepted" | "rejected" | null];
  const settle = async (rows: Row[]) => {
    const { id } = await upload(t, token, versionedStorybook("1", ["a--a"]), {
      branch: "feature",
    });
    await t.env.DB.batch([
      t.env.DB.prepare("UPDATE builds SET status = 'pending' WHERE id = ?").bind(id),
      ...rows.map(([status, verdict], i) =>
        t.env.DB.prepare(
          `INSERT INTO snapshots (build_id, story_id, title, name, viewport, status, review)
           VALUES (?, ?, 's', 's', 1200, ?, ?)`,
        ).bind(id, `s--${i}`, status, verdict),
      ),
    ]);
    return settleBuild(t.env, id, ["pending"]);
  };

  it.each<[string, Row[]]>([
    ["passed", [["unchanged", null]]],
    [
      "passed",
      [
        ["unchanged", null],
        ["removed", null],
      ],
    ],
    [
      "pending",
      [
        ["changed", null],
        ["changed", null],
      ],
    ],
    [
      "pending",
      [
        ["changed", "accepted"],
        ["new", null],
      ],
    ],
    [
      "accepted",
      [
        ["changed", "accepted"],
        ["new", "accepted"],
      ],
    ],
    [
      "rejected",
      [
        ["changed", "accepted"],
        ["changed", "rejected"],
      ],
    ],
    [
      "rejected",
      [
        ["changed", "rejected"],
        ["changed", null],
      ],
    ],
    ["failed", [["error", null]]],
    [
      "failed",
      [
        ["error", null],
        ["changed", "accepted"],
      ],
    ],
  ])("is %s for %j", async (status, rows) => {
    expect(await settle(rows)).toMatchObject({ status });
  });

  it("says how many stories failed to render", async () => {
    expect(await settle([["error", null]])).toMatchObject({
      error: "1 story failed to render",
    });
    expect(
      await settle([
        ["error", null],
        ["error", null],
      ]),
    ).toMatchObject({
      error: "2 stories failed to render",
    });
  });

  it("leaves a build that is no longer in the expected status alone", async () => {
    const { id } = await upload(t, token, versionedStorybook("1", ["a--a"]), {
      branch: "feature",
    });
    await t.env.DB.prepare("UPDATE builds SET status = 'failed', error = 'Superseded' WHERE id = ?")
      .bind(id)
      .run();
    expect(await settleBuild(t.env, id, ["pending"])).toBeNull();
    expect(await t.env.DB.prepare("SELECT status, error FROM builds WHERE id = ?").bind(id).first()).toEqual({
      status: "failed",
      error: "Superseded",
    });
  });
});

describe("an index.json that is not a Storybook's", () => {
  it.each([
    ["is not JSON", "not json"],
    ["lists an entry that is not an object", JSON.stringify({ v: 5, entries: { a: null } })],
    ["has no object of entries", JSON.stringify({ v: 5, entries: "a" })],
    ["is not an object", "5"],
  ])("fails the build with a reason a person can act on when it %s", async (_name, index) => {
    const id = await build(
      t,
      token,
      { "index.json": index, "iframe.html": "<html></html>" },
      { branch: "main" },
    );
    expect((await detail(t, cookie, id)).build).toMatchObject({
      status: "failed",
      error: "index.json is not a Storybook index: build the Storybook again (Storybook 7 or later)",
    });
  });

  it("says which field of which story is wrong", async () => {
    const id = await build(t, token, storybook({ "a--a": { title: "" } }), { branch: "main" });
    expect((await detail(t, cookie, id)).build.error).toBe(
      "The title of the story a--a in index.json must be 1 to 1000 characters",
    );
  });
});
