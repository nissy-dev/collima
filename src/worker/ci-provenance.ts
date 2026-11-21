import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Env, ProjectRow } from "./env";
import { sha256Hex } from "./util";

const GITHUB_ACTIONS_ISSUER = "https://token.actions.githubusercontent.com";
const githubActionsJwks = createRemoteJWKSet(new URL(`${GITHUB_ACTIONS_ISSUER}/.well-known/jwks`));

export interface ProvenanceDeclaration {
  branch: string;
  commit: string;
  message?: string;
  pr?: number;
  baseBranch?: string;
  viewports: number[];
  files: { path: string; hash: string }[];
}

export async function ciProvenanceAudience(
  origin: string,
  declaration: ProvenanceDeclaration,
): Promise<string> {
  const canonicalOrigin = new URL(origin).origin;
  const files = declaration.files
    .map(({ path, hash }) => [path, hash] as const)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const digest = await sha256Hex(
    JSON.stringify([
      canonicalOrigin,
      declaration.branch,
      declaration.commit,
      declaration.message ?? null,
      declaration.pr ?? null,
      declaration.baseBranch ?? null,
      declaration.viewports,
      files,
    ]),
  );
  return `collima:${canonicalOrigin}:${digest}`;
}

async function verifyPullRequest(
  env: Env,
  repo: string,
  declaration: ProvenanceDeclaration,
): Promise<boolean> {
  if (!declaration.pr) return false;
  const response = await fetch(`https://api.github.com/repos/${repo}/pulls/${declaration.pr}`, {
    headers: {
      ...(env.GITHUB_TOKEN ? { authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}),
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "collima",
    },
  });
  if (!response.ok) return false;
  const pull = (await response.json()) as {
    head?: { ref?: string; sha?: string; repo?: { full_name?: string } };
    base?: { ref?: string };
  };
  return (
    pull.head?.repo?.full_name !== undefined &&
    pull.head?.ref === declaration.branch &&
    pull.head?.sha === declaration.commit &&
    (!declaration.baseBranch || pull.base?.ref === declaration.baseBranch)
  );
}

export async function verifyCiProvenance(
  env: Env,
  token: string,
  project: ProjectRow,
  audience: string,
  declaration: ProvenanceDeclaration,
): Promise<boolean> {
  if (!project.repo) return false;
  try {
    const { payload } = await jwtVerify(token, githubActionsJwks, {
      issuer: GITHUB_ACTIONS_ISSUER,
      audience,
    });
    if (payload.repository !== project.repo) return false;
    if (declaration.pr) {
      return (
        payload.event_name === "pull_request" &&
        payload.ref === `refs/pull/${declaration.pr}/merge` &&
        (await verifyPullRequest(env, project.repo, declaration))
      );
    }
    const trustedEvents = ["push", "workflow_dispatch", "schedule"];
    return (
      trustedEvents.includes(String(payload.event_name)) &&
      payload.ref === `refs/heads/${declaration.branch}` &&
      payload.sha === declaration.commit
    );
  } catch {
    return false;
  }
}
