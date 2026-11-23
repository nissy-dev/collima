import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DEMO_NAMES,
  demoConfig,
  demoProjectSeed,
  ensureDemoResources,
  validDemoToken,
} from "../../scripts/demo/deploy.mjs";

const ROOT = new URL("../../", import.meta.url);
const workflow = (name) => readFileSync(new URL(`.github/workflows/${name}.yml`, ROOT), "utf8");
const demoDeploy = readFileSync(new URL("scripts/demo/deploy.mjs", ROOT), "utf8");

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
  vars: {
    PUBLIC_URL: "https://private.example",
    GITHUB_ALLOWED_USERS: "octocat",
  },
};

describe("demo deployment", () => {
  it("leaves main uploads to the demo deployment, so CI never queues behind it and gets cancelled", () => {
    expect(workflow("demo")).toContain("group: collima-demo-main-writer");
    expect(workflow("demo")).toMatch(/id-token: write/);
    const vrtJob = workflow("ci").split(/\n {2}vrt:\n/)[1] ?? "";
    expect(vrtJob).toContain("github.event_name == 'pull_request'");
    expect(vrtJob).not.toContain("github.event_name == 'push'");
    expect(workflow("ci")).not.toContain("collima-demo-main-writer");
  });

  it("uploads both viewports and a pending visual-difference example", () => {
    expect(demoDeploy).toContain('"375,1280"');
    expect(demoDeploy).toContain('await upload("main")');
    expect(demoDeploy).toContain('VITE_DEMO_DIFF: "true"');
    expect(demoDeploy).toContain('await upload("demo-diff", {');
    expect(demoDeploy).toContain('ACTIONS_ID_TOKEN_REQUEST_URL: ""');
    expect(demoDeploy).toContain('ACTIONS_ID_TOKEN_REQUEST_TOKEN: ""');
  });

  it("uses persistent fixed-name resources and enables one public project", () => {
    const config = demoConfig(BUILT, "db-uuid");
    expect(DEMO_NAMES).toEqual({
      worker: "collima-demo",
      database: "collima-demo",
      bucket: "collima-demo",
      project: "collima",
      workflow: "collima-demo-capture",
    });
    expect(config.name).toBe("collima-demo");
    expect(config.d1_databases[0]).toMatchObject({
      database_name: "collima-demo",
      database_id: "db-uuid",
    });
    expect(config.r2_buckets[0]).toMatchObject({ bucket_name: "collima-demo" });
    expect(config.workflows[0]).toMatchObject({
      name: "collima-demo-capture",
      binding: "CAPTURE_WORKFLOW",
      class_name: "CaptureWorkflow",
    });
    expect(config.vars).toMatchObject({
      PUBLIC_URL: "",
      DEMO_PROJECT_ID: "collima",
      GITHUB_ALLOWED_USERS: "",
      GITHUB_ALLOWED_ORGS: "",
      ACCESS_TEAM_DOMAIN: "",
      ACCESS_AUD: "",
    });
  });

  it("seeds the project idempotently with bound values", () => {
    expect(demoProjectSeed("token-hash", 123)).toEqual({
      sql: expect.stringContaining("ON CONFLICT(id) DO UPDATE"),
      params: ["collima", "collima", "nissy-dev/collima", "main", "token-hash", 123],
    });
  });

  it("creates missing resources and reuses existing ones", async () => {
    const calls = [];
    const missing = {
      async findDatabase(name) {
        calls.push(["findDatabase", name]);
        return null;
      },
      async createDatabase(name) {
        calls.push(["createDatabase", name]);
        return "new-db";
      },
      async bucketExists(name) {
        calls.push(["bucketExists", name]);
        return false;
      },
      async createBucket(name) {
        calls.push(["createBucket", name]);
      },
    };
    expect(await ensureDemoResources(missing)).toBe("new-db");
    expect(calls).toEqual([
      ["findDatabase", "collima-demo"],
      ["createDatabase", "collima-demo"],
      ["bucketExists", "collima-demo"],
      ["createBucket", "collima-demo"],
    ]);

    const existing = {
      findDatabase: async () => "existing-db",
      createDatabase: async () => {
        throw new Error("must not create a database");
      },
      bucketExists: async () => true,
      createBucket: async () => {
        throw new Error("must not create a bucket");
      },
    };
    expect(await ensureDemoResources(existing)).toBe("existing-db");
  });

  it("accepts only normal project upload tokens", () => {
    expect(validDemoToken(`vrt_${"a".repeat(48)}`)).toBe(true);
    expect(validDemoToken("secret")).toBe(false);
    expect(validDemoToken(`vrt_mcp_${"a".repeat(48)}`)).toBe(false);
  });
});
