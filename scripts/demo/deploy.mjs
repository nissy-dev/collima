#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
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
  workflow: "collima-demo-capture",
};

/** Listed in DEMO_PROJECT_ID in this order, which is the order the demo shows them in. */
export const DEMO_PROJECTS = {
  storybook: { id: "collima", capture: "storybook" },
  vitest: { id: "collima-vitest", capture: "images" },
};

const SCREENSHOT_DIR = "demo-screenshots";

export function validDemoToken(token) {
  return /^vrt_[0-9a-f]{48}$/.test(token);
}

/** The Vitest project's token lives only for one deploy: only its hash is stored, and the next run replaces it. */
export function newUploadToken() {
  return `vrt_${randomBytes(24).toString("hex")}`;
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
      DEMO_PROJECT_ID: Object.values(DEMO_PROJECTS)
        .map((project) => project.id)
        .join(","),
      ...Object.fromEntries(SIGN_IN_VARS.map((key) => [key, ""])),
    },
  };
}

export function demoProjectSeed(project, tokenHash, createdAt) {
  return {
    sql: `INSERT INTO projects (id, name, repo, default_branch, token_hash, capture, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, repo = excluded.repo,
        default_branch = excluded.default_branch, token_hash = excluded.token_hash`,
    params: [project.id, project.id, "nissy-dev/collima", "main", tokenHash, project.capture, createdAt],
  };
}

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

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
  const vitestToken = newUploadToken();
  for (const [project, projectToken] of [
    [DEMO_PROJECTS.storybook, token],
    [DEMO_PROJECTS.vitest, vitestToken],
  ]) {
    const seed = demoProjectSeed(project, sha256(projectToken), Date.now());
    await cf.query(databaseId, seed.sql, seed.params);
  }
  const deployOutput = await run("pnpm", ["exec", "wrangler", "deploy", "--config", DEMO_CONFIG]);
  const url = deployedUrl(deployOutput);
  await uploadStorybooks(url, token);
  await uploadVitestScreenshots(url, vitestToken);
  console.log(`Demo deployed to ${url}`);
  return url;
}

async function uploadStorybooks(url, token) {
  const upload = (branch) =>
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
      { env: { VRT_URL: url, VRT_TOKEN: token } },
    );
  await upload("main");
  await run("pnpm", ["build-storybook"], { env: { VITE_DEMO_DIFF: "true" } });
  await upload("demo-diff");
}

async function uploadVitestScreenshots(url, token) {
  const uploadImages = async (branch) => {
    await run("pnpm", ["demo:screenshots"], { env: { VITE_DEMO_DIFF: String(branch === "demo-diff") } });
    await run(
      "node",
      ["cli/vrt.mjs", "upload-images", SCREENSHOT_DIR, "--branch", branch, "--exit-zero-on-changes"],
      {
        env: { VRT_URL: url, VRT_TOKEN: token },
      },
    );
  };
  await uploadImages("main");
  await uploadImages("demo-diff");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  deployDemo().catch((error) => {
    console.error(`Demo deployment failed: ${error.message}`);
    process.exit(1);
  });
}
