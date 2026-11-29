import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BUILD_PAGE_SIZE, MAX_BUILD_QUERY_LENGTH } from "../src/worker/build-list";
import { call, createProject, createTestEnv, type Json, login, type TestEnv } from "./helpers";

let t: TestEnv;
let cookie: string;

beforeAll(async () => {
  t = await createTestEnv();
});
afterAll(() => t.dispose());
beforeEach(async () => {
  await t.reset();
  cookie = await login(t);
  await createProject(t, cookie, "app");
  await createProject(t, cookie, "other");
});

interface Seed {
  number: number;
  branch?: string;
  sha?: string;
  message?: string | null;
  pr?: number | null;
  status?: string;
  project?: string;
}

async function seed(builds: Seed[]) {
  await t.env.DB.batch(
    builds.map((b) =>
      t.env.DB.prepare(
        `INSERT INTO builds (id, project_id, number, branch, commit_sha, commit_message, pr_number,
           base_branch, status, viewports, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'main', ?, '[1280]', ?)`,
      ).bind(
        `${b.project ?? "app"}-${b.number}`,
        b.project ?? "app",
        b.number,
        b.branch ?? "main",
        b.sha ?? `${b.number}`.padStart(40, "0"),
        b.message ?? null,
        b.pr ?? null,
        b.status ?? "passed",
        b.number,
      ),
    ),
  );
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => to - i);

async function list(query: string, path = "/api/projects/app"): Promise<Json> {
  const res = await call(t, `${path}${query}`, { cookie });
  expect(res.status).toBe(200);
  return res.json();
}

const numbers = (page: Json) => page.builds.map((b: Json) => b.number);

describe("build list", () => {
  it("returns the newest page and the cursor of the next one", async () => {
    await seed(range(1, BUILD_PAGE_SIZE + 5).map((number) => ({ number })));

    const first = await list("");
    expect(numbers(first)).toEqual(range(6, BUILD_PAGE_SIZE + 5));
    expect(first.next).toBe(6);

    const second = await list(`?before=${first.next}`);
    expect(numbers(second)).toEqual(range(1, 5));
    expect(second.next).toBeNull();
  });

  it("does not repeat or skip builds when a build is created between pages", async () => {
    await seed(range(1, BUILD_PAGE_SIZE + 1).map((number) => ({ number })));
    const first = await list("");
    await seed([{ number: BUILD_PAGE_SIZE + 2 }]);
    const second = await list(`?before=${first.next}`);
    expect([...numbers(first), ...numbers(second)]).toEqual(range(1, BUILD_PAGE_SIZE + 1));
  });

  it("searches the branch, the commit message and the start of the commit SHA, ignoring case", async () => {
    await seed([
      { number: 1, branch: "feature/Login" },
      { number: 2, message: "Fix the LOGIN button" },
      { number: 3, sha: `abcdef${"0".repeat(34)}` },
      { number: 4, sha: `00abcdef${"0".repeat(32)}`, message: "Unrelated" },
      { number: 5, project: "other", branch: "login" },
    ]);
    expect(numbers(await list("?q=login"))).toEqual([2, 1]);
    expect(numbers(await list("?q=ABCDEF"))).toEqual([3]);
  });

  it("matches a build number or a pull request number, with or without #", async () => {
    await seed([{ number: 12 }, { number: 13, pr: 12 }, { number: 14, pr: 7 }]);
    expect(numbers(await list("?q=%2312"))).toEqual([13, 12]);
    expect(numbers(await list("?q=12"))).toEqual([13, 12]);
  });

  it("treats LIKE wildcards in the search as text", async () => {
    await seed([
      { number: 1, branch: "a_b" },
      { number: 2, branch: "axb" },
      { number: 3, message: "100% done" },
    ]);
    expect(numbers(await list("?q=a_b"))).toEqual([1]);
    expect(numbers(await list("?q=%25"))).toEqual([3]);
  });

  it("marks a build waiting for a review as outdated once its branch has a newer build, and no longer lists it as needing one", async () => {
    await seed([
      { number: 1, status: "pending", branch: "feature" },
      { number: 2, status: "pending", branch: "feature" },
      { number: 3, status: "pending", branch: "waiting" },
      { number: 4, status: "uploading", branch: "waiting" },
      { number: 5, status: "accepted", branch: "done" },
      { number: 6, status: "passed", branch: "done" },
      { number: 7, status: "pending", branch: "patch", pr: 1 },
      { number: 8, status: "pending", branch: "patch", pr: 2 },
      { number: 9, status: "pending", branch: "main", pr: 3 },
      { number: 10, status: "passed", branch: "main" },
      { number: 11, project: "other", status: "pending", branch: "feature" },
    ]);

    const outdated = (page: Json) => page.builds.filter((b: Json) => b.outdated).map((b: Json) => b.number);
    expect(outdated(await list(""))).toEqual([1]);
    expect(numbers(await list("?status=pending"))).toEqual([9, 8, 7, 3, 2]);
  });

  it("filters by status, combined with the search and the cursor", async () => {
    await seed([
      { number: 1, status: "pending", branch: "x-a" },
      { number: 2, status: "failed", branch: "x-b" },
      { number: 3, status: "pending", branch: "y" },
      { number: 4, status: "pending", branch: "x-c" },
    ]);
    expect(numbers(await list("?status=pending"))).toEqual([4, 3, 1]);
    expect(numbers(await list("?status=pending&q=x"))).toEqual([4, 1]);
    expect(numbers(await list("?status=pending&q=x&before=4"))).toEqual([1]);
  });

  it.each([
    ["an unknown status", "?status=bogus"],
    ["a cursor that is not a positive integer", "?before=1.5"],
    ["a negative cursor", "?before=-1"],
    ["a search that is too long", `?q=${"a".repeat(MAX_BUILD_QUERY_LENGTH + 1)}`],
  ])("rejects %s", async (_, query) => {
    const res = await call(t, `/api/projects/app${query}`, { cookie });
    expect(res.status).toBe(400);
  });

  it("requires a session", async () => {
    expect((await call(t, "/api/projects/app?q=main")).status).toBe(401);
  });

  it("searches only the demo project on the public demo route", async () => {
    await seed([
      { number: 1, branch: "login" },
      { number: 2, project: "other", branch: "login" },
    ]);
    t.env.DEMO_PROJECT_ID = "other";
    const page = await (await call(t, "/api/demo/projects/other?q=login")).json<Json>();
    expect(page.builds.map((b: Json) => b.id)).toEqual(["other-2"]);
    expect(page.next).toBeNull();
    expect((await call(t, "/api/demo/projects/other?status=bogus")).status).toBe(400);
  });
});
