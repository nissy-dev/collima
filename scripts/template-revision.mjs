import { execFileSync } from "node:child_process";

export const TEMPLATE_GIT_URL = "https://github.com/nissy-dev/collima.git";
const SHA = /^[0-9a-f]{40}$/;

export function templateRevision(cwd, upstreamUrl = TEMPLATE_GIT_URL) {
  if (git(cwd, ["rev-parse", "--is-inside-work-tree"]) === null) return "";
  if (git(cwd, ["rev-parse", "--is-shallow-repository"])?.trim() === "true") {
    git(cwd, ["fetch", "--quiet", "--unshallow"]);
  }
  if (git(cwd, ["fetch", "--quiet", "--no-tags", upstreamUrl, "main"]) === null) return "";
  const sha = git(cwd, ["merge-base", "HEAD", "FETCH_HEAD"])?.trim() ?? "";
  return SHA.test(sha) ? sha : "";
}

function git(cwd, args) {
  try {
    return execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return null;
  }
}
