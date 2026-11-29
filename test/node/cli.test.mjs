import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fake, installFakeCapture } from "../fake-capture";
import { call, createProject, createTestEnv, login, runWorkflow, solid, storybook } from "./helpers";

installFakeCapture();

let t;
let server;
let url;
let token;
let cookie;
let dir;
let oidcAudiences;
let lostCreateResponses = 0;

const OIDC_REQUEST_TOKEN = "request-token";

beforeAll(async () => {
  t = await createTestEnv();
  server = createServer(async (req, res) => {
    if (req.url.startsWith("/oidc?")) {
      if (req.headers.authorization !== `Bearer ${OIDC_REQUEST_TOKEN}`) {
        res.writeHead(401);
        res.end();
        return;
      }
      oidcAudiences.push(new URL(req.url, url).searchParams.get("audience"));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ value: "not-a-jwt" }));
      return;
    }
    if (req.url.startsWith("/moved/")) {
      res.writeHead(307, { location: `http://elsewhere.invalid${req.url}` });
      res.end();
      return;
    }
    if (req.url.startsWith("/sign-in/")) {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<!doctype html><title>Sign in</title>");
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const response = await call(t, req.url, {
      method: req.method,
      headers: Object.fromEntries(Object.entries(req.headers).filter(([, v]) => typeof v === "string")),
      raw: body.length > 0 ? body : undefined,
    });
    if (req.method === "POST" && req.url === "/api/ci/builds" && lostCreateResponses > 0) {
      lostCreateResponses--;
      res.writeHead(502);
      res.end("Bad gateway");
      return;
    }
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${server.address().port}`;
  dir = await mkdtemp(join(tmpdir(), "vrt-cli-"));
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
  await t.dispose();
});

beforeEach(async () => {
  await t.reset();
  fake.reset();
  oidcAudiences = [];
  lostCreateResponses = 0;
  cookie = await login(t);
  token = await createProject(t, cookie);
});

async function writeStorybook(name, files) {
  const root = join(dir, name);
  await rm(root, { recursive: true, force: true });
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

function vrt(args, env = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["cli/vrt.mjs", ...args],
      // execFile replaces the environment, so the runner's VRT_* and GITHUB_* stay out.
      { env: { PATH: process.env.PATH, ...env } },
      (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }),
    );
  });
}

const MAIN = ["--branch", "main", "--commit", "abc1234"];

function vrtInBackground(args) {
  const child = spawn(process.execPath, ["cli/vrt.mjs", ...args], { env: { PATH: process.env.PATH } });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  return {
    printed: () => stdout,
    exited: new Promise((resolve) => child.on("close", (code) => resolve({ code, stdout, stderr }))),
  };
}

async function writeEvent(name, event) {
  const path = join(dir, `${name}.json`);
  await writeFile(path, JSON.stringify(event));
  return path;
}

const builds = async () => (await (await call(t, "/api/projects/demo", { cookie })).json()).builds;

describe("vrt upload", () => {
  it("uploads a Storybook and starts a build", async () => {
    const sb = await writeStorybook(
      "one",
      storybook({ "a--a": {} }, { "assets/nested/app.js": "console.log(1)" }),
    );
    const result = await vrt([
      "upload",
      sb,
      "--url",
      url,
      "--token",
      token,
      "--branch",
      "feature",
      "--commit",
      "abc1234",
      "--pr",
      "12",
      "--base-branch",
      "develop",
      "--viewports",
      "375, 1280",
      "--no-wait",
    ]);

    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain("Found 3 files");
    expect(result.stdout).toContain("Build #1: uploading 3 new files");
    expect(await builds()).toEqual([
      expect.objectContaining({
        number: 1,
        branch: "feature",
        commit: "abc1234",
        pr: 12,
        baseBranch: "develop",
        viewports: [375, 1280],
        status: "capturing",
      }),
    ]);
    expect(t.startedWorkflows).toHaveLength(1);
  });

  it("creates one build when the response to creating it is lost and the request is sent again", async () => {
    const sb = await writeStorybook("lost", storybook({ "a--a": {} }));
    lostCreateResponses = 1;
    const result = await vrt([
      "upload",
      sb,
      "--url",
      url,
      "--token",
      token,
      "--branch",
      "main",
      "--commit",
      "abc1234",
      "--no-wait",
    ]);

    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect((await builds()).map((b) => [b.number, b.status])).toEqual([[1, "capturing"]]);
  });

  it("explains a sign-in page instead of crashing on it", async () => {
    const sb = await writeStorybook("html", storybook({ "a--a": {} }));
    const result = await vrt([
      "upload",
      sb,
      "--url",
      `${url}/sign-in`,
      "--token",
      token,
      "--branch",
      "main",
      "--commit",
      "abc1234",
    ]);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain("CF_ACCESS_CLIENT_ID");
    expect(result.stderr).not.toContain("TypeError");
    expect(result.stderr).not.toContain("Cannot read properties");
  });

  it("stops at a redirect instead of sending the Access token to another host", async () => {
    const sb = await writeStorybook("moved", storybook({ "a--a": {} }));
    const result = await vrt(["upload", sb, "--url", `${url}/moved`, "--token", token, ...MAIN], {
      CF_ACCESS_CLIENT_ID: "id.access",
      CF_ACCESS_CLIENT_SECRET: "secret",
    });

    expect(result.code).toBe(2);
    expect(result.stderr).toContain("redirected to http://elsewhere.invalid/moved/api/ci/builds");
  });

  it("follows symbolic links to files inside the directory", async () => {
    const sb = await writeStorybook("linked", storybook({ "a--a": {} }));
    const target = join(sb, "index.real.json");
    await rename(join(sb, "index.json"), target);
    await symlink(target, join(sb, "index.json"));
    const result = await vrt(["upload", sb, "--url", url, "--token", token, ...MAIN, "--no-wait"]);

    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain("Found 3 files");
  });

  it("follows symbolic links to directories inside the directory, and skips links to nothing", async () => {
    const sb = await writeStorybook("linked-dir", {
      ...storybook({ "a--a": {} }),
      "real-assets/app.js": "1",
      "real-assets/nested/style.css": "body{}",
    });
    await symlink(join(sb, "real-assets"), join(sb, "assets"));
    await symlink(sb, join(sb, "real-assets", "loop"));
    await symlink(join(sb, "nowhere"), join(sb, "favicon.ico"));
    const result = await vrt(["upload", sb, "--url", url, "--token", token, ...MAIN, "--no-wait"]);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Found 6 files");
    expect(result.stderr).toContain("favicon.ico, a link to nothing");
  });

  it("never uploads what a link outside the directory points to, and says which link it skipped", async () => {
    const sb = await writeStorybook("out-link", storybook({ "a--a": {} }));
    const outside = await writeStorybook("out-link-secrets", { "credentials.txt": "SECRET=1" });
    await symlink(join(outside, "credentials.txt"), join(sb, "notes.txt"));
    await symlink(outside, join(sb, "assets"));
    const result = await vrt(["upload", sb, "--url", url, "--token", token, ...MAIN, "--no-wait"]);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Found 2 files");
    expect(result.stderr).toContain(`skipping ${join(sb, "notes.txt")}, a link to outside ${sb}`);
    expect(result.stderr).toContain(`skipping ${join(sb, "assets")}, a link to outside ${sb}`);
  });

  it("never follows a link up the tree into the repository", async () => {
    const sb = await writeStorybook("nested/up-link", storybook({ "a--a": {} }));
    await writeFile(join(dir, "nested", ".env"), "SECRET=1");
    await symlink("..", join(sb, "up"));
    await symlink("/", join(sb, "root"));
    const result = await vrt(["upload", sb, "--url", url, "--token", token, ...MAIN, "--no-wait"]);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Found 2 files");
  });

  it("uploads a directory that two links point to under both names", async () => {
    const sb = await writeStorybook("two-links", {
      ...storybook({ "a--a": {} }),
      "shared/logo.svg": "<svg/>",
    });
    await symlink(join(sb, "shared"), join(sb, "assets"));
    await symlink(join(sb, "shared"), join(sb, "static"));
    const result = await vrt(["upload", sb, "--url", url, "--token", token, ...MAIN, "--no-wait"]);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Found 5 files");
  });

  it("uploads with the token alone, without asking GitHub for an OIDC token even when it may", async () => {
    const sb = await writeStorybook("oidc", storybook({ "a--a": {} }));
    const result = await vrt(
      ["upload", sb, "--url", url, "--token", token, "--branch", "main", "--commit", "abc1234", "--no-wait"],
      {
        ACTIONS_ID_TOKEN_REQUEST_URL: `${url}/oidc?api-version=2.0`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: OIDC_REQUEST_TOKEN,
      },
    );

    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(oidcAudiences).toEqual([]);
  });

  it("uploads only the files that changed since the last build", async () => {
    const files = storybook({ "a--a": {} }, { "assets/app.js": "console.log(1)" });
    const args = ["--url", url, "--token", token, "--branch", "main", "--commit", "abc1234", "--no-wait"];
    await vrt(["upload", await writeStorybook("two", files), ...args]);

    const changed = await writeStorybook("two", { ...files, "assets/app.js": "console.log(2)" });
    const result = await vrt(["upload", changed, ...args]);
    expect(result.stdout).toContain("Build #2: uploading 1 new files");
  });

  it("reads the deployment, the token and the pull request head commit from the environment", async () => {
    const sb = await writeStorybook("three", storybook({ "a--a": {} }));
    const event = join(dir, "event.json");
    await writeFile(
      event,
      JSON.stringify({
        pull_request: {
          number: 34,
          title: "Add button",
          head: { sha: "1111111111111111111111111111111111111111" },
        },
      }),
    );
    const result = await vrt(["upload", sb, "--no-wait"], {
      VRT_URL: `${url}/`,
      VRT_TOKEN: token,
      GITHUB_EVENT_PATH: event,
      GITHUB_SHA: "2222222222222222222222222222222222222222",
      GITHUB_HEAD_REF: "feature",
      GITHUB_REF_NAME: "34/merge",
      GITHUB_BASE_REF: "main",
    });

    expect(result.code).toBe(0);
    expect(await builds()).toEqual([
      expect.objectContaining({
        branch: "feature",
        commit: "1111111111111111111111111111111111111111",
        pr: 34,
        baseBranch: "main",
        message: "Add button",
      }),
    ]);
  });

  it("refuses a pull_request_target run that built the base instead of the pull request", async () => {
    const sb = await writeStorybook("target", storybook({ "a--a": {} }));
    const event = await writeEvent("target", {
      pull_request: { number: 12, title: "Change", head: { sha: "b".repeat(40) } },
    });
    const result = await new Promise((resolve) => {
      execFile(
        process.execPath,
        [join(process.cwd(), "cli/vrt.mjs"), "upload", sb, "--no-wait"],
        {
          cwd: process.cwd(),
          env: {
            PATH: process.env.PATH,
            VRT_URL: url,
            VRT_TOKEN: token,
            GITHUB_EVENT_NAME: "pull_request_target",
            GITHUB_EVENT_PATH: event,
            GITHUB_HEAD_REF: "feature",
            GITHUB_BASE_REF: "main",
          },
        },
        (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }),
      );
    });

    expect(result.code).toBe(2);
    expect(result.stderr).toContain("is not the pull request's head");
    expect(await builds()).toEqual([]);
  });

  it("asks for the branch when it cannot read the event of a GitHub Actions run", async () => {
    const sb = await writeStorybook("no-event", storybook({ "a--a": {} }));
    const result = await vrt(["upload", sb, "--no-wait"], {
      VRT_URL: url,
      VRT_TOKEN: token,
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_EVENT_PATH: join(dir, "missing-event.json"),
      GITHUB_HEAD_REF: "main",
      GITHUB_SHA: "6".repeat(40),
    });

    expect(result.code).toBe(2);
    expect(result.stderr).toContain("Pass --branch and --commit, and --pr for a pull request");
    expect(await builds()).toEqual([]);
  });

  it("asks for the branch of a detached checkout, as GitLab CI and Jenkins make, outside GitHub Actions", async () => {
    const sb = await writeStorybook("detached", storybook({ "a--a": {} }));
    const repo = sb;
    const git = (...args) =>
      new Promise((resolve, reject) =>
        execFile(
          "git",
          args,
          {
            cwd: repo,
            env: { PATH: process.env.PATH, HOME: repo, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t" },
          },
          (error) => (error ? reject(error) : resolve()),
        ),
      );
    await git("init", "-q", "-b", "main");
    await git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "a",
    );
    await git("checkout", "-q", "--detach");

    const result = await new Promise((resolve) =>
      execFile(
        process.execPath,
        [join(process.cwd(), "cli/vrt.mjs"), "upload", sb, "--no-wait"],
        { cwd: repo, env: { PATH: process.env.PATH, VRT_URL: url, VRT_TOKEN: token } },
        (error, _stdout, stderr) => resolve({ code: error ? error.code : 0, stderr }),
      ),
    );

    expect(result.code).toBe(2);
    expect(result.stderr).toContain("Pass --branch and --commit");
    expect(await builds()).toEqual([]);
  });

  it("sends the message of the commit given with --commit, not of the checkout", async () => {
    const repo = await writeStorybook("other-commit", storybook({ "a--a": {} }));
    const git = (...args) =>
      new Promise((resolve, reject) =>
        execFile(
          "git",
          ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
          { cwd: repo, env: { PATH: process.env.PATH, HOME: repo, GIT_CONFIG_NOSYSTEM: "1" } },
          (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
        ),
      );
    await git("init", "-q", "-b", "main");
    await git("commit", "-q", "--allow-empty", "-m", "Older change");
    const older = await git("rev-parse", "HEAD");
    await git("commit", "-q", "--allow-empty", "-m", "Checked-out change");
    const upload = (commit) =>
      new Promise((resolve) =>
        execFile(
          process.execPath,
          [join(process.cwd(), "cli/vrt.mjs"), "upload", repo, "--commit", commit, "--no-wait"],
          { cwd: repo, env: { PATH: process.env.PATH, VRT_URL: url, VRT_TOKEN: token } },
          (error) => resolve(error ? error.code : 0),
        ),
      );

    expect(await upload(older)).toBe(0);
    expect(await upload("1".repeat(40))).toBe(0);
    expect(await upload(await git("rev-parse", "--short", "HEAD"))).toBe(0);

    expect((await builds()).map((build) => build.message).reverse()).toEqual([
      "Older change",
      null,
      "Checked-out change",
    ]);
  });

  it("takes the pull request of a merge queue run behind a workflow_run", async () => {
    const sb = await writeStorybook("queued-run", storybook({ "a--a": {} }));
    const queue = "gh-readonly-queue/main/pr-12-0123456789abcdef0123456789abcdef01234567";
    const event = await writeEvent("queued-run", {
      workflow_run: { event: "merge_group", head_branch: queue, head_sha: "5".repeat(40), pull_requests: [] },
    });
    const result = await vrt(["upload", sb, "--no-wait"], {
      VRT_URL: url,
      VRT_TOKEN: token,
      GITHUB_EVENT_NAME: "workflow_run",
      GITHUB_EVENT_PATH: event,
    });

    expect(result.code).toBe(0);
    expect(await builds()).toEqual([expect.objectContaining({ branch: queue, pr: 12, baseBranch: "main" })]);
  });

  it("takes the pull request and base branch of a merge queue run from its branch", async () => {
    const sb = await writeStorybook("merge-group", storybook({ "a--a": {} }));
    const queue = "gh-readonly-queue/main/pr-12-0123456789abcdef0123456789abcdef01234567";
    const event = await writeEvent("merge-group", {
      merge_group: { head_ref: `refs/heads/${queue}`, base_ref: "refs/heads/main" },
    });
    const result = await vrt(["upload", sb, "--no-wait"], {
      VRT_URL: url,
      VRT_TOKEN: token,
      GITHUB_EVENT_NAME: "merge_group",
      GITHUB_EVENT_PATH: event,
      GITHUB_SHA: "3".repeat(40),
      GITHUB_REF_NAME: queue,
    });

    expect(result.code).toBe(0);
    expect(await builds()).toEqual([expect.objectContaining({ branch: queue, pr: 12, baseBranch: "main" })]);
  });

  it("passes the branch, commit and pull request given to the action", async () => {
    fake.renders.set("a--a", await solid(20, 20, [255, 255, 255]));
    t.onWorkflowCreate = async (id) => void (await runWorkflow(t, id));
    const action = await readFile("action.yml", "utf8");
    const script = action.split("run: |\n")[1].replace(/^ {8}/gm, "");
    const sb = await writeStorybook("action", storybook({ "a--a": {} }));
    const result = await new Promise((resolve) => {
      execFile(
        "bash",
        ["-c", script],
        {
          env: {
            PATH: process.env.PATH,
            GITHUB_ACTION_PATH: process.cwd(),
            GITHUB_EVENT_NAME: "issue_comment",
            VRT_URL: url,
            VRT_TOKEN: token,
            VRT_DIR: sb,
            VRT_EXIT_ZERO: "true",
            VRT_BRANCH: "feature",
            VRT_COMMIT: "4".repeat(40),
            VRT_PR: "9",
            VRT_BASE_BRANCH: "main",
          },
        },
        (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }),
      );
    });

    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(await builds()).toEqual([
      expect.objectContaining({ branch: "feature", commit: "4".repeat(40), pr: 9, baseBranch: "main" }),
    ]);
  });

  it("takes the pull request of a workflow_run from the run that triggered it", async () => {
    const sb = await writeStorybook("workflow-run", storybook({ "a--a": {} }));
    const event = await writeEvent("workflow-run", {
      workflow_run: {
        event: "pull_request",
        head_branch: "feature",
        head_sha: "e".repeat(40),
        display_title: "Add button",
        pull_requests: [
          { number: 3, head: { sha: "d".repeat(40) }, base: { ref: "main" } },
          { number: 7, head: { sha: "e".repeat(40) }, base: { ref: "main" } },
        ],
      },
    });
    const result = await vrt(["upload", sb, "--no-wait"], {
      VRT_URL: url,
      VRT_TOKEN: token,
      GITHUB_EVENT_NAME: "workflow_run",
      GITHUB_EVENT_PATH: event,
      GITHUB_SHA: "f".repeat(40),
      GITHUB_REF_NAME: "main",
    });

    expect(result.code).toBe(0);
    expect(await builds()).toEqual([
      expect.objectContaining({ branch: "feature", commit: "e".repeat(40), pr: 7, baseBranch: "main" }),
    ]);
  });

  it.each([
    ["issue_comment", { issue: { number: 7, pull_request: {} } }],
    [
      "a workflow_run of a pull request from a fork",
      { workflow_run: { event: "pull_request", head_branch: "main" } },
    ],
    [
      "a workflow_run after an issue_comment",
      { workflow_run: { event: "issue_comment", head_branch: "main", head_sha: "d".repeat(40) } },
    ],
  ])("asks for the branch on %s instead of uploading it as the default branch", async (name, payload) => {
    const sb = await writeStorybook("other-event", storybook({ "a--a": {} }));
    const result = await vrt(["upload", sb, "--no-wait"], {
      VRT_URL: url,
      VRT_TOKEN: token,
      GITHUB_EVENT_NAME: payload.workflow_run ? "workflow_run" : name,
      GITHUB_EVENT_PATH: await writeEvent("other-event", payload),
      GITHUB_SHA: "f".repeat(40),
      GITHUB_REF_NAME: "main",
    });

    expect(result.code).toBe(2);
    expect(result.stderr).toContain("Pass --branch and --commit, and --pr for a pull request");
    expect(await builds()).toEqual([]);
  });

  it.each([
    ["1, like changes to review", [], 1],
    ["0 with --exit-zero-on-changes", ["--exit-zero-on-changes"], 0],
  ])(
    "exits %s when a newer build of the branch replaced the one it waits for",
    async (_name, flags, code) => {
      const sb = await writeStorybook("superseded", storybook({ "a--a": {} }));
      const args = ["upload", sb, "--url", url, "--token", token, "--branch", "feature"];
      const first = vrtInBackground([...args, ...flags, "--commit", "aaaaaaa"]);
      await expect.poll(first.printed, { timeout: 10_000 }).toContain("Review:");
      expect((await vrt([...args, "--commit", "bbbbbbb", "--no-wait"])).code).toBe(0);

      const result = await first.exited;
      expect(result.code).toBe(code);
      expect(result.stdout).toContain("Superseded by build #2, whose run reports the result.");
    },
  );

  it("waits for the result: 0 when nothing needs a review, 1 when changes do", async () => {
    t.onWorkflowCreate = async (id) => {
      await runWorkflow(t, id);
      const row = await t.env.DB.prepare("SELECT branch FROM builds WHERE id = ?").bind(id).first();
      if (row.branch === "main") {
        await call(t, `/api/builds/${id}/review`, {
          method: "POST",
          cookie,
          body: { review: "accepted" },
        });
      }
    };
    const args = ["--url", url, "--token", token, "--commit", "abc1234"];
    fake.renders.set("a--a", await solid(20, 20, [255, 255, 255]));
    const main = await vrt([
      "upload",
      await writeStorybook("four", storybook({ "a--a": {} }, { v: "1" })),
      ...args,
      "--branch",
      "main",
    ]);
    expect(main.code).toBe(0);
    expect(main.stdout).toContain("1 snapshots: 0 changed, 1 new, 0 removed, 0 errors");

    fake.renders.set("a--a", await solid(20, 20, [0, 0, 0]));
    const next = await writeStorybook("four", storybook({ "a--a": {} }, { v: "2" }));
    const feature = await vrt(["upload", next, ...args, "--branch", "feature"]);
    expect(feature.code).toBe(1);
    expect(feature.stdout).toContain("Status: pending");
    expect(feature.stdout).toContain("1 snapshots: 1 changed, 0 new, 0 removed, 0 errors");
    expect(feature.stdout).toMatch(/Changes need review: https:\/\/vrt\.test\/builds\/[0-9a-f]+/);
  });

  it("exits with 2 when the build fails", async () => {
    t.onWorkflowCreate = async (id) => void (await runWorkflow(t, id));
    fake.renders.set("a--a", { error: "boom" });
    const sb = await writeStorybook("five", storybook({ "a--a": {} }));
    const result = await vrt([
      "upload",
      sb,
      "--url",
      url,
      "--token",
      token,
      "--branch",
      "main",
      "--commit",
      "abc1234",
    ]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("vrt: 1 story failed to render");
  });

  it.each([
    [
      "without a URL",
      (sb) => ["upload", sb, "--token", "t", "--branch", "b", "--commit", "abc1234"],
      /Missing deployment URL/,
    ],
    [
      "without a token",
      (sb) => ["upload", sb, "--url", "http://x", "--branch", "b", "--commit", "abc1234"],
      /Missing project token/,
    ],
    [
      "with a directory that does not exist",
      () => ["upload", "/does/not/exist", "--url", "http://x", "--token", "t"],
      /is not a directory/,
    ],
    ["with an unknown command", () => ["deploy"], /Unknown command "deploy"/],
  ])("exits with 2 %s", async (_name, args, message) => {
    const sb = await writeStorybook("six", storybook({ "a--a": {} }));
    const result = await vrt(args(sb));
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(message);
    expect(await builds()).toEqual([]);
  });

  it("reports the server's reason when the token is wrong, without retrying", async () => {
    const sb = await writeStorybook("seven", storybook({ "a--a": {} }));
    const started = Date.now();
    const result = await vrt([
      "upload",
      sb,
      "--url",
      url,
      "--token",
      "vrt_wrong",
      "--branch",
      "b",
      "--commit",
      "abc1234",
    ]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("vrt: Invalid project token");
    expect(Date.now() - started).toBeLessThan(900);
  });

  it("explains what is wrong when the directory is not a Storybook build", async () => {
    const sb = await writeStorybook("eight", { "index.html": "<h1>hello</h1>" });
    const result = await vrt([
      "upload",
      sb,
      "--url",
      url,
      "--token",
      token,
      "--branch",
      "b",
      "--commit",
      "abc1234",
    ]);
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(/Not a Storybook build/);
  });

  it("prints its usage", async () => {
    const help = await vrt(["--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("Usage: vrt upload <storybook-dir>");
    expect((await vrt([])).code).toBe(2);
  });
});

describe("vrt upload-images", () => {
  let WHITE;
  let RED;
  let imagesToken;

  beforeAll(async () => {
    WHITE = await solid(4, 4, [255, 255, 255]);
    RED = await solid(4, 4, [255, 0, 0]);
  });

  beforeEach(async () => {
    imagesToken = await createProject(t, cookie, "screens", { capture: "images" });
  });

  const uploadImages = (screenshots, ...extra) =>
    vrt(["upload-images", screenshots, "--url", url, "--token", imagesToken, ...MAIN, "--no-wait", ...extra]);

  it("names each PNG by its path, skips other files and uploads only the images the project lacks", async () => {
    const screenshots = await writeStorybook("shots", {
      "button/primary.png": WHITE,
      "home.PNG": RED,
      "report.html": "<h1>not a screenshot</h1>",
    });
    const first = await uploadImages(screenshots);
    expect(first).toMatchObject({ code: 0, stderr: "" });
    expect(first.stdout).toContain("Found 2 files");
    expect(first.stdout).toContain("uploading 2 new files");
    const [build] = (await (await call(t, "/api/projects/screens", { cookie })).json()).builds;
    await runWorkflow(t, build.id);
    const snapshots = (await (await call(t, `/api/builds/${build.id}`, { cookie })).json()).snapshots;
    expect(snapshots.map((s) => s.storyId)).toEqual(["button/primary", "home"]);

    await writeFile(join(screenshots, "home.PNG"), WHITE);
    const second = await uploadImages(screenshots);
    expect(second.stdout).toContain("uploading 0 new files");
  });

  it("refuses viewports, a missing directory and an empty one", async () => {
    const screenshots = await writeStorybook("shots-empty", { "notes.txt": "nothing" });
    expect((await uploadImages(screenshots, "--viewports", "375")).stderr).toContain("--viewports applies");
    const missingDir = await vrt(["upload-images", "--url", url, "--token", imagesToken, ...MAIN]);
    expect(missingDir).toMatchObject({ code: 2 });
    expect(missingDir.stderr).toContain("Pass the directory of your screenshots");
    expect((await uploadImages(screenshots)).stderr).toContain("No files to upload");
  });

  it("names a screenshot that is an empty file before it creates a build", async () => {
    const screenshots = await writeStorybook("shots-blank", { "home.png": WHITE, "button/hover.png": "" });
    const result = await uploadImages(screenshots);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("button/hover.png is an empty file");
    expect(await call(t, "/api/projects/screens", { cookie }).then((res) => res.json())).toMatchObject({
      builds: [],
    });
  });

  it("is what the action runs when images-dir is set", async () => {
    const screenshots = await writeStorybook("action-shots", { "home.png": WHITE });
    t.onWorkflowCreate = async (id) => void (await runWorkflow(t, id));
    const action = await readFile("action.yml", "utf8");
    const script = action.split("run: |\n")[1].replace(/^ {8}/gm, "");
    const result = await new Promise((resolve) => {
      execFile(
        "bash",
        ["-c", script],
        {
          env: {
            PATH: process.env.PATH,
            GITHUB_ACTION_PATH: process.cwd(),
            VRT_URL: url,
            VRT_TOKEN: imagesToken,
            VRT_DIR: "storybook-static",
            VRT_IMAGES_DIR: screenshots,
            VRT_VIEWPORTS: "375",
            VRT_EXIT_ZERO: "true",
            VRT_BRANCH: "feature",
            VRT_COMMIT: "4".repeat(40),
          },
        },
        (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }),
      );
    });
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Found 1 files");
    const [build] = (await (await call(t, "/api/projects/screens", { cookie })).json()).builds;
    expect(build).toMatchObject({ branch: "feature", viewports: [] });
  });

  it("explains which command a project takes when the token is for the other kind", async () => {
    const screenshots = await writeStorybook("shots-sb", { "home.png": WHITE });
    const wrong = await vrt([
      "upload-images",
      screenshots,
      "--url",
      url,
      "--token",
      token,
      ...MAIN,
      "--no-wait",
    ]);
    expect(wrong.code).toBe(2);
    expect(wrong.stderr).toContain("vrt upload");
    const sb = await writeStorybook("sb-for-images", storybook({ "a--a": {} }));
    const other = await vrt(["upload", sb, "--url", url, "--token", imagesToken, ...MAIN, "--no-wait"]);
    expect(other.stderr).toContain("vrt upload-images");
  });
});

describe("what the CLI says when its input is wrong", () => {
  it("refuses a pull request number that is not a positive integer, instead of uploading as a push", async () => {
    const sb = await writeStorybook("bad-pr", storybook({ "a--a": {} }));
    for (const pr of ["abc", "0", "-3", "1.5", "7x"]) {
      const result = await vrt([
        "upload",
        sb,
        "--url",
        url,
        "--token",
        token,
        ...MAIN,
        `--pr=${pr}`,
        "--no-wait",
      ]);
      expect(result.code, pr).toBe(2);
      expect(result.stderr, pr).toContain("--pr must be a pull request number");
    }
    expect(await builds()).toEqual([]);
  });

  it("names the screenshot that the server refused", async () => {
    const imagesToken = await createProject(t, cookie, "screens-bad", { capture: "images" });
    const screenshots = await writeStorybook("shots-bad", {
      "ok.png": await solid(4, 4, [255, 255, 255]),
      "broken/half.png": "not a png",
    });
    const result = await vrt([
      "upload-images",
      screenshots,
      "--url",
      url,
      "--token",
      imagesToken,
      ...MAIN,
      "--no-wait",
    ]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("broken/half.png: The image cannot be compared: Not a PNG");
  });
});
