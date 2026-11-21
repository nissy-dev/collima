import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { apiClient, assertBuildPassed, checkScreenshot } from "../../scripts/e2e/checks.mjs";
import { cloudflareClient, emptyAndDeleteBucket } from "../../scripts/e2e/cloudflare.mjs";
import { e2eConfig } from "../../scripts/e2e/config.mjs";
import { e2eNames, isE2eName, newRunId } from "../../scripts/e2e/names.mjs";
import { e2eSessionCookie } from "../../scripts/e2e/session.mjs";

const ROOT = new URL("../../", import.meta.url);

const BUILT = {
  name: "collima",
  main: "index.js",
  assets: { directory: "../client" },
  d1_databases: [
    {
      binding: "DB",
      database_name: "collima",
      migrations_dir: "../../migrations",
    },
  ],
  r2_buckets: [{ binding: "BUCKET", bucket_name: "collima" }],
  browser: { binding: "BROWSER" },
  workflows: [
    {
      name: "vrt-capture",
      binding: "CAPTURE_WORKFLOW",
      class_name: "CaptureWorkflow",
    },
  ],
  triggers: { crons: ["0 3 * * *"] },
  vars: {
    PUBLIC_URL: "https://vrt.example",
    GITHUB_ALLOWED_USERS: "octocat",
    RETENTION_DAYS: "30",
  },
};

describe("local e2e credentials", () => {
  it("loads Cloudflare credentials through 1Password CLI", () => {
    const pkg = JSON.parse(readFileSync(new URL("package.json", ROOT), "utf8"));
    expect(pkg.scripts["e2e:local"]).toBe("op run --env-file=.env.e2e -- pnpm e2e");
  });

  it("commits only an example of the ignored secret reference file", () => {
    const example = readFileSync(new URL(".env.e2e.example", ROOT), "utf8");
    expect(example.trim().split("\n")).toEqual([
      "CLOUDFLARE_API_TOKEN=op://Private/collima-e2e/api-token",
      "CLOUDFLARE_ACCOUNT_ID=op://Private/collima-e2e/account-id",
    ]);
    const gitignore = readFileSync(new URL(".gitignore", ROOT), "utf8");
    expect(gitignore).toContain(".env.*\n");
    expect(gitignore).toContain("!.env.e2e.example\n");
  });
});

describe("e2e names", () => {
  it("makes one name for the Worker, database, bucket and project from a run id", () => {
    const names = e2eNames("0a1b2c3d");
    expect(names).toEqual({
      id: "0a1b2c3d",
      worker: "collima-e2e-0a1b2c3d",
      database: "collima-e2e-0a1b2c3d",
      bucket: "collima-e2e-0a1b2c3d",
      project: "e2e-0a1b2c3d",
      workflow: "collima-e2e-0a1b2c3d-capture",
    });
  });

  it("creates run ids of 8 lowercase hex digits", () => {
    expect(newRunId()).toMatch(/^[0-9a-f]{8}$/);
  });

  it("rejects run ids that could name something else", () => {
    expect(() => e2eNames("collima")).toThrow("Invalid run id");
    expect(() => e2eNames("0A1B2C3D")).toThrow("Invalid run id");
    expect(() => e2eNames("0a1b2c3d-x")).toThrow("Invalid run id");
  });

  it("deletes only names of the form collima-e2e-<run id>", () => {
    expect(isE2eName("collima-e2e-0a1b2c3d")).toBe(true);
    expect(isE2eName("collima")).toBe(false);
    expect(isE2eName("collima-e2e-0a1b2c3d-prod")).toBe(false);
    expect(isE2eName("collima-e2e-0A1B2C3D")).toBe(false);
  });
});

describe("e2e config", () => {
  const names = e2eNames("0a1b2c3d");
  const config = e2eConfig(BUILT, names, "db-uuid");

  it("points the Worker at this run's database and bucket", () => {
    expect(config.name).toBe(names.worker);
    expect(config.d1_databases).toEqual([
      {
        binding: "DB",
        database_name: names.database,
        database_id: "db-uuid",
        migrations_dir: "../../migrations",
      },
    ]);
    expect(config.r2_buckets).toEqual([{ binding: "BUCKET", bucket_name: names.bucket }]);
    expect(config.workflows).toEqual([
      {
        name: names.workflow,
        binding: "CAPTURE_WORKFLOW",
        class_name: "CaptureWorkflow",
      },
    ]);
  });

  it("turns off the schedule and sign-in settings", () => {
    expect(config.triggers).toEqual({ crons: [] });
    expect(config.vars).toEqual({
      PUBLIC_URL: "",
      GITHUB_ALLOWED_USERS: "",
      GITHUB_ALLOWED_ORGS: "",
      ACCESS_TEAM_DOMAIN: "",
      ACCESS_AUD: "",
      RETENTION_DAYS: "30",
    });
  });

  it("keeps the other bindings from the built config", () => {
    expect(config.browser).toEqual({ binding: "BROWSER" });
    expect(config.main).toBe("index.js");
  });

  it("refuses a built config with more than one database", () => {
    const twice = {
      ...BUILT,
      d1_databases: [...BUILT.d1_databases, BUILT.d1_databases[0]],
    };
    expect(() => e2eConfig(twice, names, "db-uuid")).toThrow("exactly one D1 database");
  });
});

describe("e2e session cookie", () => {
  const identity = { sub: "github:e2e", name: "e2e", provider: "github" };

  it("is signed the way the Worker checks it", async () => {
    const cookie = await e2eSessionCookie("signing-key", identity, 1_000_000_000_000);
    const [name, value] = cookie.split("=");
    const [payload, signature] = value.split(".");
    expect(name).toBe("vrt_session");
    expect(JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))).toEqual({
      ...identity,
      exp: 1_000_000_000 + 3600,
    });
    const expected = createHmac("sha256", "signing-key").update(`session:${payload}`).digest("hex");
    expect(signature).toBe(expected);
  });

  it("changes when the key changes", async () => {
    const a = await e2eSessionCookie("key-a", identity);
    const b = await e2eSessionCookie("key-b", identity);
    expect(a.split(".")[1]).not.toBe(b.split(".")[1]);
  });
});

describe("e2e Cloudflare client", () => {
  function recorder(responses) {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({
        url,
        method: init.method,
        auth: init.headers.authorization,
      });
      const body = responses.shift() ?? { success: true, result: null };
      return new Response(JSON.stringify(body), { status: body.status ?? 200 });
    };
    return { calls, fetchImpl };
  }

  it("sends the token as a bearer header to the account's API", async () => {
    const { calls, fetchImpl } = recorder([{ success: true, result: { uuid: "db-1" } }]);
    const cf = cloudflareClient({ token: "tok", accountId: "acct", fetchImpl });
    expect(await cf.createDatabase("collima-e2e-0a1b2c3d")).toBe("db-1");
    expect(calls[0]).toEqual({
      url: "https://api.cloudflare.com/client/v4/accounts/acct/d1/database",
      method: "POST",
      auth: "Bearer tok",
    });
  });

  it("throws with the API's message and without the token", async () => {
    const { fetchImpl } = recorder([
      {
        success: false,
        status: 403,
        errors: [{ code: 10000, message: "Authentication error" }],
      },
    ]);
    const cf = cloudflareClient({
      token: "secret-token",
      accountId: "acct",
      fetchImpl,
    });
    const error = await cf.deleteBucket("collima-e2e-0a1b2c3d").catch((err) => err);
    expect(error.message).toBe(
      "DELETE /r2/buckets/collima-e2e-0a1b2c3d failed with 403: 10000: Authentication error",
    );
    expect(error.message).not.toContain("secret-token");
  });

  it("empties a bucket page by page before deleting it", async () => {
    const { calls, fetchImpl } = recorder([
      {
        success: true,
        result: [{ key: "builds/a" }, { key: "files/p/h" }],
        result_info: { is_truncated: true, cursor: "next" },
      },
      { success: true, result: null },
      { success: true, result: null },
      {
        success: true,
        result: [{ key: "builds/b" }],
        result_info: { is_truncated: false },
      },
      { success: true, result: null },
      { success: true, result: null },
    ]);
    const cf = cloudflareClient({ token: "tok", accountId: "acct", fetchImpl });
    await emptyAndDeleteBucket(cf, "collima-e2e-0a1b2c3d");
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "GET /client/v4/accounts/acct/r2/buckets/collima-e2e-0a1b2c3d/objects",
      "DELETE /client/v4/accounts/acct/r2/buckets/collima-e2e-0a1b2c3d/objects/builds%2Fa",
      "DELETE /client/v4/accounts/acct/r2/buckets/collima-e2e-0a1b2c3d/objects/files%2Fp%2Fh",
      "GET /client/v4/accounts/acct/r2/buckets/collima-e2e-0a1b2c3d/objects",
      "DELETE /client/v4/accounts/acct/r2/buckets/collima-e2e-0a1b2c3d/objects/builds%2Fb",
      "DELETE /client/v4/accounts/acct/r2/buckets/collima-e2e-0a1b2c3d",
    ]);
  });
});

describe("e2e checks", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  it("accepts a PNG screenshot and rejects other bytes", async () => {
    const ok = async () => new Response(PNG, { headers: { "content-type": "image/png" } });
    expect(await checkScreenshot("https://x", "c", "b", "s", ok)).toBe(8);
    const html = async () => new Response("<html>", { headers: { "content-type": "image/png" } });
    await expect(checkScreenshot("https://x", "c", "b", "s", html)).rejects.toThrow("no PNG signature");
    const text = async () => new Response(PNG, { headers: { "content-type": "text/plain" } });
    await expect(checkScreenshot("https://x", "c", "b", "s", text)).rejects.toThrow("not a PNG");
  });

  it("requires a passed or accepted build with snapshots", () => {
    expect(() =>
      assertBuildPassed({ build: { status: "passed" }, counts: { total: 2 } }, "main"),
    ).not.toThrow();
    expect(() => assertBuildPassed({ build: { status: "changed" }, counts: { total: 2 } }, "main")).toThrow(
      "main: build is changed",
    );
    expect(() => assertBuildPassed({ build: { status: "passed" }, counts: { total: 0 } }, "main")).toThrow(
      "no snapshots",
    );
  });

  it("sends the session cookie with every API call", async () => {
    const seen = [];
    const fetchImpl = async (url, init) => {
      seen.push({ url, cookie: init.headers.cookie });
      return Response.json({ ok: true });
    };
    const api = apiClient("https://vrt.example", "vrt_session=x", fetchImpl);
    await api("GET", "/api/projects/p");
    expect(seen).toEqual([{ url: "https://vrt.example/api/projects/p", cookie: "vrt_session=x" }]);
  });
});
