import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sha256Hex } from "../src/worker/util";
import { fake, installFakeCapture } from "./fake-capture";
import {
  build,
  call,
  createMcpToken,
  createProject,
  createTestEnv,
  detail,
  type Json,
  login,
  solid,
  storybook,
  type TestEnv,
} from "./helpers";

installFakeCapture();

const WHITE = await solid(40, 20, [255, 255, 255]);
const RED = await solid(40, 20, [255, 0, 0]);

let t: TestEnv;
let cookie: string;
let uploadToken: string;
let readToken: string;
let reviewToken: string;
let mainBuild: string;
let featureBuild: string;

beforeAll(async () => {
  t = await createTestEnv();
});
afterAll(() => t.dispose());
beforeEach(async () => {
  await t.reset();
  fake.reset();
  cookie = await login(t);
  uploadToken = await createProject(t, cookie);
  readToken = await createMcpToken(t, cookie);
  reviewToken = await createMcpToken(t, cookie, { canReview: true });
  await t.env.DB.prepare("UPDATE api_tokens SET can_review = 1 WHERE token_hash = ?")
    .bind(await sha256Hex(reviewToken))
    .run();
  for (const [id, png] of Object.entries({ "a--a": WHITE, "b--b": WHITE, "c--c": WHITE }))
    fake.renders.set(id, png);
  mainBuild = await build(t, uploadToken, storybook({ "a--a": {}, "b--b": {} }, { v: "1" }), {
    branch: "main",
    commit: "aaaa1111",
  });
  fake.renders.set("a--a", RED);
  featureBuild = await build(
    t,
    uploadToken,
    storybook({ "a--a": {}, "b--b": {}, "c--c": {} }, { v: "2", "index.html": "<!doctype html>" }),
    {
      branch: "feature",
      commit: "bbbb2222",
      pr: 12,
    },
  );
});

let nextId = 1;
const rpc = (method: string, params?: unknown, auth: string = readToken) =>
  call(t, "/mcp", { method: "POST", token: auth, body: { jsonrpc: "2.0", id: nextId++, method, params } });

async function tool(name: string, args: unknown = {}, auth: string = readToken): Promise<Json> {
  const res = await rpc("tools/call", { name, arguments: args }, auth);
  expect(res.status).toBe(200);
  const body = (await res.json()) as Json;
  expect(body.error).toBeUndefined();
  return body.result;
}

async function toolJson(name: string, args: unknown = {}, auth: string = readToken): Promise<Json> {
  const result = await tool(name, args, auth);
  expect(result.isError).toBe(false);
  return JSON.parse(result.content[0].text);
}

describe("protocol", () => {
  it("requires an MCP token, not an upload token or a session", async () => {
    const anonymous = await call(t, "/mcp", {
      method: "POST",
      body: { jsonrpc: "2.0", id: 1, method: "ping" },
    });
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("www-authenticate")).toBe("Bearer");
    expect((await rpc("ping", undefined, "vrt_mcp_wrong")).status).toBe(401);
    expect((await rpc("ping", undefined, uploadToken)).status).toBe(401);
    const withCookie = await call(t, "/mcp", {
      method: "POST",
      cookie,
      body: { jsonrpc: "2.0", id: 1, method: "ping" },
    });
    expect(withCookie.status).toBe(401);
  });

  it("initializes with the protocol version the client asked for", async () => {
    const res = await rpc("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    const body = (await res.json()) as Json;
    expect(body).toMatchObject({
      jsonrpc: "2.0",
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "collima" },
      },
    });
    expect(body.result.instructions).toEqual(expect.any(String));
  });

  it("offers its own latest version to a client that speaks an unknown one", async () => {
    const body = (await (await rpc("initialize", { protocolVersion: "1999-01-01" })).json()) as Json;
    expect(body.result.protocolVersion).toBe("2025-06-18");
  });

  it("accepts notifications without answering", async () => {
    const res = await call(t, "/mcp", {
      method: "POST",
      token: readToken,
      body: { jsonrpc: "2.0", method: "notifications/initialized" },
    });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("");
  });

  it("answers a batch with one response per request", async () => {
    const res = await call(t, "/mcp", {
      method: "POST",
      token: readToken,
      body: [
        { jsonrpc: "2.0", id: "a", method: "ping" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: "b", method: "tools/list" },
      ],
    });
    const body = (await res.json()) as Json;
    expect(body.map((r: Json) => r.id)).toEqual(["a", "b"]);
  });

  it("reports protocol errors as JSON-RPC errors", async () => {
    const unknown = (await (await rpc("resources/list")).json()) as Json;
    expect(unknown.error).toMatchObject({ code: -32601 });

    const noTool = (await (await rpc("tools/call", { name: "drop_database" })).json()) as Json;
    expect(noTool.error).toMatchObject({ code: -32602 });

    const invalid = await call(t, "/mcp", {
      method: "POST",
      token: readToken,
      body: { id: 1, method: "ping" },
    });
    expect(((await invalid.json()) as Json).error).toMatchObject({ code: -32600 });

    const garbage = await call(t, "/mcp", { method: "POST", token: readToken, raw: "{not json" });
    expect(garbage.status).toBe(400);
    expect(((await garbage.json()) as Json).error).toMatchObject({ code: -32700 });
  });

  it("refuses oversized batches", async () => {
    const body = Array.from({ length: 21 }, (_, id) => ({ jsonrpc: "2.0", id, method: "ping" }));
    const res = await call(t, "/mcp", { method: "POST", token: readToken, body });
    expect(res.status).toBe(400);
  });

  it("only speaks POST", async () => {
    const res = await call(t, "/mcp", { token: readToken });
    expect(res.status).toBe(405);
  });

  it("describes every tool with an input schema", async () => {
    const { result } = (await (await rpc("tools/list")).json()) as Json;
    expect(result.tools.map((x: Json) => x.name)).toEqual([
      "list_projects",
      "list_builds",
      "get_build",
      "get_snapshot",
    ]);
    for (const x of result.tools) {
      expect(x.description.length).toBeGreaterThan(20);
      expect(x.inputSchema.type).toBe("object");
    }
  });
});

describe("reading results", () => {
  it("lists the builds of the only project and filters them", async () => {
    const all = await toolJson("list_builds");
    expect(all.map((b: Json) => [b.number, b.branch, b.status, b.snapshots, b.changes])).toEqual([
      [2, "feature", "pending", 3, 2],
      [1, "main", "accepted", 2, 2],
    ]);
    expect(all[0]).toMatchObject({
      id: featureBuild,
      pullRequest: 12,
      url: `https://vrt.test/builds/${featureBuild}`,
    });

    expect((await toolJson("list_builds", { branch: "main" })).map((b: Json) => b.id)).toEqual([mainBuild]);
    expect((await toolJson("list_builds", { pullRequest: 12 })).map((b: Json) => b.id)).toEqual([
      featureBuild,
    ]);
    expect((await toolJson("list_builds", { commit: "bbbb" })).map((b: Json) => b.id)).toEqual([
      featureBuild,
    ]);
    expect(await toolJson("list_builds", { branch: "nope" })).toEqual([]);
    expect(await toolJson("list_builds", { limit: 1 })).toHaveLength(1);
  });

  it("says which build of a branch is the one a person reviews", async () => {
    expect((await toolJson("get_build", { buildId: featureBuild })).newerBuild).toBeNull();
    await t.env.DB.prepare(
      `INSERT INTO builds (id, project_id, number, branch, commit_sha, pr_number, base_branch, status,
         viewports, created_at)
       SELECT 'newer', project_id, 3, branch, commit_sha, pr_number, base_branch, 'pending', viewports,
         created_at
       FROM builds WHERE id = ?`,
    )
      .bind(featureBuild)
      .run();

    expect((await toolJson("list_builds")).map((b: Json) => [b.number, b.outdated])).toEqual([
      [3, false],
      [2, true],
      [1, false],
    ]);
    expect((await toolJson("get_build", { buildId: featureBuild })).newerBuild).toEqual({
      id: "newer",
      number: 3,
    });
  });

  it("summarizes a build and lists only what is worth looking at", async () => {
    const b = await toolJson("get_build", { buildId: featureBuild });
    expect(b).toMatchObject({
      status: "pending",
      branch: "feature",
      baseline: { id: mainBuild, number: 1, branch: "main" },
      counts: { total: 3, changed: 1, new: 1, unchanged: 1, unreviewed: 2 },
      viewports: [1280],
      truncated: false,
    });
    expect(b.snapshots.map((s: Json) => [s.storyId, s.status, s.diffPixels])).toEqual([
      ["a--a", "changed", 800],
      ["c--c", "new", null],
    ]);
    expect(b.storybookUrl).toMatch(/^https:\/\/vrt\.test\/_sb\/.+\/index\.html$/);
    const storybookRes = await call(t, new URL(b.storybookUrl).pathname);
    expect(storybookRes.status).toBe(200);
  });

  it("returns the images of a snapshot so the model can look at the change", async () => {
    const { snapshots } = await toolJson("get_build", { buildId: featureBuild });
    const result = await tool("get_snapshot", { snapshotId: snapshots[0].id });

    const meta = JSON.parse(result.content[0].text);
    expect(meta).toMatchObject({ storyId: "a--a", status: "changed", buildId: featureBuild });
    expect(meta.storyUrl).toContain("iframe.html?id=a--a&viewMode=story");

    expect(result.content.slice(1).map((c: Json) => (c.type === "text" ? c.text : c.mimeType))).toEqual([
      "current:",
      "image/png",
      "baseline:",
      "image/png",
      "diff:",
      "image/png",
    ]);
    const decode = (b64: string) => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    expect(decode(result.content[2].data)).toEqual(RED);
    expect(decode(result.content[4].data)).toEqual(WHITE);
    const diffHash = (await detail(t, cookie, featureBuild)).snapshots.find(
      (s: Json) => s.storyId === "a--a",
    ).diff;
    expect(await sha256Hex(decode(result.content[6].data))).toBe(diffHash);
  });

  it("returns only the images that were asked for and that exist", async () => {
    const { snapshots } = await toolJson("get_build", { buildId: featureBuild });
    const onlyDiff = await tool("get_snapshot", { snapshotId: snapshots[0].id, images: ["diff"] });
    expect(onlyDiff.content.filter((c: Json) => c.type === "image")).toHaveLength(1);
    expect(onlyDiff.content[1].text).toBe("diff:");

    const added = await tool("get_snapshot", { snapshotId: snapshots[1].id });
    expect(
      added.content.filter((c: Json) => c.type === "image"),
      "a new story has only its current image",
    ).toHaveLength(1);
  });

  it("explains mistakes to the model instead of failing the request", async () => {
    const missing = await tool("get_build", { buildId: "nope" });
    expect(missing).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Build nope not found" }],
    });
    expect((await tool("get_build")).isError).toBe(true);
    expect((await tool("get_snapshot", { snapshotId: 999_999 })).isError).toBe(true);
    expect((await tool("get_snapshot", { snapshotId: "1" })).isError).toBe(true);
  });
});

describe("what a token may do", () => {
  let otherBuild: string;

  beforeEach(async () => {
    const otherUpload = await createProject(t, cookie, "other");
    otherBuild = await build(t, otherUpload, storybook({ "a--a": {} }, { v: "9" }), { branch: "main" });
  });

  it("reads every project, like the person who created it", async () => {
    expect((await toolJson("list_projects")).map((p: Json) => p.id).sort()).toEqual(["demo", "other"]);
    expect((await tool("list_builds")).isError, "the project is required when there is more than one").toBe(
      true,
    );
    expect(await toolJson("list_builds", { project: "other" })).toHaveLength(1);
    expect((await toolJson("get_build", { buildId: otherBuild })).project).toBe("other");
    const snapshot = (await detail(t, cookie, otherBuild)).snapshots[0].id;
    expect((await tool("get_snapshot", { snapshotId: snapshot })).isError).toBe(false);
  });

  it("does not offer reviewing to a read-only token", async () => {
    const { result } = (await (await rpc("tools/list")).json()) as Json;
    expect(result.tools.map((x: Json) => x.name)).not.toContain("review_snapshots");

    const res = await rpc("tools/call", {
      name: "review_snapshots",
      arguments: { buildId: featureBuild, review: "accepted" },
    });
    expect(((await res.json()) as Json).error).toMatchObject({ code: -32602 });
    expect((await detail(t, cookie, featureBuild)).build.status).toBe("pending");
  });

  it("does not offer reviewing to legacy review-enabled tokens", async () => {
    const { result } = (await (await rpc("tools/list", undefined, reviewToken)).json()) as Json;
    expect(result.tools.map((x: Json) => x.name)).not.toContain("review_snapshots");

    const res = await rpc(
      "tools/call",
      { name: "review_snapshots", arguments: { buildId: featureBuild, review: "accepted" } },
      reviewToken,
    );
    expect(((await res.json()) as Json).error).toMatchObject({ code: -32602 });
    expect((await detail(t, cookie, featureBuild)).build.status).toBe("pending");
  });

  it("stops working when it is revoked", async () => {
    const { tokens } = (await (await call(t, "/api/tokens", { cookie })).json()) as Json;
    for (const { id } of tokens) await call(t, `/api/tokens/${id}`, { method: "DELETE", cookie });
    expect((await rpc("ping")).status).toBe(401);
    expect((await rpc("ping", undefined, reviewToken)).status).toBe(401);
  });

  it("notes when it was last used, at most once an hour", async () => {
    const lastUsed = async () =>
      ((await (await call(t, "/api/tokens", { cookie })).json()) as Json).tokens.map(
        (x: Json) => x.lastUsedAt,
      );
    await rpc("ping");
    const [first] = (await lastUsed()).filter(Boolean);
    expect(first).toEqual(expect.any(Number));
    expect((await lastUsed()).filter(Boolean)).toHaveLength(1);

    await t.env.DB.prepare("UPDATE api_tokens SET last_used_at = 1000 WHERE last_used_at IS NOT NULL").run();
    await rpc("ping");
    expect((await lastUsed()).filter(Boolean)).toEqual([expect.any(Number)]);
    expect((await lastUsed()).filter(Boolean)[0]).toBeGreaterThan(1000);
  });
});

describe("list_builds for a project that does not exist", () => {
  it("says so, instead of answering with no builds as if the branch had none", async () => {
    const result = await tool("list_builds", { project: "no-such-project" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(
      "Project no-such-project not found. Call list_projects to see the project ids.",
    );
  });
});
