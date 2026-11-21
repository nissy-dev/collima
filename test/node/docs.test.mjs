import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ROOT = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), "utf8");

const KINDS = {
  adr: {
    sections: ["Context", "Decision", "Alternatives", "Consequences", "Enforced by"],
    statuses: /^(Proposed|Accepted|Rejected|Superseded by \d{4})$/,
    checks: "Enforced by",
  },
  design: {
    sections: ["Problem", "Features", "States", "Not doing", "Security", "Limits and cost", "Verification"],
    statuses: /^(Draft|Accepted|Implemented|Rejected|Superseded by \d{4})$/,
    checks: "Verification",
  },
};

const records = Object.entries(KINDS).flatMap(([kind, rules]) =>
  readdirSync(new URL(`docs/${kind}/`, ROOT))
    .filter((name) => name.endsWith(".md") && !name.startsWith("0000-"))
    .map((name) => ({
      kind,
      rules,
      name,
      path: `docs/${kind}/${name}`,
      text: read(`docs/${kind}/${name}`),
    })),
);

function sectionsOf(text) {
  return Object.fromEntries(
    text
      .split(/^## /m)
      .slice(1)
      .map((part) => {
        const [title, ...body] = part.split("\n");
        return [title.trim(), body.join("\n").trim()];
      }),
  );
}

const pathsIn = (text) =>
  [...text.matchAll(/`([\w./-]+\/[\w.-]+|[\w-]+\.(?:ts|mjs|json|jsonc|yaml|toml|md))`/g)].map((m) => m[1]);

describe("design docs and ADRs", () => {
  it("has records to check", () => {
    expect(records.filter((r) => r.kind === "adr").length).toBeGreaterThan(0);
  });

  it.each(records.map((r) => [r.path, r]))(
    "%s has a numbered title, a status and a date",
    (_path, record) => {
      const number = record.name.slice(0, 4);
      expect(record.name).toMatch(/^\d{4}-[a-z0-9-]+\.md$/);
      expect(record.text).toMatch(new RegExp(`^# ${number}\\. \\S`));
      expect(record.text.match(/^- Status: (.+)$/m)?.[1]).toMatch(record.rules.statuses);
      expect(record.text).toMatch(/^- Date: \d{4}-\d{2}-\d{2}$/m);
    },
  );

  it.each(records.map((r) => [r.path, r]))("%s has the required sections in order", (_path, record) => {
    expect(Object.keys(sectionsOf(record.text))).toEqual(record.rules.sections);
  });

  it.each(records.map((r) => [r.path, r]))(
    "%s names the checks that hold the code to it",
    (_path, record) => {
      const checks = sectionsOf(record.text)[record.rules.checks] ?? "";
      if (/^Not enforceable: \S/m.test(checks)) return;
      expect(pathsIn(checks).length, `list the checks under "${record.rules.checks}"`).toBeGreaterThan(0);
    },
  );

  it.each(records.map((r) => [r.path, r]))("%s names only files that exist", (_path, record) => {
    const missing = pathsIn(record.text).filter(
      (path) => path.includes("/") && !path.includes("<") && !existsSync(new URL(path, ROOT)),
    );
    expect(missing).toEqual([]);
  });

  it("numbers the records of each kind 1, 2, 3, … without gaps", () => {
    for (const kind of Object.keys(KINDS)) {
      const numbers = records.filter((r) => r.kind === kind).map((r) => Number(r.name.slice(0, 4)));
      expect(numbers.sort((a, b) => a - b)).toEqual(numbers.map((_n, i) => i + 1));
    }
  });

  it("lists every record in docs/README.md", () => {
    const index = read("docs/README.md");
    expect(records.filter((r) => !index.includes(`](${r.kind}/${r.name})`)).map((r) => r.path)).toEqual([]);
  });
});

const skills = readdirSync(new URL(".agents/skills/", ROOT)).map((name) => ({
  name,
  text: read(`.agents/skills/${name}/SKILL.md`),
}));
const scripts = Object.keys(JSON.parse(read("package.json")).scripts);

describe("agent skills", () => {
  it.each(skills.map((s) => [s.name, s]))(
    "%s has a name matching its folder and a description",
    (name, skill) => {
      const frontmatter = skill.text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
      expect(frontmatter).toMatch(new RegExp(`^name: ${name}$`, "m"));
      expect(frontmatter.match(/^description: (.+)$/m)?.[1]?.length ?? 0).toBeGreaterThan(40);
    },
  );

  it.each(skills.map((s) => [s.name, s]))(
    "%s names only files, skills and scripts that exist",
    (_name, skill) => {
      const files = pathsIn(skill.text).filter((path) => path.includes("/") && !/[<*]/.test(path));
      expect(files.filter((path) => !existsSync(new URL(path, ROOT)))).toEqual([]);
      const named = [...skill.text.matchAll(/`((?:collima|vrt)-[a-z-]+)`/g)].map((m) => m[1]);
      expect(named.filter((other) => !skills.some((s) => s.name === other))).toEqual([]);
      const run = [...skill.text.matchAll(/\bpnpm ([a-z][\w-]*(?::[\w-]+)*)/g)].map((m) => m[1]);
      const builtins = ["exec", "view", "audit", "install", "wrangler", "add"];
      expect(run.filter((script) => !scripts.includes(script) && !builtins.includes(script))).toEqual([]);
    },
  );

  it("are reachable from Claude Code and Cursor", () => {
    for (const dir of [".claude/skills", ".cursor/skills"]) {
      expect(existsSync(new URL(`${dir}/collima-develop/SKILL.md`, ROOT)), dir).toBe(true);
    }
  });
});
