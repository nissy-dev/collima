import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { wranglerDeployArgs } from "../../scripts/deploy.mjs";
import { templateRevision } from "../../scripts/template-revision.mjs";

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_TERMINAL_PROMPT: "0",
  // A signing agent in the developer's global config would wait for a prompt nobody answers.
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "commit.gpgsign",
  GIT_CONFIG_VALUE_0: "false",
};

const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: gitEnv });
}

function repo(message) {
  const cwd = mkdtempSync(join(tmpdir(), "collima-template-"));
  dirs.push(cwd);
  git(cwd, ["init", "-b", "main"]);
  git(cwd, ["commit", "--allow-empty", "-m", message]);
  return cwd;
}

describe("template revision", () => {
  it("records the template commit a deployment contains", () => {
    const template = repo("template");
    const first = git(template, ["rev-parse", "HEAD"]).trim();
    const deployment = repo("deployment");
    git(deployment, ["remote", "add", "template", template]);
    git(deployment, ["fetch", "--quiet", "template"]);
    git(deployment, ["merge", "--allow-unrelated-histories", "template/main", "-m", "take the template"]);
    git(deployment, ["commit", "--allow-empty", "-m", "deployment settings"]);

    expect(templateRevision(deployment, template)).toBe(first);

    git(template, ["commit", "--allow-empty", "-m", "fix"]);
    const fix = git(template, ["rev-parse", "HEAD"]).trim();
    expect(templateRevision(deployment, template)).toBe(first);
    expect(templateRevision(template, template)).toBe(fix);
  });

  it("records the commit a shallow clone contains", () => {
    const template = repo("template");
    git(template, ["commit", "--allow-empty", "-m", "second"]);
    const parent = mkdtempSync(join(tmpdir(), "collima-template-"));
    dirs.push(parent);
    const deployment = join(parent, "deployment");
    git(parent, ["clone", "--quiet", "--depth", "1", `file://${template}`, deployment]);
    expect(git(deployment, ["rev-parse", "--is-shallow-repository"]).trim()).toBe("true");
    const tip = git(template, ["rev-parse", "HEAD"]).trim();
    git(template, ["commit", "--allow-empty", "-m", "later fix"]);
    expect(templateRevision(deployment, template)).toBe(tip);
  });

  it("records nothing when the histories do not meet", () => {
    expect(templateRevision(repo("deployment"), repo("template"))).toBe("");
    expect(templateRevision(join(tmpdir(), "not-a-repository"))).toBe("");
  });

  it("passes the recorded commit to wrangler and omits an empty one", () => {
    const sha = "a".repeat(40);
    expect(wranglerDeployArgs(sha, ["--dry-run"])).toEqual([
      "deploy",
      "--dry-run",
      "--var",
      `TEMPLATE_REVISION:${sha}`,
    ]);
    expect(wranglerDeployArgs("")).toEqual(["deploy"]);
    expect(wranglerDeployArgs("not-a-commit")).toEqual(["deploy"]);
  });
});
