import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuildRow, Env, ProjectRow } from "../src/worker/env";
import { type Counts, describeBuild, reportToGitHub } from "../src/worker/github";

const counts = (over: Partial<Counts> = {}): Counts => ({
  total: 12,
  unchanged: 12,
  changed: 0,
  new: 0,
  removed: 0,
  error: 0,
  accepted: 0,
  rejected: 0,
  unreviewed: 0,
  ...over,
});

const buildRow = (over: Partial<BuildRow> = {}) =>
  ({
    id: "b1",
    project_id: "demo",
    number: 4,
    commit_sha: "0123456789abcdef",
    pr_number: null,
    status: "passed",
    error: null,
    ...over,
  }) as BuildRow;

const project = { id: "demo", name: "Demo", repo: "acme/app" } as ProjectRow;
const env = { GITHUB_TOKEN: "ghp_test" } as Env;
const URL_ = "https://vrt.test/builds/b1";

describe("describeBuild", () => {
  it.each([
    [buildRow({ status: "passed" }), counts(), "success", "No visual changes in 12 snapshots"],
    [buildRow({ status: "passed" }), counts({ total: 1 }), "success", "No visual changes in 1 snapshot"],
    [
      buildRow({ status: "pending" }),
      counts({ changed: 2, new: 1, unreviewed: 3 }),
      "pending",
      "3 changes to review",
    ],
    [
      buildRow({ status: "pending" }),
      counts({ changed: 2, accepted: 1, unreviewed: 1 }),
      "pending",
      "1 change to review",
    ],
    [
      buildRow({ status: "accepted" }),
      counts({ changed: 2, new: 1, accepted: 3 }),
      "success",
      "3 changes accepted",
    ],
    [buildRow({ status: "rejected" }), counts({ changed: 2, rejected: 1 }), "failure", "1 change rejected"],
    [
      buildRow({ status: "failed", error: "2 stories failed to render" }),
      counts(),
      "error",
      "2 stories failed to render",
    ],
    [buildRow({ status: "failed" }), counts(), "error", "Build failed"],
    [buildRow({ status: "capturing" }), counts(), "pending", "Capturing snapshots…"],
  ])("%#", (build, c, state, text) => {
    expect(describeBuild(build, c)).toEqual({ state, text });
  });

  it("keeps the description within GitHub's 140 character limit", () => {
    const { text } = describeBuild(buildRow({ status: "failed", error: "x".repeat(500) }), counts());
    expect(text).toHaveLength(140);
  });
});

describe("reportToGitHub", () => {
  type Call = {
    method: string;
    path: string;
    body: Record<string, unknown> | undefined;
    auth: string | null;
  };
  let calls: Call[];
  let existingComments: { id: number; body: string }[];

  beforeEach(() => {
    calls = [];
    existingComments = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        const path = url.replace("https://api.github.com", "");
        calls.push({
          method: init.method!,
          path,
          body: init.body ? JSON.parse(init.body as string) : undefined,
          auth: new Headers(init.headers).get("authorization"),
        });
        if (init.method === "GET") return Response.json(existingComments);
        return Response.json({}, { status: 201 });
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("does nothing without a token or repository", async () => {
    await reportToGitHub({} as Env, project, buildRow(), counts(), URL_);
    await reportToGitHub(env, { ...project, repo: null }, buildRow(), counts(), URL_);
    expect(calls).toEqual([]);
  });

  it("reports every result, before and after a review", async () => {
    await reportToGitHub(env, project, buildRow({ status: "pending" }), counts(), URL_);
    await reportToGitHub(env, project, buildRow({ status: "accepted" }), counts(), URL_);
    await reportToGitHub(env, project, buildRow({ status: "pending" }), counts(), URL_);
    expect(calls.map((call) => call.body?.state)).toEqual(["pending", "success", "pending"]);
  });

  it("sets a commit status that links to the build", async () => {
    await reportToGitHub(env, project, buildRow(), counts(), URL_);
    expect(calls).toEqual([
      {
        method: "POST",
        path: "/repos/acme/app/statuses/0123456789abcdef",
        auth: "Bearer ghp_test",
        body: {
          state: "success",
          description: "No visual changes in 12 snapshots",
          target_url: URL_,
          context: "VRT / demo",
        },
      },
    ]);
  });

  it("comments on the pull request once the build has a result", async () => {
    const build = buildRow({ status: "pending", pr_number: 7 });
    await reportToGitHub(
      env,
      project,
      build,
      counts({ changed: 2, new: 1, unreviewed: 3, unchanged: 9 }),
      URL_,
    );

    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /repos/acme/app/statuses/0123456789abcdef",
      "GET /repos/acme/app/issues/7/comments?per_page=100",
      "POST /repos/acme/app/issues/7/comments",
    ]);
    const body = calls[2]!.body!.body as string;
    expect(body).toContain("<!-- collima:demo -->");
    expect(body).toContain("**3 changes to review**");
    expect(body).toContain(`[Review build #4](${URL_})`);
    expect(body).toContain("`0123456`");
    expect(body).toContain("| Changed | 2 |");
    expect(body).toContain("| New | 1 |");
    expect(body).not.toContain("| Removed |");
  });

  it("updates its own comment instead of adding another", async () => {
    existingComments = [
      { id: 1, body: "LGTM" },
      { id: 2, body: "<!-- collima:other -->\nanother project" },
      { id: 3, body: "<!-- collima:demo -->\nold result" },
    ];
    await reportToGitHub(
      env,
      project,
      buildRow({ status: "accepted", pr_number: 7 }),
      counts({ changed: 1, accepted: 1 }),
      URL_,
    );
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /repos/acme/app/statuses/0123456789abcdef",
      "GET /repos/acme/app/issues/7/comments?per_page=100",
      "PATCH /repos/acme/app/issues/comments/3",
    ]);
  });

  it("only sets the status while the build is running or has no pull request", async () => {
    await reportToGitHub(env, project, buildRow({ status: "capturing", pr_number: 7 }), counts(), URL_);
    await reportToGitHub(env, project, buildRow({ status: "passed", pr_number: null }), counts(), URL_);
    expect(calls.map((c) => c.method)).toEqual(["POST", "POST"]);
    expect(calls[0]!.body).toMatchObject({ state: "pending" });
  });

  it("never throws, whatever GitHub does", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
    await expect(
      reportToGitHub(env, project, buildRow({ pr_number: 7 }), counts(), URL_),
    ).resolves.toBeUndefined();

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Bad credentials", { status: 401 })),
    );
    await expect(
      reportToGitHub(env, project, buildRow({ pr_number: 7 }), counts(), URL_),
    ).resolves.toBeUndefined();
  });
});

describe("a failed build's reason in the pull request comment", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is shown as code, since it can quote a story id that the pull request's author chose", async () => {
    const bodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        if (init.method === "GET") return Response.json([]);
        bodies.push((JSON.parse(init.body as string) as { body?: string }).body ?? "");
        return Response.json({}, { status: 201 });
      }),
    );
    const error =
      "The story [approve](https://evil.example) @acme/admins <img src=x> `x`\n# big in index.json needs a title";
    await reportToGitHub(env, project, buildRow({ status: "failed", pr_number: 7, error }), counts(), URL_);

    const comment = bodies.find((body) => body.includes("<!-- collima:demo -->")) ?? "";
    expect(comment).toContain("**Build failed**");
    expect(comment).toContain(
      "`The story [approve](https://evil.example) @acme/admins <img src=x>  x  # big in index.json needs a title`",
    );
    const outsideCode = comment.replace(/`[^`]*`/g, "");
    expect(outsideCode).not.toContain("evil.example");
    expect(outsideCode).not.toContain("@acme");
    expect(outsideCode).not.toContain("<img");
  });
});
