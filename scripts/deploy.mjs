import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { templateRevision } from "./template-revision.mjs";

const SHA = /^[0-9a-f]{40}$/;

export function wranglerDeployArgs(revision, extra = []) {
  const args = ["deploy", ...extra];
  if (SHA.test(revision)) args.push("--var", `TEMPLATE_REVISION:${revision}`);
  return args;
}

function deploy() {
  const revision = templateRevision(process.cwd());
  const result = spawnSync(
    "pnpm",
    ["exec", "wrangler", ...wranglerDeployArgs(revision, process.argv.slice(2))],
    {
      stdio: "inherit",
    },
  );
  process.exit(result.status ?? 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) deploy();
