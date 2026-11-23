import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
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

  it("follows symbolic links to files", async () => {
    const sb = await writeStorybook("linked", storybook({ "a--a": {} }));
    const target = join(dir, "linked-index.json");
    await writeFile(target, await readFile(join(sb, "index.json")));
    await rm(join(sb, "index.json"));
    await symlink(target, join(sb, "index.json"));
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
    expect(result.stdout).toContain("Found 2 files");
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
