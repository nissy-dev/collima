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
  upload,
} from "./helpers";

installFakeCapture();

const WHITE = solid(40, 20, [255, 255, 255]);
const RED = solid(40, 20, [255, 0, 0]);

let t: TestEnv;
let cookie: string;
let uploadToken: string;
/** An MCP token that can only read, and one that can also review. */
let token: string;
let reviewToken: string;
let mainBuild: string;
/** A build on `feature` (pull request 12) with one changed, one new and one unchanged story. */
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
  token = await createMcpToken(t, cookie);
  reviewToken = await createMcpToken(t, cookie, { canReview: true });
  for (const [id, png] of Object.entries({ "a--a": WHITE, "b--b": WHITE, "c--c": WHITE }))
    fake.renders.set(id, png);
  mainBuild = await build(t, uploadToken, storybook({ "a--a": {}, "b--b": {} }, { v: "1" }), {
    branch: "main",
    commit: "aaaa1111",
  });
  fake.renders.set("a--a", RED);
  featureBuild = await build(t, uploadToken, storybook({ "a--a": {}, "b--b": {}, "c--c": {} }, { v: "2" }), {
    branch: "feature",
    commit: "bbbb2222",
    pr: 12,
  });
});

let nextId = 1;
const rpc = (method: string, params?: unknown, auth: string = token) =>
  call(t, "/mcp", { method: "POST", token: auth, body: { jsonrpc: "2.0", id: nextId++, method, params } });

/** Call a tool and return its result (`content`, `isError`). */
async function tool(name: string, args: unknown = {}, auth: string = token): Promise<Json> {
  const res = await rpc("tools/call", { name, arguments: args }, auth);
  expect(res.status).toBe(200);
  const body = (await res.json()) as Json;
  expect(body.error).toBeUndefined();
  return body.result;
}

/** Call a tool that answers with JSON and return it parsed. */
async function data(name: string, args: unknown = {}, auth: string = token): Promise<Json> {
  const result = await tool(name, args, auth);
  expect(result.isError).toBe(false);
  return JSON.parse(result.content[0].text);
}

describe("protocol", () => {
  it("requires a token", async () => {
    const anonymous = await call(t, "/mcp", {
      method: "POST",
      body: { jsonrpc: "2.0", id: 1, method: "ping" },
    });
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("www-authenticate")).toBe("Bearer");
    expect((await rpc("ping", undefined, "vrt_mcp_wrong")).status).toBe(401);
    // The token CI uploads with is not an MCP credential: it can neither read nor review.
    expect((await rpc("ping", undefined, uploadToken)).status).toBe(401);
    // Neither is a browser session.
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
        serverInfo: { name: "vrt-service" },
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
      token,
      body: { jsonrpc: "2.0", method: "notifications/initialized" },
    });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("");
  });

  it("answers a batch with one response per request", async () => {
    const res = await call(t, "/mcp", {
      method: "POST",
      token,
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

    const invalid = await call(t, "/mcp", { method: "POST", token, body: { id: 1, method: "ping" } });
    expect(((await invalid.json()) as Json).error).toMatchObject({ code: -32600 });

    const garbage = await call(t, "/mcp", { method: "POST", token, raw: "{not json" });
    expect(garbage.status).toBe(400);
    expect(((await garbage.json()) as Json).error).toMatchObject({ code: -32700 });
  });

  it("refuses oversized batches", async () => {
    const body = Array.from({ length: 21 }, (_, id) => ({ jsonrpc: "2.0", id, method: "ping" }));
    const res = await call(t, "/mcp", { method: "POST", token, body });
    expect(res.status).toBe(400);
  });

  it("only speaks POST", async () => {
    const res = await call(t, "/mcp", { token });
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
    const all = await data("list_builds");
    expect(all.map((b: Json) => [b.number, b.branch, b.status, b.snapshots, b.changes])).toEqual([
      [2, "feature", "pending", 3, 2],
      [1, "main", "accepted", 2, 2],
    ]);
    expect(all[0]).toMatchObject({
      id: featureBuild,
      pullRequest: 12,
      url: `https://vrt.test/builds/${featureBuild}`,
    });

    expect((await data("list_builds", { branch: "main" })).map((b: Json) => b.id)).toEqual([mainBuild]);
    expect((await data("list_builds", { pullRequest: 12 })).map((b: Json) => b.id)).toEqual([featureBuild]);
    expect((await data("list_builds", { commit: "bbbb" })).map((b: Json) => b.id)).toEqual([featureBuild]);
    expect(await data("list_builds", { branch: "nope" })).toEqual([]);
    expect(await data("list_builds", { limit: 1 })).toHaveLength(1);
  });

  it("summarizes a build and lists only what is worth looking at", async () => {
    const b = await data("get_build", { buildId: featureBuild });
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
    // The Storybook link works as is, without signing in.
    expect(b.storybookUrl).toMatch(/^https:\/\/vrt\.test\/_sb\/.+\/index\.html$/);
    // (The fixture has no index.html, so fetch the story frame next to it.)
    const storybookRes = await call(t, new URL(b.storybookUrl).pathname.replace("index.html", "iframe.html"));
    expect(storybookRes.status).toBe(200);
  });

  it("returns the images of a snapshot so the model can look at the change", async () => {
    const { snapshots } = await data("get_build", { buildId: featureBuild });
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
    const { snapshots } = await data("get_build", { buildId: featureBuild });
    const onlyDiff = await tool("get_snapshot", { snapshotId: snapshots[0].id, images: ["diff"] });
    expect(onlyDiff.content.filter((c: Json) => c.type === "image")).toHaveLength(1);
    expect(onlyDiff.content[1].text).toBe("diff:");

    // A new story has neither a baseline nor a diff.
    const added = await tool("get_snapshot", { snapshotId: snapshots[1].id });
    expect(added.content.filter((c: Json) => c.type === "image")).toHaveLength(1);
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
    expect((await data("list_projects")).map((p: Json) => p.id).sort()).toEqual(["demo", "other"]);
    // With more than one project, the caller has to say which one it means.
    expect((await tool("list_builds")).isError).toBe(true);
    expect(await data("list_builds", { project: "other" })).toHaveLength(1);
    expect((await data("get_build", { buildId: otherBuild })).project).toBe("other");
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

  it("offers reviewing to a token created with that right", async () => {
    const { result } = (await (await rpc("tools/list", undefined, reviewToken)).json()) as Json;
    expect(result.tools.map((x: Json) => x.name)).toContain("review_snapshots");
  });

  it("accepts, rejects and undoes in the name of the token's owner", async () => {
    const { snapshots } = await data("get_build", { buildId: featureBuild });
    const [changed, added] = snapshots.map((s: Json) => s.id);
    const review = (args: Json) => data("review_snapshots", { buildId: featureBuild, ...args }, reviewToken);

    expect((await review({ review: "rejected", snapshotIds: [changed] })).status).toBe("rejected");
    expect((await review({ review: "undo", snapshotIds: [changed] })).status).toBe("pending");
    expect(await review({ review: "accepted" })).toMatchObject({
      status: "accepted",
      counts: { accepted: 2 },
    });

    const reviewed = (await detail(t, cookie, featureBuild)).snapshots.find((s: Json) => s.id === added);
    expect(reviewed).toMatchObject({ review: "accepted", reviewedBy: "reviewer (via MCP)" });
  });

  it("refuses reviews that make no sense", async () => {
    const review = (args: Json) => tool("review_snapshots", args, reviewToken);
    expect((await review({ buildId: featureBuild, review: "maybe" })).isError).toBe(true);
    expect((await review({ buildId: featureBuild, review: "undo" })).isError).toBe(true);
    const running = await upload(t, uploadToken, storybook({ "a--a": {} }, { v: "3" }), { branch: "x" });
    expect(await review({ buildId: running.id, review: "accepted" })).toMatchObject({
      isError: true,
      content: [{ text: "A capturing build cannot be reviewed" }],
    });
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
    // Both tokens were created in this test; only `token` has been used, by the calls above.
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
