#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { apiClient, assertBuildPassed, assertBuildsOnProject, checkScreenshot } from "./checks.mjs";
import { cloudflareClient, emptyAndDeleteBucket } from "./cloudflare.mjs";
import { e2eConfig } from "./config.mjs";
import { e2eNames, isE2eName, newRunId } from "./names.mjs";
import { e2eSessionCookie } from "./session.mjs";

const BUILT_CONFIG = "dist/collima/wrangler.json";
const UPLOADER = { sub: "github:e2e", name: "e2e", provider: "github" };

function run(command, args, { env = {}, allowFailure = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", ...env },
    });
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
      process.stdout.write(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0 || allowFailure) resolve({ code, out });
      else reject(new Error(`${command} ${args[0]} exited with ${code}`));
    });
  });
}

function required(env, name) {
  if (!env[name]) throw new Error(`${name} is not set`);
  return env[name];
}

function deployedUrl(output) {
  const url = output.match(/https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.workers\.dev/)?.[0];
  if (!url) throw new Error("wrangler deploy did not print the Worker URL");
  return url;
}

async function upload(url, token, branch) {
  const { code } = await run("node", ["cli/vrt.mjs", "upload", "storybook-static", "--branch", branch], {
    env: { VRT_URL: url, VRT_TOKEN: token },
    allowFailure: true,
  });
  if (code !== 0) throw new Error(`Uploading the Storybook on ${branch} exited with ${code}`);
}

async function checkBuilds(url, cookie, projectId) {
  const api = apiClient(url, cookie);
  const project = await api("GET", `/api/projects/${projectId}`);
  assertBuildsOnProject(project, 2);
  for (const { id, branch } of project.builds) {
    const detail = await api("GET", `/api/builds/${id}`);
    assertBuildPassed(detail, branch);
    const bytes = await checkScreenshot(url, cookie, id, detail.snapshots[0].id);
    console.log(`${branch}: ${detail.counts.total} snapshots, first screenshot ${bytes} bytes`);
  }
}

async function deployThrowaway(cf, names, created) {
  created.databaseId = await cf.createDatabase(names.database);
  await cf.createBucket(names.bucket);
  created.bucket = true;
  const configPath = `dist/collima/wrangler.e2e-${names.id}.json`;
  const built = JSON.parse(await readFile(BUILT_CONFIG, "utf8"));
  await writeFile(configPath, JSON.stringify(e2eConfig(built, names, created.databaseId)));
  await run("pnpm", [
    "exec",
    "wrangler",
    "d1",
    "migrations",
    "apply",
    names.database,
    "--remote",
    "--config",
    configPath,
  ]);
  const deploy = await run("pnpm", ["exec", "wrangler", "deploy", "--config", configPath]);
  created.worker = true;
  return deployedUrl(deploy.out);
}

async function exercise(cf, names, created) {
  await run("pnpm", ["build"]);
  await run("pnpm", ["build-storybook"]);
  const url = await deployThrowaway(cf, names, created);
  const signingKey = randomBytes(32).toString("hex");
  await cf.query(
    created.databaseId,
    `INSERT OR REPLACE INTO settings (key, value) VALUES ('signing_key', '${signingKey}')`,
  );
  const cookie = await e2eSessionCookie(signingKey, UPLOADER);
  const { token } = await apiClient(url, cookie)("POST", "/api/projects", { id: names.project, name: "E2E" });
  await upload(url, token, "main");
  await upload(url, token, "e2e-branch");
  await checkBuilds(url, cookie, names.project);
}

async function teardown(cf, names, created) {
  const failed = [];
  const attempt = async (label, action) => {
    try {
      await action();
    } catch (err) {
      failed.push(label);
      console.error(`Could not delete ${label}: ${err.message}`);
    }
  };
  if (!isE2eName(names.worker)) throw new Error(`Refusing to delete ${names.worker}`);
  if (created.worker) await attempt(`Worker ${names.worker}`, () => cf.deleteWorker(names.worker));
  if (created.databaseId) {
    await attempt(`D1 ${names.database}`, () => cf.deleteDatabase(created.databaseId));
  }
  if (created.bucket) await attempt(`R2 ${names.bucket}`, () => emptyAndDeleteBucket(cf, names.bucket));
  return failed;
}

export async function runE2e(env = process.env) {
  const cf = cloudflareClient({
    token: required(env, "CLOUDFLARE_API_TOKEN"),
    accountId: required(env, "CLOUDFLARE_ACCOUNT_ID"),
  });
  const names = e2eNames(newRunId());
  const created = { worker: false, bucket: false, databaseId: null };
  console.log(`E2E run ${names.id}: Worker, D1 and R2 named ${names.worker}`);
  let failure = null;
  try {
    await exercise(cf, names, created);
  } catch (err) {
    failure = err;
  }
  const leftovers = await teardown(cf, names, created);
  if (failure) throw failure;
  if (leftovers.length) throw new Error(`Not deleted: ${leftovers.join(", ")}`);
  console.log(`E2E passed. Deleted everything named ${names.worker}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runE2e().catch((err) => {
    console.error(`E2E failed: ${err.message}`);
    process.exit(1);
  });
}
