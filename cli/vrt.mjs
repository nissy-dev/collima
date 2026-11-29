#!/usr/bin/env node
// No dependencies. Requires Node.js 20+.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { parseArgs } from "node:util";

const HELP = `Usage: vrt upload <storybook-dir> [options]
       vrt upload-images <screenshots-dir> [options]

upload sends a built Storybook, which collima captures. upload-images sends every .png under the
directory, taken by your own tests, named by its path without .png (button/primary.png is button/primary).
Each project accepts only the kind it was created for.

Options (each falls back to the environment variable in brackets):
  --url <url>            URL of your collima deployment            [VRT_URL]
  --token <token>        Project upload token                          [VRT_TOKEN]
  --branch <name>        Branch being tested        (default: detected from CI or git)
  --commit <sha>         Commit being tested        (default: detected from CI or git)
  --pr <number>          Pull request number        (default: detected from GitHub Actions)
  --base-branch <name>   Branch to take baselines from (default: PR target, else project default)
  --viewports <list>     Comma-separated widths in px, e.g. 375,1280  (default: 1280; upload only)
  --no-wait              Exit as soon as the upload finishes
  --exit-zero-on-changes Exit 0 even when changes need review
  -h, --help             Show this help

Behind Cloudflare Access, set CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET (service token).

Exit codes: 0 no changes (or accepted), 1 changes need review, were rejected or a newer build of the branch
replaced this one, 2 build failed.`;

/** Long enough for the largest file over a slow link; a stalled connection would otherwise hold CI for minutes. */
const REQUEST_TIMEOUT_MS = 120_000;
const ACCESS_HINT =
  "Behind Cloudflare Access, set CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET to a service token.";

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

/**
 * Events whose GITHUB_REF_NAME and GITHUB_SHA are the code being built. Others, such as issue_comment, run on
 * the default branch whatever they build, and would make a pull request's Storybook the baseline.
 */
const EVENTS_ON_BUILT_REF = new Set([
  "push",
  "pull_request",
  "pull_request_target",
  "merge_group",
  "workflow_dispatch",
  "schedule",
]);

function readEvent(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** GitHub lists every open pull request whose head branch or commit matches, so only the run's own counts. */
const isRunOf = (run, pr) =>
  pr.head?.sha === run.head_sha && (!run.head_repository?.id || pr.head?.repo?.id === run.head_repository.id);

function fromWorkflowRun(run = {}) {
  const pr = run.pull_requests?.find((candidate) => isRunOf(run, candidate));
  // GitHub lists no pull request for a run from a fork, so its branch name says nothing about the target.
  const known = String(run.event).startsWith("pull_request")
    ? Boolean(pr)
    : EVENTS_ON_BUILT_REF.has(run.event);
  const queued = fromQueueBranch(run.head_branch);
  return {
    commit: known ? run.head_sha : undefined,
    branch: known ? run.head_branch : undefined,
    pr: pr?.number ?? queued.pr,
    baseBranch: pr?.base?.ref ?? queued.baseBranch,
    message: run.display_title,
  };
}

/** A merge queue names its branch gh-readonly-queue/<base>/pr-<number>-<sha>; the pull request carries the reviews. */
function fromQueueBranch(branch) {
  const [, base, pr] = (branch ?? "").match(/gh-readonly-queue\/(.+)\/pr-(\d+)-[0-9a-f]+$/) ?? [];
  return { pr: pr ? Number(pr) : undefined, baseBranch: base };
}

function pullRequestOf(env, event) {
  const pr = event.pull_request;
  if (event.merge_group && !pr) return fromQueueBranch(event.merge_group.head_ref);
  return {
    pr: pr?.number,
    head: pr?.head?.sha,
    title: pr?.title,
    baseBranch: env.GITHUB_BASE_REF || undefined,
  };
}

function fromGitHub(env, event) {
  if (env.GITHUB_EVENT_NAME === "workflow_run") return fromWorkflowRun(event.workflow_run);
  const onBuiltRef = !env.GITHUB_EVENT_NAME || EVENTS_ON_BUILT_REF.has(env.GITHUB_EVENT_NAME);
  const change = pullRequestOf(env, event);
  return {
    // On pull_request events GITHUB_SHA is a throwaway merge commit; statuses must go on the head.
    commit: change.head || (onBuiltRef ? env.GITHUB_SHA : undefined),
    branch: env.GITHUB_HEAD_REF || (onBuiltRef ? env.GITHUB_REF_NAME : undefined),
    pr: change.pr,
    baseBranch: change.baseBranch,
    message: change.title || event.head_commit?.message,
  };
}

/** A detached checkout, the default of GitLab CI and Jenkins, names no branch: git prints "HEAD". */
function checkedOutBranch() {
  const branch = git("rev-parse", "--abbrev-ref", "HEAD");
  return branch === "HEAD" ? undefined : branch;
}

function detectGit() {
  const env = process.env;
  const inActions = Boolean(env.GITHUB_EVENT_NAME);
  const event = env.GITHUB_EVENT_PATH ? readEvent(env.GITHUB_EVENT_PATH) : inActions ? null : {};
  // Without the event, a pull request looks like a push of its head branch, which may be the default branch.
  const fromCi = inActions && !event ? {} : fromGitHub(env, event ?? {});
  const checkedOut = git("rev-parse", "HEAD");
  // pull_request_target checks out the base by default: its Storybook is not the pull request's.
  const wrongCheckout =
    env.GITHUB_EVENT_NAME === "pull_request_target" &&
    Boolean(checkedOut && fromCi.commit) &&
    checkedOut !== fromCi.commit;
  return {
    ...fromCi,
    wrongCheckout: wrongCheckout ? checkedOut : undefined,
    commit: fromCi.commit || checkedOut,
    branch: fromCi.branch || (inActions ? undefined : checkedOutBranch()),
    message: fromCi.message || git("log", "-1", "--pretty=%s"),
  };
}

/**
 * What a symbolic link leads to, or null with a warning when it is not uploaded. The directory may come from
 * a pull request while the upload runs with the token, so a link is followed only to what is inside the
 * directory: one to a file of the runner (/proc/self/environ, ../.env) would upload that file.
 */
async function linkTarget(path, root) {
  const real = await realpath(path).catch(() => null);
  if (!real) {
    console.warn(`vrt: skipping ${path}, a link to nothing`);
    return null;
  }
  if (real !== root.real && !real.startsWith(root.real + sep)) {
    console.warn(`vrt: skipping ${path}, a link to outside ${root.dir}`);
    return null;
  }
  return stat(real);
}

/**
 * Follows symbolic links to files and directories inside `root`, which readdir's recursive mode does not on
 * every Node. `ancestors` are the directories being listed, so that a link back to one of them ends there.
 */
async function listFiles(dir, root, ancestors = new Set()) {
  const real = await realpath(dir);
  if (ancestors.has(real)) return [];
  const inside = new Set(ancestors).add(real);
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const target = entry.isSymbolicLink() ? await linkTarget(path, root) : entry;
    if (target?.isDirectory()) out.push(...(await listFiles(path, root, inside)));
    else if (target?.isFile()) out.push(path);
  }
  return out;
}

function commandOf(positionals, values) {
  const [command, dir = COMMANDS[command]?.defaultDir] = positionals;
  const kind = COMMANDS[command];
  if (!kind) fail(`Unknown command "${command}". Run vrt --help.`);
  if (!dir) fail(`Pass the directory of your screenshots: vrt ${command} <dir>.`);
  if (command === "upload-images" && values.viewports) {
    fail("--viewports applies to Storybooks; your tests choose the size of their screenshots.");
  }
  return { kind, dir };
}

function deploymentOf(values) {
  const url = (values.url || process.env.VRT_URL || "").replace(/\/$/, "");
  const token = values.token || process.env.VRT_TOKEN;
  if (!url) fail("Missing deployment URL. Pass --url or set VRT_URL.");
  if (!token) fail("Missing project token. Pass --token or set VRT_TOKEN.");
  return { url, token };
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
  const { kind, dir } = commandOf(positionals, values);
  const { url, token } = deploymentOf(values);
  if (!(await stat(dir).catch(() => null))?.isDirectory())
    fail(`"${dir}" is not a directory. ${kind.missingHint}`);
  return {
    url,
    token,
    dir,
    kind,
    wait: !values["no-wait"],
    exitZeroOnChanges: Boolean(values["exit-zero-on-changes"]),
    meta: buildMeta(values),
  };
}

/** A value that is not a number would be sent as no pull request, and the upload would count as a push. */
function pullRequestNumber(value) {
  if (!value) return undefined;
  if (!/^[1-9]\d*$/.test(value)) fail(`--pr must be a pull request number, not "${value}".`);
  return Number(value);
}

/** The detected message describes the detected commit: another commit gets its own, or none when git lacks it. */
function messageOf(commit, detected) {
  if (detected.commit?.startsWith(commit)) return detected.message;
  return git("log", "-1", "--pretty=%s", "--end-of-options", `${commit}^{commit}`, "--") || undefined;
}

function buildMeta(values) {
  const detected = detectGit();
  const branch = values.branch || detected.branch;
  const commit = values.commit || detected.commit;
  if (detected.wrongCheckout && !values.commit) {
    fail(
      `The checked-out commit ${detected.wrongCheckout} is not the pull request's head ${commit}. Check out the ` +
        "head before building the Storybook, or pass --commit.",
    );
  }
  if (!branch || !commit) {
    fail("Could not detect the branch and commit. Pass --branch and --commit, and --pr for a pull request.");
  }
  return {
    branch,
    commit,
    message: messageOf(commit, detected),
    pr: pullRequestNumber(values.pr) ?? detected.pr,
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
    const res = await fetch(`${url}/api/ci${path}`, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      // Following a redirect would hand the Access service token to whatever host it points to.
      redirect: "manual",
    });
    if (res.status >= 300 && res.status < 400) {
      const to = res.headers.get("location") ?? "another page";
      return { error: new Error(`${url} redirected to ${to}. ${ACCESS_HINT}`), retry: false };
    }
    const text = await res.text();
    const retry = res.status >= 500 || res.status === 429;
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return {
        error: new Error(
          `Unexpected response (HTTP ${res.status}). Is ${url} a collima deployment? ${ACCESS_HINT}`,
        ),
        retry,
      };
    }
    if (res.ok) return { data };
    return { error: new Error(data.error || `HTTP ${res.status}`), retry };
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

async function describeFiles(dir, include = () => true) {
  const files = [];
  const byHash = new Map();
  for (const path of await listFiles(dir, { dir, real: await realpath(dir) })) {
    const relativePath = relative(dir, path).split(sep).join("/");
    if (!include(relativePath)) continue;
    const bytes = await readFile(path);
    const hash = createHash("sha256").update(bytes).digest("hex");
    files.push({ path: relativePath, hash, size: bytes.length });
    byHash.set(hash, path);
  }
  return { files, byHash };
}

const PNG_EXTENSION = /\.png$/i;

async function describeImages(dir) {
  const described = await describeFiles(dir, (path) => PNG_EXTENSION.test(path));
  const empty = described.files.find((file) => file.size === 0);
  if (empty) fail(`${empty.path} is an empty file. Check that the test finished writing the screenshot.`);
  return described;
}

const COMMANDS = {
  upload: {
    defaultDir: "storybook-static",
    missingHint: "Build your Storybook first (storybook build).",
    describe: (dir) => describeFiles(dir),
    declare: (files) => ({ files }),
  },
  "upload-images": {
    defaultDir: undefined,
    missingHint: "Run the tests that write your screenshots first.",
    describe: describeImages,
    declare: (files) => ({
      images: files.map(({ path, hash, size }) => ({ name: path.replace(PNG_EXTENSION, ""), hash, size })),
    }),
  },
};

async function waitForResult(call, build, exitZeroOnChanges) {
  const started = Date.now();
  let last = "";
  for (let polls = 0; ; polls++) {
    if (polls > 0) await new Promise((r) => setTimeout(r, 3000));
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
  if (state.superseded) {
    console.log(`${state.error}, whose run reports the result.`);
    process.exit(exitZeroOnChanges ? 0 : 1);
  }
  if (state.status === "failed") fail(state.error || "The build failed.");
  if (state.status === "passed" || state.status === "accepted") return;
  console.log(`Changes need review: ${state.url}`);
  process.exit(exitZeroOnChanges ? 0 : 1);
}

async function main() {
  const options = await readOptions();
  const call = createClient(options.url, options.token);

  const { files, byHash } = await options.kind.describe(options.dir);
  console.log(`Found ${files.length} files in ${options.dir}`);
  if (files.length === 0) fail(`No files to upload in ${options.dir}.`);

  const build = await call("POST", "/builds", {
    ...options.meta,
    ...options.kind.declare(files),
    uploadKey: randomUUID(),
  });
  console.log(`Build #${build.number}: uploading ${build.missing.length} new files`);

  const queue = [...build.missing];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let hash = queue.shift(); hash; hash = queue.shift()) {
        const path = byHash.get(hash);
        await call("PUT", `/builds/${build.id}/files/${hash}`, await readFile(path), true).catch((err) => {
          throw new Error(`${relative(options.dir, path).split(sep).join("/")}: ${err.message}`, {
            cause: err,
          });
        });
      }
    }),
  );
  await call("POST", `/builds/${build.id}/finalize`);
  console.log(`Review: ${build.url}`);
  if (options.wait) await waitForResult(call, build, options.exitZeroOnChanges);
}

main().catch((err) => fail(err?.message || String(err)));
