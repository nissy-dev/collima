#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { cloudflareClient } from "../e2e/cloudflare.mjs";

const BUILT_CONFIG = "dist/collima/wrangler.json";
const DEMO_CONFIG = "dist/collima/wrangler.demo.json";
const SIGN_IN_VARS = ["GITHUB_ALLOWED_USERS", "GITHUB_ALLOWED_ORGS", "ACCESS_TEAM_DOMAIN", "ACCESS_AUD"];

export const DEMO_NAMES = {
  worker: "collima-demo",
  database: "collima-demo",
  bucket: "collima-demo",
  project: "collima",
  workflow: "collima-demo-capture",
};

export function validDemoToken(token) {
  return /^vrt_[0-9a-f]{48}$/.test(token);
}

export function demoConfig(built, databaseId) {
  if (built.d1_databases?.length !== 1 || built.r2_buckets?.length !== 1 || built.workflows?.length !== 1) {
    throw new Error("The built config must have exactly one D1 database, one R2 bucket and one Workflow");
  }
  return {
    ...built,
    name: DEMO_NAMES.worker,
    d1_databases: built.d1_databases.map((database) => ({
      ...database,
      database_name: DEMO_NAMES.database,
      database_id: databaseId,
    })),
    r2_buckets: built.r2_buckets.map((bucket) => ({
      ...bucket,
      bucket_name: DEMO_NAMES.bucket,
    })),
    workflows: built.workflows.map((workflow) => ({
      ...workflow,
      name: DEMO_NAMES.workflow,
    })),
    vars: {
      ...built.vars,
      PUBLIC_URL: "",
      DEMO_PROJECT_ID: DEMO_NAMES.project,
      ...Object.fromEntries(SIGN_IN_VARS.map((key) => [key, ""])),
    },
  };
}

export function demoProjectSeed(tokenHash, createdAt) {
  return {
    sql: `INSERT INTO projects (id, name, repo, default_branch, token_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, repo = excluded.repo,
        default_branch = excluded.default_branch, token_hash = excluded.token_hash`,
    params: [DEMO_NAMES.project, DEMO_NAMES.project, "nissy-dev/collima", "main", tokenHash, createdAt],
  };
}

function required(env, name) {
  if (!env[name]) throw new Error(`${name} is not set`);
  return env[name];
}

function run(command, args, { env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", ...env },
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
      process.stdout.write(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(output);
      else reject(new Error(`${command} ${args[0]} exited with ${code}`));
    });
  });
}

function deployedUrl(output) {
  const url = output.match(/https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.workers\.dev/)?.[0];
  if (!url) throw new Error("wrangler deploy did not print the Worker URL");
  return url;
}

export async function ensureDemoResources(cf) {
  const existingDatabase = await cf.findDatabase(DEMO_NAMES.database);
  const databaseId = existingDatabase ?? (await cf.createDatabase(DEMO_NAMES.database));
  if (!(await cf.bucketExists(DEMO_NAMES.bucket))) await cf.createBucket(DEMO_NAMES.bucket);
  return databaseId;
}

export async function deployDemo(env = process.env) {
  const token = required(env, "DEMO_VRT_TOKEN");
  if (!validDemoToken(token))
    throw new Error("DEMO_VRT_TOKEN must be a project upload token (vrt_ + 48 hex digits)");
  const cf = cloudflareClient({
    token: required(env, "CLOUDFLARE_API_TOKEN"),
    accountId: required(env, "CLOUDFLARE_ACCOUNT_ID"),
  });

  await run("pnpm", ["build"]);
  await run("pnpm", ["build-storybook"]);
  const databaseId = await ensureDemoResources(cf);
  const built = JSON.parse(await readFile(BUILT_CONFIG, "utf8"));
  await writeFile(DEMO_CONFIG, JSON.stringify(demoConfig(built, databaseId)));
  await run("pnpm", [
    "exec",
    "wrangler",
    "d1",
    "migrations",
    "apply",
    DEMO_NAMES.database,
    "--remote",
    "--config",
    DEMO_CONFIG,
  ]);
  const seed = demoProjectSeed(createHash("sha256").update(token).digest("hex"), Date.now());
  await cf.query(databaseId, seed.sql, seed.params);
  const deployOutput = await run("pnpm", ["exec", "wrangler", "deploy", "--config", DEMO_CONFIG]);
  const url = deployedUrl(deployOutput);
  const upload = (branch, extraEnv = {}) =>
    run(
      "node",
      [
        "cli/vrt.mjs",
        "upload",
        "storybook-static",
        "--branch",
        branch,
        "--viewports",
        "375,1280",
        "--exit-zero-on-changes",
      ],
      { env: { VRT_URL: url, VRT_TOKEN: token, ...extraEnv } },
    );
  await upload("main");
  await run("pnpm", ["build-storybook"], { env: { VITE_DEMO_DIFF: "true" } });
  await upload("demo-diff", {
    ACTIONS_ID_TOKEN_REQUEST_URL: "",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "",
  });
  console.log(`Demo deployed to ${url}`);
  return url;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  deployDemo().catch((error) => {
    console.error(`Demo deployment failed: ${error.message}`);
    process.exit(1);
  });
}
