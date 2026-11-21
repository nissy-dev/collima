#!/usr/bin/env node
// No dependencies. Requires Node.js 20+.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { parseArgs } from "node:util";

const HELP = `Usage: vrt upload <storybook-dir> [options]

Options (each falls back to the environment variable in brackets):
  --url <url>            URL of your collima deployment            [VRT_URL]
  --token <token>        Project upload token                          [VRT_TOKEN]
  --branch <name>        Branch being tested        (default: detected from CI or git)
  --commit <sha>         Commit being tested        (default: detected from CI or git)
  --pr <number>          Pull request number        (default: detected from GitHub Actions)
  --base-branch <name>   Branch to take baselines from (default: PR target, else project default)
  --viewports <list>     Comma-separated widths in px, e.g. 375,1280  (default: 1280)
  --no-wait              Exit as soon as the upload finishes
  --exit-zero-on-changes Exit 0 even when changes need review
  -h, --help             Show this help

Behind Cloudflare Access, set CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET (service token).

Exit codes: 0 no changes (or accepted), 1 changes need review or were rejected, 2 build failed.`;

function fail(message) {
  console.error(`vrt: ${message}`);
  process.exit(2);
}

function git(...args) {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function detectGit() {
  const env = process.env;
  let event = {};
  if (env.GITHUB_EVENT_PATH) {
    try {
      event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    } catch {}
  }
  const pr = event.pull_request;
  return {
    // On pull_request events GITHUB_SHA is a throwaway merge commit; statuses must go on the head.
    commit: pr?.head?.sha || env.GITHUB_SHA || git("rev-parse", "HEAD"),
    branch: env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME || git("rev-parse", "--abbrev-ref", "HEAD"),
    pr: pr?.number,
    baseBranch: env.GITHUB_BASE_REF || undefined,
    message: pr?.title || event.head_commit?.message || git("log", "-1", "--pretty=%s"),
  };
}

async function listFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out.push(join(entry.parentPath, entry.name));
  }
  return out;
}

async function readOptions() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      url: { type: "string" },
      token: { type: "string" },
      branch: { type: "string" },
      commit: { type: "string" },
      pr: { type: "string" },
      "base-branch": { type: "string" },
      viewports: { type: "string" },
      "no-wait": { type: "boolean" },
      "exit-zero-on-changes": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help || positionals.length === 0) {
    console.log(HELP);
    process.exit(values.help ? 0 : 2);
  }
  const [command, dir = "storybook-static"] = positionals;
  if (command !== "upload") fail(`Unknown command "${command}". Run vrt --help.`);

  const url = (values.url || process.env.VRT_URL || "").replace(/\/$/, "");
  const token = values.token || process.env.VRT_TOKEN;
  if (!url) fail("Missing deployment URL. Pass --url or set VRT_URL.");
  if (!token) fail("Missing project token. Pass --token or set VRT_TOKEN.");
  if (!(await stat(dir).catch(() => null))?.isDirectory()) {
    fail(`"${dir}" is not a directory. Build your Storybook first (storybook build).`);
  }
  return {
    url,
    token,
    dir,
    wait: !values["no-wait"],
    exitZeroOnChanges: Boolean(values["exit-zero-on-changes"]),
    meta: buildMeta(values),
  };
}

function buildMeta(values) {
  const detected = detectGit();
  const branch = values.branch || detected.branch;
  const commit = values.commit || detected.commit;
  if (!branch || !commit) fail("Could not detect the branch and commit. Pass --branch and --commit.");
  return {
    branch,
    commit,
    message: detected.message,
    pr: values.pr ? Number(values.pr) : detected.pr,
    baseBranch: values["base-branch"] || detected.baseBranch,
    viewports: values.viewports ? values.viewports.split(",").map((v) => Number(v.trim())) : undefined,
  };
}

function requestHeaders(token) {
  const headers = { authorization: `Bearer ${token}` };
  if (process.env.CF_ACCESS_CLIENT_ID && process.env.CF_ACCESS_CLIENT_SECRET) {
    headers["CF-Access-Client-Id"] = process.env.CF_ACCESS_CLIENT_ID;
    headers["CF-Access-Client-Secret"] = process.env.CF_ACCESS_CLIENT_SECRET;
  }
  return headers;
}

async function attempt(url, path, init) {
  try {
    const res = await fetch(`${url}/api/ci${path}`, init);
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: `Unexpected response (HTTP ${res.status}). Is ${url} a collima deployment?` };
    }
    if (res.ok) return { data };
    return {
      error: new Error(data.error || `HTTP ${res.status}`),
      retry: res.status >= 500 || res.status === 429,
    };
  } catch (error) {
    return { error, retry: true };
  }
}

function createClient(url, token) {
  const headers = requestHeaders(token);
  return async (method, path, body, raw = false) => {
    const init = { method, headers, body };
    if (!raw && body !== undefined) {
      init.headers = { ...headers, "content-type": "application/json" };
      init.body = JSON.stringify(body);
    }
    let last = await attempt(url, path, init);
    for (let n = 1; n < 4 && last.retry; n++) {
      await new Promise((r) => setTimeout(r, 500 * 2 ** n));
      last = await attempt(url, path, init);
    }
    if (last.error) throw last.error;
    return last.data;
  };
}

async function describeFiles(dir) {
  const files = [];
  const byHash = new Map();
  for (const path of await listFiles(dir)) {
    const bytes = await readFile(path);
    const hash = createHash("sha256").update(bytes).digest("hex");
    files.push({ path: relative(dir, path).split(sep).join("/"), hash, size: bytes.length });
    byHash.set(hash, path);
  }
  return { files, byHash };
}

function provenanceAudience(origin, meta, files) {
  const canonicalOrigin = new URL(origin).origin;
  const sorted = files.map(({ path, hash }) => [path, hash]).sort(([a], [b]) => (a < b ? -1 : 1));
  const declaration = [
    canonicalOrigin,
    meta.branch,
    meta.commit,
    meta.message ?? null,
    meta.pr ?? null,
    meta.baseBranch ?? null,
    meta.viewports ?? [1280],
    sorted,
  ];
  const digest = createHash("sha256").update(JSON.stringify(declaration)).digest("hex");
  return `collima:${canonicalOrigin}:${digest}`;
}

async function githubCiProvenance(origin, meta, files) {
  const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!requestUrl || !requestToken) return undefined;
  const url = new URL(requestUrl);
  url.searchParams.set("audience", provenanceAudience(origin, meta, files));
  const response = await fetch(url, { headers: { authorization: `Bearer ${requestToken}` } });
  if (!response.ok) throw new Error(`GitHub OIDC token request failed (HTTP ${response.status})`);
  const body = await response.json();
  if (typeof body.value !== "string" || !body.value) throw new Error("GitHub OIDC response was invalid");
  return body.value;
}

async function waitForResult(call, build, exitZeroOnChanges) {
  const started = Date.now();
  let last = "";
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    const state = await call("GET", `/builds/${build.id}`);
    if (state.status !== last) console.log(`Status: ${state.status}`);
    last = state.status;
    if (!["uploading", "capturing", "comparing"].includes(state.status))
      return report(state, exitZeroOnChanges);
    if (Date.now() - started > 30 * 60_000) fail("Timed out after 30 minutes waiting for the build.");
  }
}

function report(state, exitZeroOnChanges) {
  const c = state.counts;
  console.log(
    `${c.total} snapshots: ${c.changed} changed, ${c.new} new, ${c.removed} removed, ${c.error} errors`,
  );
  if (state.status === "failed") fail(state.error || "The build failed.");
  if (state.status === "passed" || state.status === "accepted") return;
  console.log(`Changes need review: ${state.url}`);
  process.exit(exitZeroOnChanges ? 0 : 1);
}

async function main() {
  const options = await readOptions();
  const call = createClient(options.url, options.token);

  const { files, byHash } = await describeFiles(options.dir);
  console.log(`Found ${files.length} files in ${options.dir}`);

  const provenance = await githubCiProvenance(options.url, options.meta, files);
  const build = await call("POST", "/builds", { ...options.meta, files, provenance });
  console.log(`Build #${build.number}: uploading ${build.missing.length} new files`);

  const queue = [...build.missing];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let hash = queue.shift(); hash; hash = queue.shift()) {
        await call("PUT", `/builds/${build.id}/files/${hash}`, await readFile(byHash.get(hash)), true);
      }
    }),
  );
  await call("POST", `/builds/${build.id}/finalize`);
  console.log(`Review: ${build.url}`);
  if (options.wait) await waitForResult(call, build, options.exitZeroOnChanges);
}

main().catch((err) => fail(err?.message || String(err)));
