import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { encodePng, writePng } from "../src/worker/png";
import { sha256Hex } from "../src/worker/util";
import { fake, installFakeCapture } from "./fake-capture";
import {
  call,
  createMcpToken,
  createProject,
  createTestEnv,
  detail,
  type Json,
  login,
  runWorkflow,
  solid,
  storybook,
  type TestEnv,
  upload,
  uploadImages,
} from "./helpers";

installFakeCapture();

const WHITE = await solid(40, 20, [255, 255, 255]);
const RED = await solid(40, 20, [255, 0, 0]);
const BLUE = await solid(30, 10, [0, 0, 255]);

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
  token = await createProject(t, cookie, "screens", { capture: "images" });
});

async function imagesBuild(images: Record<string, Uint8Array>, branch: string) {
  const { id } = await uploadImages(t, token, images, { branch });
  const steps = await runWorkflow(t, id);
  return { id, steps };
}

const declare = (auth: string, body: Record<string, unknown>) =>
  call(t, "/api/ci/builds", {
    method: "POST",
    token: auth,
    body: { branch: "feature", commit: "0123456789abcdef", ...body },
  });

async function imageEntry(name: string, png: Uint8Array) {
  return { name, hash: await sha256Hex(png), size: png.byteLength };
}

describe("projects that take screenshots in CI", () => {
  it("keep the kind they were created with", async () => {
    const res = await call(t, "/api/projects", { cookie });
    const projects = ((await res.json()) as Json).projects;
    expect(projects.map((p: Json) => [p.id, p.capture])).toEqual([["screens", "images"]]);
    await expect(
      t.env.DB.prepare("UPDATE projects SET capture = 'storybook' WHERE id = 'screens'").run(),
    ).rejects.toThrow("capture kind cannot change");
    const unknown = await call(t, "/api/projects", {
      method: "POST",
      cookie,
      body: { id: "x", capture: "video" },
    });
    expect(unknown.status).toBe(400);
  });

  it("refuse the other kind of upload, and a Storybook project refuses images", async () => {
    const files = [{ path: "index.json", hash: "a".repeat(64), size: 1 }];
    const storybookUpload = await declare(token, { files });
    expect(storybookUpload.status).toBe(400);
    expect(await storybookUpload.text()).toContain("vrt upload-images");

    const storybookToken = await createProject(t, cookie, "sb");
    const imagesUpload = await declare(storybookToken, { images: [await imageEntry("a", WHITE)] });
    expect(imagesUpload.status).toBe(400);
    expect(await imagesUpload.text()).toContain("vrt upload");
  });

  it("store, compare and report the screenshots without opening a browser", async () => {
    const { id, steps } = await imagesBuild({ "button/primary": WHITE, home: BLUE }, "feature");
    expect(fake.browsers).toBe(0);
    expect(steps).not.toContain("close browsers");
    expect(steps.filter((s) => s.startsWith("capture"))).toEqual([]);
    expect(steps.slice(0, 3)).toEqual(["plan", "store #0", "choose baseline"]);

    const result = await detail(t, cookie, id);
    expect(result.build.status).toBe("pending");
    expect(result.build.viewports).toEqual([]);
    expect(result.storybookUrl).toBeNull();
    const snapshots = result.snapshots.map((s: Json) => [
      s.storyId,
      s.title,
      s.name,
      s.viewport,
      s.width,
      s.height,
    ]);
    expect(snapshots).toEqual([
      ["button/primary", "button", "primary", 0, 40, 20],
      ["home", "home", "home", 0, 30, 10],
    ]);
    expect(result.snapshots.map((s: Json) => s.status)).toEqual(["new", "new"]);

    const image = await call(t, `/img/${id}/${result.snapshots[0].id}/current`, { cookie });
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(WHITE);
    expect((await call(t, `/api/builds/${id}/storybook`, { cookie })).status).toBe(404);
    expect((await call(t, "/api/projects/screens/storybook", { cookie })).status).toBe(404);
  });

  it("compare with the baseline, and upload only the images the project does not have", async () => {
    await imagesBuild({ "button/primary": WHITE, home: BLUE }, "main");
    const { missing } = await uploadImages(
      t,
      token,
      { "button/primary": RED, home: BLUE },
      { branch: "feature" },
    );
    expect(missing).toEqual([await sha256Hex(RED)]);

    const { id } = await imagesBuild({ "button/primary": RED, home: BLUE, extra: WHITE }, "feature");
    const result = await detail(t, cookie, id);
    const statuses = Object.fromEntries(result.snapshots.map((s: Json) => [s.storyId, s.status]));
    expect(statuses).toEqual({ "button/primary": "changed", home: "unchanged", extra: "new" });
    expect(fake.browsers).toBe(0);
  });

  it("refuse a file that is not a PNG they can compare, or that is too large, before storing it", async () => {
    t.env.MAX_IMAGE_MB = "1";
    const notPng = new TextEncoder().encode("<svg></svg>");
    const palette = await writePng({ width: 1, height: 1, colorType: 0 }, Uint8Array.of(0, 0));
    palette[25] = 3;
    const large = new Uint8Array(1024 * 1024 + 1);
    const images = { svg: notPng, palette, large };
    const entries = await Promise.all(Object.entries(images).map(([name, png]) => imageEntry(name, png)));
    const tooLarge = await declare(token, { images: entries });
    expect(tooLarge.status).toBe(413);
    expect(await tooLarge.text()).toContain("MAX_IMAGE_MB");

    const declared = await declare(token, { images: entries.slice(0, 2) });
    const { id } = (await declared.json()) as Json;
    const put = (png: Uint8Array) =>
      call(t, `/api/ci/builds/${id}/files/${entries.find((e) => e.size === png.byteLength)?.hash}`, {
        method: "PUT",
        token,
        raw: png,
      });
    const svg = await put(notPng);
    expect(svg.status).toBe(400);
    expect(await svg.text()).toContain("Not a PNG");
    const unsupported = await put(palette);
    expect(unsupported.status).toBe(400);
    expect(await unsupported.text()).toContain("color type 3");

    const stored = await t.env.DB.prepare("SELECT COUNT(*) AS n FROM files").first<{ n: number }>();
    expect(stored?.n).toBe(0);
    const usage = await t.env.DB.prepare("SELECT uploaded_bytes FROM builds WHERE id = ?")
      .bind(id)
      .first<{ uploaded_bytes: number }>();
    expect(usage?.uploaded_bytes).toBe(0);
  });

  it.each([
    ["an empty name", ""],
    ["a leading slash", "/home"],
    ["a trailing slash", "home/"],
    ["an empty folder", "a//b"],
    ["a control character", "a\u0000b"],
    ["more than 1000 characters", "a".repeat(1001)],
  ])("refuse a name with %s", async (_case, name) => {
    const res = await declare(token, { images: [await imageEntry(name, WHITE)] });
    expect(res.status).toBe(400);
  });

  it("count every name's stored bytes against MAX_BUILD_MB at finalize, whatever size CI declared", async () => {
    t.env.MAX_BUILD_MB = "1";
    const noise = await encodePng({
      width: 300,
      height: 300,
      data: Uint8Array.from({ length: 300 * 300 * 4 }, () => Math.floor(Math.random() * 256)),
    });
    expect(noise.byteLength).toBeGreaterThan(300 * 1024);
    const hash = await sha256Hex(noise);
    const images = ["a", "b", "c", "d"].map((name) => ({ name, hash, size: 1 }));
    const declared = await declare(token, { images });
    expect(declared.status).toBe(200);
    const { id } = (await declared.json()) as Json;
    const put = await call(t, `/api/ci/builds/${id}/files/${hash}`, { method: "PUT", token, raw: noise });
    expect(put.status).toBe(200);

    const finalized = await call(t, `/api/ci/builds/${id}/finalize`, { method: "POST", token });
    expect(finalized.status).toBe(413);
    expect(await finalized.text()).toContain("MAX_BUILD_MB");
    expect(t.startedWorkflows).toEqual([]);
  });

  it("refuse a name declared twice and more images than MAX_SNAPSHOTS_PER_BUILD", async () => {
    const twice = await declare(token, {
      images: [await imageEntry("a", WHITE), await imageEntry("a", RED)],
    });
    expect(twice.status).toBe(400);
    expect(await twice.text()).toContain("declared twice");

    t.env.MAX_SNAPSHOTS_PER_BUILD = "1";
    const many = await declare(token, {
      images: [await imageEntry("a", WHITE), await imageEntry("b", RED)],
    });
    expect(many.status).toBe(400);
    expect(await many.text()).toContain("MAX_SNAPSHOTS_PER_BUILD");
  });

  it("keep a name such as __proto__ as an ordinary snapshot", async () => {
    const { id } = await imagesBuild(Object.fromEntries([["__proto__", WHITE]]), "feature");
    const result = await detail(t, cookie, id);
    expect(result.snapshots.map((s: Json) => [s.storyId, s.status])).toEqual([["__proto__", "new"]]);
  });

  it("leave Storybook links out of MCP results", async () => {
    const { id } = await imagesBuild({ home: WHITE }, "feature");
    const mcpToken = await createMcpToken(t, cookie);
    const rpc = async (name: string, args: unknown) => {
      const res = await call(t, "/mcp", {
        method: "POST",
        token: mcpToken,
        body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
      });
      return JSON.parse(((await res.json()) as Json).result.content[0].text);
    };
    const built = await rpc("get_build", { buildId: id });
    expect(built.storybookUrl).toBeUndefined();
    const snapshot = await rpc("get_snapshot", { snapshotId: built.snapshots[0].id, images: [] });
    expect(snapshot.storyUrl).toBeUndefined();
    expect((await rpc("list_projects", {}))[0].capture).toBe("images");
  });

  it("never serve the images of a build as a Storybook", async () => {
    const storybookToken = await createProject(t, cookie, "sb");
    fake.renders.set("a--a", WHITE);
    const sb = await upload(t, storybookToken, storybook({ "a--a": {} }), { branch: "main" });
    await runWorkflow(t, sb.id);
    expect((await call(t, `/api/builds/${sb.id}/storybook`, { cookie })).status).toBe(302);

    const { id } = await imagesBuild({ home: WHITE }, "feature");
    const { storybookPath } = await import("../src/worker/storage");
    const link = await storybookPath(t.env, id);
    expect((await call(t, `${link}home`)).status).toBe(404);
  });
});
