#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { chromium } from "playwright";
import { createServer } from "vite";
import { concatArgs } from "./ffmpeg.mjs";
import { createProject, recordScene, reviewChanges, showBaseline } from "./scenes.mjs";

const PORT = 5180;
const ORIGIN = `http://localhost:${PORT}`;
const VIEWPORTS = "375,1280";
const PULL_REQUEST = ["--branch", "feature/button-copy", "--pr", "12", "--base-branch", "main"];
/** Uploads from this script must not pick up a pull request from GitHub Actions, even when run inside one. */
const LOCAL_UPLOAD_ENV = {
  GITHUB_EVENT_PATH: "",
  GITHUB_HEAD_REF: "",
  GITHUB_BASE_REF: "",
};

const USAGE = `Usage: pnpm video [--output collima-demo.mp4] [--keep]

Records the README walkthrough against a fresh local deployment: create a project, upload a
Storybook from "CI" that becomes the baseline, then review the changes of a pull request.

Needs DEV_USER in .dev.vars, Chromium for Playwright (pnpm exec playwright install chromium)
and ffmpeg on PATH. --keep leaves the working directory with the clips and the local state.`;

function run(command, args, { env = {}, capture = false } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, {
      stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
      env: { ...process.env, ...env },
    });
    let output = "";
    child.stdout?.on("data", (chunk) => {
      output += chunk;
    });
    child.on("error", fail);
    child.on("close", (code) =>
      code === 0 ? done(output.trim()) : fail(new Error(`${command} ${args.join(" ")} exited with ${code}`)),
    );
  });
}

async function requireDevUser() {
  const vars = await readFile(".dev.vars", "utf8").catch(() => "");
  if (!/^DEV_USER=\S+/m.test(vars)) {
    throw new Error("Set DEV_USER in .dev.vars first: cp .dev.vars.example .dev.vars");
  }
}

async function prepare(work) {
  const state = join(work, "state");
  const quiet = { env: { CI: "true" }, capture: true };
  console.log("Preparing an empty local database and building the Storybooks…");
  await run(
    "pnpm",
    ["exec", "wrangler", "d1", "migrations", "apply", "DB", "--local", "--persist-to", state],
    quiet,
  );
  await run("pnpm", ["build-storybook", "--quiet", "-o", join(work, "storybook-main")], quiet);
  await run("pnpm", ["build-storybook", "--quiet", "-o", join(work, "storybook-pr")], {
    ...quiet,
    env: { ...quiet.env, VITE_DEMO_DIFF: "true" },
  });
  return state;
}

async function startServer(state) {
  const server = await createServer({
    configFile: false,
    clearScreen: false,
    logLevel: "warn",
    plugins: [react(), cloudflare({ persistState: { path: state } })],
    server: { port: PORT, strictPort: true },
  });
  await server.listen();
  return server;
}

async function upload(storybook, token, args) {
  const commit = await run("git", ["rev-parse", "HEAD"], { capture: true });
  await run(
    "node",
    [
      "cli/vrt.mjs",
      "upload",
      storybook,
      "--url",
      ORIGIN,
      "--token",
      token,
      "--commit",
      commit,
      "--viewports",
      VIEWPORTS,
      "--exit-zero-on-changes",
      ...args,
    ],
    { env: LOCAL_UPLOAD_ENV },
  );
}

async function duration(path) {
  const seconds = await run(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
    { capture: true },
  );
  return Number(seconds);
}

async function recordWalkthrough(work) {
  const browser = await chromium.launch();
  const scene = (name, fn) => recordScene(browser, { origin: ORIGIN, dir: join(work, name) }, fn);
  try {
    const created = await scene("1-create", createProject);
    const token = created.result;
    await upload(join(work, "storybook-main"), token, ["--branch", "main"]);
    const baseline = await scene("2-baseline", showBaseline);
    await upload(join(work, "storybook-pr"), token, PULL_REQUEST);
    const review = await scene("3-review", reviewChanges);
    return Promise.all([created, baseline, review].map(({ video }) => video.path()));
  } finally {
    await browser.close();
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      output: { type: "string", default: "collima-demo.mp4" },
      keep: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) return console.log(USAGE);
  await requireDevUser();
  const work = await mkdtemp(join(tmpdir(), "collima-video-"));
  console.log(`Working in ${work}`);
  const server = await startServer(await prepare(work));
  try {
    const paths = await recordWalkthrough(work);
    const clips = await Promise.all(paths.map(async (path) => ({ path, duration: await duration(path) })));
    const output = resolve(values.output);
    await run("ffmpeg", concatArgs(clips, output));
    console.log(`Video written to ${output}`);
  } finally {
    await server.close();
    if (!values.keep) await rm(work, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`Recording failed: ${error.message}`);
  process.exit(1);
});
