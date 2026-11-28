import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/worker/index";
import { forgetSigningKey } from "../src/worker/secret";
import { storybookPath, VIEW_LINK_MS } from "../src/worker/storage";
import { sha256Hex } from "../src/worker/util";
import { fake, installFakeCapture } from "./fake-capture";
import {
  build,
  call,
  cookieFrom,
  createMcpToken,
  createProject,
  createTestEnv,
  describeFiles,
  detail,
  type Json,
  login,
  REVIEWER,
  runWorkflow,
  solid,
  storybook,
  storybookLink,
  type TestEnv,
  upload,
  uploadImages,
} from "./helpers";

installFakeCapture();

let t: TestEnv;
let cookie: string;

beforeAll(async () => {
  t = await createTestEnv();
});
afterAll(() => t.dispose());
beforeEach(async () => {
  await t.reset();
  fake.reset();
  cookie = await login(t);
});
afterEach(() => {
  vi.useRealTimers();
});

const json = (res: Response) => res.json() as Promise<Json>;

describe("sessions", () => {
  it("reports nobody signed in, and there is no password login", async () => {
    const me = await json(await call(t, "/api/me"));
    expect(me).toEqual({
      identity: null,
      auth: { github: false, access: false, dev: false },
      demo: { enabled: false },
      updateAvailable: false,
    });
    expect(
      (
        await call(t, "/api/auth/login", {
          method: "POST",
          body: { token: "x" },
        })
      ).status,
    ).toBe(401);
  });

  it("reports who is signed in", async () => {
    const me = await json(await call(t, "/api/me", { cookie }));
    expect(me.identity).toEqual(REVIEWER);
  });

  it("signs in as DEV_USER on localhost only, and only when DEV_USER is set", async () => {
    const local = (path: string, init: RequestInit = {}) =>
      (worker.fetch as unknown as (req: Request, env: unknown, ctx: unknown) => Promise<Response>)(
        new Request(`http://localhost:5173${path}`, init),
        t.env,
        t.createContext(),
      );

    expect((await local("/api/auth/dev", { method: "POST" })).status).toBe(404);

    t.env.DEV_USER = "Dev";
    const deployed = await call(t, "/api/auth/dev", { method: "POST" });
    expect(deployed.status).toBe(404);
    expect(cookieFrom(deployed, "vrt_session")).toBeUndefined();
    expect((await json(await call(t, "/api/me"))).auth.dev).toBe(false);

    expect((await json(await local("/api/me"))).auth.dev).toBe(true);
    const res = await local("/api/auth/dev", { method: "POST" });
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie()[0]).toMatch(/HttpOnly/i);
    const me = await json(
      await local("/api/me", {
        headers: { cookie: cookieFrom(res, "vrt_session")! },
      }),
    );
    expect(me.identity).toEqual({
      sub: "dev:dev",
      name: "Dev",
      provider: "dev",
    });
  });

  it("signs out", async () => {
    const res = await call(t, "/api/auth/logout", { method: "POST", cookie });
    expect(res.headers.getSetCookie()[0]).toMatch(/^vrt_session=;/);
  });

  it("requires a session for the review API", async () => {
    expect((await call(t, "/api/projects")).status).toBe(401);
    expect((await call(t, "/api/projects", { cookie })).status).toBe(200);
  });

  it("rejects a session whose payload was tampered with", async () => {
    const [name, value] = cookie.split("=") as [string, string];
    const [payload, signature] = value.split(".") as [string, string];
    const forged = btoa(
      JSON.stringify({
        sub: "github:root",
        name: "root",
        provider: "github",
        exp: 9e12,
      }),
    );
    expect(
      (
        await call(t, "/api/projects", {
          cookie: `${name}=${forged}.${signature}`,
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await call(t, "/api/projects", {
          cookie: `${name}=${payload}.${"0".repeat(64)}`,
        })
      ).status,
    ).toBe(401);
    expect((await call(t, "/api/projects", { cookie: `${name}=garbage` })).status).toBe(401);
  });

  it("generates its signing key once and keeps it in the database", async () => {
    const stored = () => t.env.DB.prepare("SELECT value FROM settings WHERE key = 'signing_key'").first();
    const key = await stored();
    expect(key!.value).toMatch(/^[0-9a-f]{64}$/);
    const openAnotherIsolate = () => forgetSigningKey();
    openAnotherIsolate();
    expect((await call(t, "/api/projects", { cookie })).status).toBe(200);
    expect(await stored()).toEqual(key);
  });

  it("rejects every session once the signing key is replaced", async () => {
    await t.env.DB.prepare("DELETE FROM settings WHERE key = 'signing_key'").run();
    forgetSigningKey();
    expect((await call(t, "/api/projects", { cookie })).status).toBe(401);
  });

  it("expires a session after two weeks", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 13 * 24 * 60 * 60 * 1000);
    expect((await call(t, "/api/projects", { cookie })).status).toBe(200);
    vi.setSystemTime(Date.now() + 2 * 24 * 60 * 60 * 1000);
    expect((await call(t, "/api/projects", { cookie })).status).toBe(401);
  });

  it("answers unknown API routes with JSON instead of the single-page app", async () => {
    const res = await call(t, "/api/nope", { cookie });
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: "Not found" });
  });
});

describe("MCP tokens", () => {
  const list = async () => (await json(await call(t, "/api/tokens", { cookie }))).tokens;

  it("creates a token in the name of the signed-in user and shows it once, storing only a hash", async () => {
    const res = await call(t, "/api/tokens", {
      method: "POST",
      cookie,
      body: { name: " My laptop " },
    });
    const { id, token } = await json(res);
    expect(token).toMatch(/^vrt_mcp_[0-9a-f]{48}$/);

    const row = await t.env.DB.prepare("SELECT * FROM api_tokens WHERE id = ?").bind(id).first();
    expect(row).toMatchObject({
      token_hash: await sha256Hex(token),
      owner_sub: REVIEWER.sub,
      can_review: 0,
    });
    expect(JSON.stringify(row)).not.toContain(token);

    const tokens = await list();
    expect(tokens).toEqual([
      {
        id,
        name: "My laptop",
        owner: "reviewer",
        createdAt: expect.any(Number),
        lastUsedAt: null,
      },
    ]);
    expect(JSON.stringify(tokens)).not.toContain(token);
  });

  it("never grants a right to review through the token creation API", async () => {
    for (const canReview of [true, "true", 1]) {
      await call(t, "/api/tokens", {
        method: "POST",
        cookie,
        body: { name: String(canReview), canReview },
      });
    }
    const tokens = await list();
    expect(tokens).toHaveLength(3);
    expect(tokens.every((token: Json) => !("canReview" in token))).toBe(true);
    const rows = await t.env.DB.prepare("SELECT can_review FROM api_tokens").all<{ can_review: number }>();
    expect(rows.results.map((row) => row.can_review)).toEqual([0, 0, 0]);
  });

  it("requires a name of a reasonable length", async () => {
    for (const name of [undefined, "", "   ", "x".repeat(101), 5]) {
      const res = await call(t, "/api/tokens", {
        method: "POST",
        cookie,
        body: { name },
      });
      expect(res.status).toBe(400);
    }
    expect(await list()).toEqual([]);
  });

  it("stops handing out tokens at 100", async () => {
    await t.env.DB.batch(
      Array.from({ length: 100 }, (_, i) =>
        t.env.DB.prepare(
          `INSERT INTO api_tokens (id, name, token_hash, owner_sub, owner_name, created_at)
           VALUES (?, 'x', ?, 'github:reviewer', 'reviewer', 0)`,
        ).bind(`id-${i}`, `hash-${i}`),
      ),
    );
    const res = await call(t, "/api/tokens", {
      method: "POST",
      cookie,
      body: { name: "one more" },
    });
    expect(res.status).toBe(409);
  });

  it("revokes a token, whoever created it", async () => {
    const token = await createMcpToken(t, cookie);
    const ping = () =>
      call(t, "/mcp", {
        method: "POST",
        token,
        body: { jsonrpc: "2.0", id: 1, method: "ping" },
      });
    expect((await ping()).status).toBe(200);

    const colleague = await login(t, {
      sub: "github:colleague",
      name: "colleague",
      provider: "github",
    });
    const [{ id }] = await list();
    expect(
      (
        await call(t, `/api/tokens/${id}`, {
          method: "DELETE",
          cookie: colleague,
        })
      ).status,
    ).toBe(200);
    expect((await ping()).status).toBe(401);
    expect(await list()).toEqual([]);
    expect((await call(t, `/api/tokens/${id}`, { method: "DELETE", cookie })).status).toBe(404);
  });

  it("is managed by signed-in people only: not anonymously, not with a token", async () => {
    const mcpToken = await createMcpToken(t, cookie, { canReview: true });
    const uploadToken = await createProject(t, cookie);
    for (const init of [{}, { token: mcpToken }, { token: uploadToken }]) {
      expect((await call(t, "/api/tokens", init)).status).toBe(401);
      const create = await call(t, "/api/tokens", {
        ...init,
        method: "POST",
        body: { name: "more" },
      });
      expect(create.status).toBe(401);
      expect((await call(t, "/api/tokens/x", { ...init, method: "DELETE" })).status).toBe(401);
    }
    expect(await list()).toHaveLength(1);
  });

  it("refuses a write made by another site, even with a valid session", async () => {
    const post = (origin: string, contentType: string) =>
      call(t, "/api/tokens", {
        method: "POST",
        cookie,
        raw: JSON.stringify({ name: "planted", canReview: true }),
        headers: { "content-type": contentType, origin },
      });
    expect((await post("https://evil.example", "text/plain")).status).toBe(403);
    expect((await post("https://evil.example", "application/json")).status).toBe(403);
    expect((await post("null", "text/plain")).status).toBe(403);
    expect(await list()).toEqual([]);
    expect((await post("https://vrt.test", "application/json")).status).toBe(200);
    const crossSiteRead = await call(t, "/api/tokens", {
      cookie,
      headers: { origin: "https://evil.example" },
    });
    expect(crossSiteRead.status, "a read is allowed from another site").toBe(200);
  });

  it("keeps the two kinds of token apart: an MCP token cannot upload", async () => {
    const mcpToken = await createMcpToken(t, cookie, { canReview: true });
    await createProject(t, cookie);
    const res = await call(t, "/api/ci/builds", {
      method: "POST",
      token: mcpToken,
      body: {},
    });
    expect(res.status).toBe(401);
  });
});

describe("projects", () => {
  const create = (body: unknown) => call(t, "/api/projects", { method: "POST", cookie, body });

  it("creates a project and shows its token once, storing only a hash", async () => {
    const res = await create({
      id: "design-system",
      repo: "acme/design-system",
      defaultBranch: "trunk",
    });
    const { id, token } = await json(res);
    expect(id).toBe("design-system");
    expect(token).toMatch(/^vrt_[0-9a-f]{48}$/);

    const row = await t.env.DB.prepare("SELECT * FROM projects WHERE id = ?").bind(id).first();
    expect(row!.token_hash).toBe(await sha256Hex(token));
    expect(JSON.stringify(row)).not.toContain(token);

    const list = await json(await call(t, "/api/projects", { cookie }));
    expect(list.projects).toEqual([
      expect.objectContaining({
        id: "design-system",
        name: "design-system",
        repo: "acme/design-system",
        defaultBranch: "trunk",
        buildCount: 0,
        lastStatus: null,
      }),
    ]);
    expect(list.usage).toEqual({
      browserMinutesToday: 0,
      browserMinutesPerDay: 120,
      retentionDays: 30,
    });
    expect(JSON.stringify(list)).not.toContain("token");
  });

  it.each([
    [{ id: "Has Spaces" }, 400],
    [{ id: "-leading-hyphen" }, 400],
    [{ id: "" }, 400],
    [{ id: "ok", repo: "not a repo" }, 400],
    [{ id: "ok", repo: "https://github.com/acme/app" }, 400],
    [{ id: 1 }, 400],
    [{ id: "ok", name: ["x"] }, 400],
    [{ id: "ok", name: "n".repeat(101) }, 400],
    [{ id: "ok", repo: 1 }, 400],
    [{ id: "ok", defaultBranch: {} }, 400],
    [{ id: "ok", defaultBranch: "b".repeat(256) }, 400],
    [[], 400],
    [null, 400],
  ])("rejects %o", async (body, status) => {
    expect((await create(body)).status).toBe(status);
  });

  it("refuses a duplicate id", async () => {
    expect((await create({ id: "demo" })).status).toBe(200);
    expect((await create({ id: "demo" })).status).toBe(409);
  });

  it("rotates the token, which invalidates the old one", async () => {
    const old = await createProject(t, cookie);
    const res = await call(t, "/api/projects/demo/token", {
      method: "POST",
      cookie,
    });
    const { token } = await json(res);
    expect(token).not.toBe(old);
    expect((await call(t, "/api/ci/builds/x", { token: old })).status).toBe(401);
    expect((await call(t, "/api/ci/builds/x", { token })).status).toBe(404);
    expect((await call(t, "/api/projects/nope/token", { method: "POST", cookie })).status).toBe(404);
  });

  it("lists the builds of a project, newest first", async () => {
    const token = await createProject(t, cookie);
    fake.renders.set("a--a", await solid(10, 10, [0, 0, 0]));
    await build(t, token, storybook({ "a--a": {} }, { v: "1" }), {
      branch: "main",
    });
    await upload(t, token, storybook({ "a--a": {} }, { v: "2" }), {
      branch: "feature",
      pr: 7,
    });

    const res = await json(await call(t, "/api/projects/demo", { cookie }));
    expect(res.builds.map((b: Json) => [b.number, b.branch, b.status, b.total, b.changes, b.pr])).toEqual([
      [2, "feature", "capturing", 0, 0, 7],
      [1, "main", "accepted", 1, 1, null],
    ]);
    expect((await call(t, "/api/projects/nope", { cookie })).status).toBe(404);
  });
});

describe("uploading a build", () => {
  let token: string;
  const files = storybook({ "a--a": {} }, { "assets/app.js": "console.log(1)" });
  const HASH = "a".repeat(64);
  const entry = (path: string, hash = HASH, size = 1) => ({ path, hash, size });
  const valid = [entry("index.json"), entry("iframe.html", "b".repeat(64))];
  const create = (body: unknown, auth: string | undefined = token) =>
    call(t, "/api/ci/builds", { method: "POST", token: auth, body });

  beforeEach(async () => {
    token = await createProject(t, cookie);
  });

  it("requires a project token, not a reviewer session", async () => {
    expect((await create({}, "")).status).toBe(401);
    expect((await create({}, "vrt_wrong")).status).toBe(401);
    expect((await call(t, "/api/ci/builds", { method: "POST", cookie, body: {} })).status).toBe(401);
  });

  it.each([
    ["no branch", { commit: "abc1234", files: valid }],
    ["no commit", { branch: "main", files: valid }],
    ["no files", { branch: "main", commit: "abc1234", files: [] }],
    ["no index.json", { branch: "main", commit: "abc1234", files: [entry("iframe.html")] }],
    ["no iframe.html", { branch: "main", commit: "abc1234", files: [entry("index.json")] }],
    [
      "a malformed hash",
      {
        branch: "main",
        commit: "abc1234",
        files: [...valid, entry("a.js", "xyz")],
      },
    ],
    [
      "a path that leaves the build",
      {
        branch: "main",
        commit: "abc1234",
        files: [...valid, entry("../a.js")],
      },
    ],
    ["a viewport that is too small", { branch: "main", commit: "abc1234", files: valid, viewports: [100] }],
    ["a fractional viewport", { branch: "main", commit: "abc1234", files: valid, viewports: [320.5] }],
    [
      "a commit that would escape a GitHub API path",
      { branch: "main", commit: "abc1234/../../forks", files: valid },
    ],
    ["a commit with a query string", { branch: "main", commit: "abc1234?x=1", files: valid }],
    ["a branch that is not a string", { branch: { a: 1 }, commit: "abc1234", files: valid }],
    ["a message that is not a string", { branch: "main", commit: "abc1234", files: valid, message: 1 }],
    [
      "a base branch that is not a string",
      { branch: "main", commit: "abc1234", files: valid, baseBranch: [] },
    ],
    [
      "a base branch that is too long",
      { branch: "main", commit: "abc1234", files: valid, baseBranch: "b".repeat(256) },
    ],
    ["files that are not a list", { branch: "main", commit: "abc1234", files: { a: 1 } }],
    ["a file entry that is not an object", { branch: "main", commit: "abc1234", files: [...valid, null] }],
    ["viewports that are not a list", { branch: "main", commit: "abc1234", files: valid, viewports: 1280 }],
    [
      "a path of more than 1,024 characters",
      { branch: "main", commit: "abc1234", files: [...valid, entry("x".repeat(1025))] },
    ],
    [
      "a list of files that takes more than 4 MB",
      {
        branch: "main",
        commit: "abc1234",
        files: [...valid, ...Array.from({ length: 4200 }, (_, i) => entry(`${i}/${"x".repeat(1000)}`))],
      },
    ],
    [
      "too many viewports",
      {
        branch: "main",
        commit: "abc1234",
        files: valid,
        viewports: [300, 400, 500, 600, 700, 800, 900, 1000, 1100],
      },
    ],
  ])("rejects a build with %s", async (_name, body) => {
    const res = await create(body);
    expect(res.status).toBe(400);
    expect((await json(res)).error).toEqual(expect.any(String));
  });

  it("answers a create request sent again with the same upload key with the same build", async () => {
    const body = { branch: "main", commit: "abc1234", files: valid, uploadKey: "8c6c4a1e-run-1" };
    const first = await json(await create(body));
    const again = await json(await create(body));
    const other = await json(await create({ ...body, uploadKey: "8c6c4a1e-run-2" }));

    expect(again).toEqual(first);
    expect(other.id).not.toBe(first.id);
    const row = await t.env.DB.prepare("SELECT COUNT(*) AS n FROM builds").first<{ n: number }>();
    expect(row?.n).toBe(2);
  });

  it.each([["not-a-jwt"], [123]])(
    "ignores the provenance field an older CLI sends (%o)",
    async (provenance) => {
      const res = await create({ branch: "main", commit: "abc1234", files: valid, provenance });
      expect(res.status).toBe(200);
    },
  );

  it("rejects a Storybook above MAX_BUILD_MB", async () => {
    t.env.MAX_BUILD_MB = "1";
    const res = await create({
      branch: "main",
      commit: "abc1234",
      files: [...valid, entry("big.js", "c".repeat(64), 2 * 1024 * 1024)],
    });
    expect(res.status).toBe(413);
    expect((await json(res)).error).toMatch(/above the limit of 1 MB/);
  });

  it("holds the size limit against a client that declares small files and sends large ones", async () => {
    t.env.MAX_BUILD_MB = "1";
    const big = new Uint8Array(700 * 1024).fill(1);
    const bigger = new Uint8Array(700 * 1024).fill(2);
    const described = await describeFiles({
      ...storybook({ "a--a": {} }),
      "a.bin": big,
      "b.bin": bigger,
    });
    const res = await create({
      branch: "main",
      commit: "abc1234",
      files: described.map(({ path, hash }) => ({ path, hash, size: 1 })),
    });
    expect(res.status).toBe(200);
    const { id } = await json(res);
    const put = (path: string) => {
      const file = described.find((f) => f.path === path)!;
      return call(t, `/api/ci/builds/${id}/files/${file.hash}`, {
        method: "PUT",
        token,
        raw: file.bytes,
      });
    };

    expect((await put("a.bin")).status).toBe(200);
    expect((await put("a.bin")).status, "a retry is not counted twice").toBe(200);
    const over = await put("b.bin");
    expect(over.status).toBe(413);
    expect((await json(over)).error).toMatch(/above the limit of 1 MB/);

    const stored = await t.env.DB.prepare("SELECT hash FROM files WHERE project_id = 'demo'").all();
    expect(stored.results.map((r) => r.hash)).toEqual([described.find((f) => f.path === "a.bin")!.hash]);
  });

  it("refuses new builds past MAX_BUILDS_PER_DAY, but answers a retried request", async () => {
    t.env.MAX_BUILDS_PER_DAY = "2";
    const body = (uploadKey: string) => ({ branch: "main", commit: "abc1234", files: valid, uploadKey });
    const first = await json(await create(body("run-1")));
    expect((await create(body("run-2"))).status).toBe(200);

    const over = await create(body("run-3"));
    expect(over.status).toBe(429);
    expect((await json(over)).error).toMatch(/2 builds .*MAX_BUILDS_PER_DAY/);
    expect(await json(await create(body("run-1")))).toEqual(first);
  });

  it("refuses files past UPLOAD_MB_PER_DAY, counted across builds", async () => {
    t.env.UPLOAD_MB_PER_DAY = "1";
    const described = await describeFiles({
      ...storybook({ "a--a": {} }),
      "a.bin": new Uint8Array(700 * 1024).fill(1),
      "b.bin": new Uint8Array(700 * 1024).fill(2),
    });
    const send = async (path: string) => {
      const { id } = await json(
        await create({
          branch: path,
          commit: "abc1234",
          files: described.map(({ path, hash, size }) => ({ path, hash, size })),
        }),
      );
      const file = described.find((f) => f.path === path)!;
      return call(t, `/api/ci/builds/${id}/files/${file.hash}`, { method: "PUT", token, raw: file.bytes });
    };

    expect((await send("a.bin")).status).toBe(200);
    const over = await send("b.bin");
    expect(over.status).toBe(429);
    expect((await json(over)).error).toMatch(/1 MB .*UPLOAD_MB_PER_DAY/);
    const stored = await t.env.DB.prepare("SELECT COUNT(*) AS n FROM files").first<{ n: number }>();
    expect(stored?.n).toBe(1);
    const refused = await t.env.DB.prepare(
      "SELECT uploaded_bytes FROM builds WHERE branch = 'b.bin'",
    ).first();
    expect(refused?.uploaded_bytes, "the refused file does not count against its build").toBe(0);
  });

  it("asks only for files it does not have yet", async () => {
    const first = await upload(t, token, files, { branch: "main" });
    expect(first.number).toBe(1);
    expect(first.missing).toHaveLength(3);
    expect(first.url).toBe(`https://vrt.test/builds/${first.id}`);

    const second = await upload(
      t,
      token,
      { ...files, "assets/new.js": "console.log(2)" },
      { branch: "main" },
    );
    expect(second.number).toBe(2);
    expect(second.missing).toEqual([(await describeFiles({ x: "console.log(2)" }))[0]!.hash]);
  });

  it("uses PUBLIC_URL for links when it is set", async () => {
    t.env.PUBLIC_URL = "https://review.example.com/";
    const { url } = await upload(t, token, files, { branch: "main" });
    expect(url).toMatch(/^https:\/\/review\.example\.com\/builds\//);
  });

  it("verifies the content of every uploaded file", async () => {
    const described = await describeFiles(files);
    const res = await create({
      branch: "main",
      commit: "abc1234",
      files: described.map(({ path, hash, size }) => ({ path, hash, size })),
    });
    const { id } = await json(res);
    const put = (hash: string, raw: BodyInit) =>
      call(t, `/api/ci/builds/${id}/files/${hash}`, {
        method: "PUT",
        token,
        raw,
      });

    const mismatch = await put(described[0]!.hash, "something else");
    expect(mismatch.status).toBe(400);
    expect((await json(mismatch)).error).toBe("Hash mismatch");

    const foreign = await put(await sha256Hex("not in the manifest"), "not in the manifest");
    expect(foreign.status).toBe(400);

    const early = await call(t, `/api/ci/builds/${id}/finalize`, {
      method: "POST",
      token,
    });
    expect(early.status, "finalize waits until every file has arrived").toBe(409);
    expect((await json(early)).missing).toHaveLength(3);
    expect(t.startedWorkflows).toEqual([]);

    for (const f of described) expect((await put(f.hash, f.bytes)).status).toBe(200);
    expect(
      (
        await call(t, `/api/ci/builds/${id}/finalize`, {
          method: "POST",
          token,
        })
      ).status,
    ).toBe(200);
  });

  it("starts exactly one workflow however often a build is finalized", async () => {
    const { id } = await upload(t, token, files, { branch: "main" });
    const again = await call(t, `/api/ci/builds/${id}/finalize`, {
      method: "POST",
      token,
    });
    expect(again.status).toBe(200);
    expect(t.startedWorkflows).toEqual([id]);

    const hash = (await describeFiles(files))[0]!.hash;
    const late = await call(t, `/api/ci/builds/${id}/files/${hash}`, {
      method: "PUT",
      token,
      raw: "x",
    });
    expect(late.status).toBe(409);
  });

  it("keeps the builds of one project out of reach of another project's token", async () => {
    const other = await createProject(t, cookie, "other");
    const { id } = await upload(t, token, files, { branch: "main" });
    expect((await call(t, `/api/ci/builds/${id}`, { token })).status).toBe(200);
    expect((await call(t, `/api/ci/builds/${id}`, { token: other })).status).toBe(404);
    expect(
      (
        await call(t, `/api/ci/builds/${id}/finalize`, {
          method: "POST",
          token: other,
        })
      ).status,
    ).toBe(404);
  });

  it("numbers builds per project", async () => {
    const other = await createProject(t, cookie, "other");
    await upload(t, token, files, { branch: "main" });
    expect((await upload(t, other, files, { branch: "main" })).number).toBe(1);
    expect((await upload(t, token, files, { branch: "main" })).number).toBe(2);
  });
});

describe("hosted Storybook", () => {
  let token: string;
  let id: string;
  let base: string;

  beforeEach(async () => {
    token = await createProject(t, cookie);
    fake.renders.set("a--a", await solid(10, 10, [0, 0, 0]));
    id = await build(t, token, storybook({ "a--a": {} }, { "assets/app.js": "console.log(1)" }), {
      branch: "main",
    });
    base = (await storybookLink(t, cookie, id)).replace(/index\.html$/, "");
  });

  it("serves the uploaded files to whoever holds the link, sandboxed", async () => {
    const res = await call(t, `${base}assets/app.js`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("console.log(1)");
    expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(
      res.headers.get("content-security-policy"),
      "uploaded HTML must not use a reviewer's session",
    ).toMatch(/^sandbox /);
    expect(res.headers.get("content-security-policy")).not.toContain("allow-same-origin");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("opens the capture link only while its build captures, sandboxed as well", async () => {
    const pathOf = (url: string) => {
      const parsed = new URL(url);
      return parsed.pathname + parsed.search;
    };
    let during: Response | undefined;
    fake.renders.set("a--a", async () => {
      during = await call(t, pathOf(fake.urls.at(-1) ?? ""));
      return solid(10, 10, [0, 0, 0]);
    });
    const next = await build(t, token, storybook({ "a--a": {} }, { v: "2" }), { branch: "main" });
    const captureUrl = pathOf(fake.urls.at(-1) ?? "");
    expect(captureUrl).toMatch(new RegExp(`^/_capture/${next}/[0-9a-f]{40}/iframe\\.html\\?`));

    expect(during?.status).toBe(200);
    expect(during?.headers.get("content-security-policy")).toMatch(/^sandbox /);
    expect(during?.headers.get("content-security-policy")).not.toContain("allow-same-origin");
    expect(during?.headers.get("cache-control")).toBe("no-store");
    expect((await call(t, captureUrl)).status, "the capture is over").toBe(404);
    expect((await call(t, captureUrl.replace("/_capture/", "/_sb/"))).status).toBe(404);
  });

  it("forgets the capture key whenever a build leaves capturing", async () => {
    for (const status of ["uploading", "comparing", "failed"]) {
      await t.env.DB.prepare("UPDATE builds SET status = 'capturing', capture_key = 'k' WHERE id = ?")
        .bind(id)
        .run();
      await t.env.DB.prepare("UPDATE builds SET status = ? WHERE id = ?").bind(status, id).run();
      const row = await t.env.DB.prepare("SELECT capture_key FROM builds WHERE id = ?")
        .bind(id)
        .first<{ capture_key: string | null }>();
      expect(row?.capture_key, status).toBeNull();
    }
  });

  it("links the build page to a fresh Storybook link, so a page left open keeps working", async () => {
    const { storybookUrl } = await detail(t, cookie, id);
    expect(storybookUrl).toBe(`/api/builds/${id}/storybook`);
    const res = await call(t, storybookUrl, { cookie });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${base}index.html`);
    expect((await call(t, "/api/builds/nope/storybook", { cookie })).status).toBe(404);
  });

  it("refuses a view link after it expires", async () => {
    const old = await storybookPath(t.env, id, Date.now() - VIEW_LINK_MS - 2 * 60 * 60_000);
    const res = await call(t, `${old}iframe.html`);
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("expired");
    const fresh = await call(t, `${base}iframe.html`);
    expect(fresh.headers.get("cache-control")).toMatch(/^private, max-age=\d+$/);
  });

  it("answers a conditional request with 304", async () => {
    const etag = (await call(t, `${base}iframe.html`)).headers.get("etag")!;
    const res = await call(t, `${base}iframe.html`, {
      headers: { "if-none-match": etag },
    });
    expect(res.status).toBe(304);
  });

  it("hides everything behind the token", async () => {
    const wrong = base.replace(/-[0-9a-f]{40}\/$/, `-${"0".repeat(40)}/`);
    expect(wrong).not.toBe(base);
    expect((await call(t, `${wrong}iframe.html`, { cookie })).status).toBe(404);
    expect((await call(t, `${base}missing.js`)).status).toBe(404);
    const other = await build(t, token, storybook({ "a--a": {} }, { v: "2" }), {
      branch: "main",
    });
    const token40 = base.split("/")[3];
    expect(
      (await call(t, `/_sb/${other}/${token40}/iframe.html`)).status,
      "a storybook token only opens its own build",
    ).toBe(404);
  });

  it("redirects the permalink to the newest build of a branch", async () => {
    const feature = await upload(t, token, storybook({ "a--a": {} }, { v: "2" }), { branch: "feature" });

    const main = await call(t, "/api/projects/demo/storybook", { cookie });
    expect(main.status).toBe(302);
    expect(main.headers.get("location")).toBe(`${base}index.html`);

    const other = await call(t, "/api/projects/demo/storybook?branch=feature", {
      cookie,
    });
    expect(other.headers.get("location")).toContain(`/_sb/${feature.id}/`);

    expect((await call(t, "/api/projects/demo/storybook?branch=nope", { cookie })).status).toBe(404);
    expect((await call(t, "/api/projects/demo/storybook")).status).toBe(401);
  });
});

describe("errors and framing", () => {
  it("forbids other sites from framing what the Worker serves to people", async () => {
    for (const path of ["/api/me", "/api/projects", "/auth/github", "/api/nope"]) {
      const res = await call(t, path, { cookie });
      expect(res.headers.get("x-frame-options"), path).toBe("DENY");
      expect(res.headers.get("content-security-policy"), path).toBe("frame-ancestors 'none'");
    }
  });

  it("keeps a hosted Storybook framable by its own manager page", async () => {
    const token = await createProject(t, cookie);
    fake.renders.set("a--a", await solid(10, 10, [0, 0, 0]));
    const id = await build(t, token, storybook({ "a--a": {} }), { branch: "main" });
    const storybookUrl = await storybookLink(t, cookie, id);
    const res = await call(t, storybookUrl.replace(/index\.html$/, "iframe.html"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-frame-options")).toBeNull();
    expect(res.headers.get("content-security-policy")).not.toContain("frame-ancestors");
    expect((await call(t, storybookUrl.replace(/index\.html$/, "%E0%A4%A.js"))).status).toBe(404);
  });

  it("does not reveal the message of an unexpected error", async () => {
    forgetSigningKey();
    t.env.DB = {
      prepare() {
        throw new Error("D1_ERROR: no such column: secret_column");
      },
    } as unknown as D1Database;
    const res = await call(t, "/api/projects", { cookie });
    expect(res.status).toBe(500);
    expect(await json(res)).toEqual({ error: "Internal error" });
  });

  it("answers a body that is not JSON with 400", async () => {
    const token = await createProject(t, cookie);
    const requests: [string, { cookie?: string; token?: string }][] = [
      ["/api/projects", { cookie }],
      ["/api/tokens", { cookie }],
      ["/api/builds/x/review", { cookie }],
      ["/api/ci/builds", { token }],
    ];
    for (const [path, auth] of requests) {
      const res = await call(t, path, {
        method: "POST",
        ...auth,
        raw: "{not json",
        headers: { "content-type": "application/json" },
      });
      expect(res.status, path).toBe(400);
      expect((await json(res)).error, path).toEqual(expect.any(String));
    }
  });

  it.each([
    ["snapshot ids that are not a list", { snapshotIds: 1, review: "accepted" }],
    ["a snapshot id that is not an integer", { snapshotIds: ["1"], review: "accepted" }],
  ])("refuses a review with %s", async (_name, body) => {
    const token = await createProject(t, cookie);
    fake.renders.set("a--a", await solid(10, 10, [0, 0, 0]));
    const id = await build(t, token, storybook({ "a--a": {} }), { branch: "feature" });
    const res = await call(t, `/api/builds/${id}/review`, { method: "POST", cookie, body });
    expect(res.status).toBe(400);
  });
});

describe("images", () => {
  it("are private and addressed by build, snapshot and kind", async () => {
    const token = await createProject(t, cookie);
    const png = await solid(10, 10, [0, 0, 0]);
    fake.renders.set("a--a", png);
    const id = await build(t, token, storybook({ "a--a": {} }), {
      branch: "main",
    });
    const snap = (await detail(t, cookie, id)).snapshots[0];
    expect(snap.image).toBe(await sha256Hex(png));

    const path = `/img/${id}/${snap.id}/current`;
    const res = await call(t, path, { cookie });
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(png);
    expect((await call(t, path)).status).toBe(401);
    const mcpToken = await createMcpToken(t, cookie, { canReview: true });
    for (const bearer of [token, mcpToken]) {
      expect((await call(t, path, { token: bearer })).status).toBe(401);
    }
    expect((await call(t, `/img/other/${snap.id}/current`, { cookie })).status).toBe(404);
    expect((await call(t, `/img/${id}/${snap.id}/original`, { cookie })).status).toBe(404);
    expect((await call(t, `/img/${id}/not-an-id/current`, { cookie })).status).toBe(404);
    expect((await call(t, `/img/${id}/${snap.id}/baseline`, { cookie })).status).toBe(404);
  });
});

describe("public demo", () => {
  it("is disabled unless a project is configured", async () => {
    expect((await call(t, "/api/demo")).status).toBe(404);
    t.env.DEMO_PROJECT_ID = "demo, Not An Id,shots,";
    expect(await json(await call(t, "/api/me"))).toMatchObject({
      demo: { enabled: true, projectIds: ["demo", "shots"] },
    });
    expect(await json(await call(t, "/api/demo"))).toEqual({ projects: [] });
    expect((await call(t, "/api/demo/projects/demo")).status).toBe(404);
  });

  it("lists every configured project, of either kind and in the configured order, and reads each one", async () => {
    const storybookToken = await createProject(t, cookie, "demo");
    const imagesToken = await createProject(t, cookie, "shots", { capture: "images" });
    await createProject(t, cookie, "private");
    fake.renders.set("button--primary", await solid(10, 10, [31, 95, 209]));
    await build(t, storybookToken, storybook({ "button--primary": {} }), { branch: "main" });
    const { id: imagesBuild } = await uploadImages(
      t,
      imagesToken,
      { home: await solid(8, 8, [0, 0, 0]) },
      {
        branch: "main",
      },
    );
    await runWorkflow(t, imagesBuild);
    t.env.DEMO_PROJECT_ID = "demo,shots";

    const list = await json(await call(t, "/api/demo"));
    expect(list.projects.map((p: Json) => [p.id, p.capture, p.buildCount])).toEqual([
      ["demo", "storybook", 1],
      ["shots", "images", 1],
    ]);
    t.env.DEMO_PROJECT_ID = "shots,demo";
    const reordered = await json(await call(t, "/api/demo"));
    expect(reordered.projects.map((p: Json) => p.id)).toEqual(["shots", "demo"]);
    t.env.DEMO_PROJECT_ID = "demo,shots";
    const shots = await json(await call(t, "/api/demo/projects/shots"));
    expect(shots.builds.map((b: Json) => b.id)).toEqual([imagesBuild]);
    expect((await call(t, "/api/demo/projects/private")).status).toBe(404);
    expect((await call(t, "/api/demo/projects/shots/storybook")).status).toBe(404);
    const images = await json(await call(t, `/api/demo/builds/${imagesBuild}`));
    expect(images).toMatchObject({ project: { id: "shots", capture: "images" }, storybookUrl: null });
  });

  it("exposes only the configured project's results and Storybook", async () => {
    const demoToken = await createProject(t, cookie, "demo", {
      repo: "nissy-dev/collima",
    });
    const privateToken = await createProject(t, cookie, "private");
    const png = await solid(10, 10, [31, 95, 209]);
    fake.renders.set("button--primary", png);
    const demoBuild = await build(t, demoToken, storybook({ "button--primary": {} }), { branch: "main" });
    const privateBuild = await build(t, privateToken, storybook({ "button--primary": {} }), {
      branch: "main",
    });
    t.env.DEMO_PROJECT_ID = "demo";

    const project = await json(await call(t, "/api/demo/projects/demo"));
    expect(project.project).toMatchObject({
      id: "demo",
      repo: "nissy-dev/collima",
    });
    expect(project.builds.map((item: Json) => item.id)).toEqual([demoBuild]);

    const detailRes = await call(t, `/api/demo/builds/${demoBuild}`);
    expect(detailRes.status).toBe(200);
    const demoDetail = await json(detailRes);
    const snapshot = demoDetail.snapshots[0];
    expect(demoDetail).toMatchObject({
      project: { id: "demo" },
      build: { id: demoBuild },
    });
    expect((await call(t, `/api/demo/builds/${privateBuild}`)).status).toBe(404);

    const image = await call(t, `/api/demo/img/${demoBuild}/${snapshot.id}/current`);
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(png);
    const privateDetail = await detail(t, cookie, privateBuild);
    expect(
      (await call(t, `/api/demo/img/${privateBuild}/${privateDetail.snapshots[0].id}/current`)).status,
    ).toBe(404);

    expect((await call(t, "/api/demo/projects/private")).status).toBe(404);
    expect((await call(t, "/api/demo/projects/private/storybook")).status).toBe(404);
    const storybookRes = await call(t, "/api/demo/projects/demo/storybook");
    expect(storybookRes.status).toBe(302);
    expect(storybookRes.headers.get("location")).toContain(`/_sb/${demoBuild}/`);
    const buildStorybook = await call(t, demoDetail.storybookUrl);
    expect(buildStorybook.status).toBe(302);
    expect(buildStorybook.headers.get("location")).toContain(`/_sb/${demoBuild}/`);
    expect((await call(t, `/api/demo/builds/${privateBuild}/storybook`)).status).toBe(404);
    expect((await call(t, "/api/demo", { method: "POST" })).status).toBe(401);
    expect((await call(t, `/api/builds/${demoBuild}/review`, { method: "POST" })).status).toBe(401);
  });
});
