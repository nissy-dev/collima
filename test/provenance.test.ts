import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ciProvenanceAudience, verifyCiProvenance } from "../src/worker/ci-provenance";
import type { Env, ProjectRow } from "../src/worker/env";
import { call, createProject, createTestEnv, describeFiles, login, storybook, type TestEnv } from "./helpers";

const ISSUER = "https://token.actions.githubusercontent.com";
const ORIGIN = "https://vrt.test";
const declaration = {
  branch: "main",
  commit: "0123456789abcdef0123456789abcdef01234567",
  message: "Build Storybook",
  pr: 12,
  baseBranch: "main",
  viewports: [375, 1280],
  files: [
    { path: "iframe.html", hash: "b".repeat(64) },
    { path: "index.json", hash: "a".repeat(64) },
  ],
};
const project = { repo: "acme/app" } as ProjectRow;

let privateKey: CryptoKey;
let publicJwk: Awaited<ReturnType<typeof exportJWK>>;
let t: TestEnv;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  publicJwk = await exportJWK(pair.publicKey);
  t = await createTestEnv();
});
afterAll(() => t.dispose());

afterEach(() => vi.unstubAllGlobals());

function githubJwks(pull?: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.includes("/.well-known/jwks")
        ? Response.json({ keys: [{ ...publicJwk, kid: "test", use: "sig", alg: "RS256" }] })
        : pull
          ? Response.json(pull)
          : Response.json({}, { status: 404 }),
    ),
  );
}

async function token(
  audience: string,
  repository = "acme/app",
  ref = "refs/heads/main",
  sha = declaration.commit,
  eventName = "push",
) {
  return new SignJWT({ repository, ref, sha, event_name: eventName })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setIssuer(ISSUER)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
}

describe("GitHub Actions CI provenance", () => {
  it("binds every upload field and the sorted file manifest into the audience", async () => {
    const audience = await ciProvenanceAudience(ORIGIN, declaration);
    expect(audience).toMatch(new RegExp(`^collima:${ORIGIN}:[0-9a-f]{64}$`));
    expect(
      await ciProvenanceAudience(`${ORIGIN}/path`, {
        ...declaration,
        files: [...declaration.files].reverse(),
      }),
    ).toBe(audience);
    expect(await ciProvenanceAudience("https://VRT.TEST:443", declaration)).toBe(audience);
    expect(
      await ciProvenanceAudience(ORIGIN, { ...declaration, commit: "aaaaaaaaaaaaaaaaaaaaaaaa" }),
    ).not.toBe(audience);
    expect(
      await ciProvenanceAudience(ORIGIN, {
        ...declaration,
        files: [{ ...declaration.files[0]!, hash: "c".repeat(64) }, declaration.files[1]!],
      }),
    ).not.toBe(audience);
  });

  it("accepts a signed assertion for the configured repository and exact audience", async () => {
    githubJwks();
    const push = { ...declaration, pr: undefined, baseBranch: undefined };
    const pushAudience = await ciProvenanceAudience(ORIGIN, push);
    expect(await verifyCiProvenance({} as Env, await token(pushAudience), project, pushAudience, push)).toBe(
      true,
    );
  });

  it("authenticates the pull request lookup with the GitHub token", async () => {
    githubJwks({
      head: { ref: declaration.branch, sha: declaration.commit, repo: { full_name: project.repo } },
      base: { ref: declaration.baseBranch },
    });
    const audience = await ciProvenanceAudience(ORIGIN, declaration);
    const jwt = await token(audience, "acme/app", "refs/pull/12/merge", "f".repeat(40), "pull_request");
    await verifyCiProvenance({ GITHUB_TOKEN: "ghp_test" } as Env, jwt, project, audience, declaration);
    expect(fetch).toHaveBeenCalledWith(
      "https://api.github.com/repos/acme/app/pulls/12",
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: "Bearer ghp_test" }),
      }),
    );
  });

  it("binds pull request uploads to the GitHub pull ref and head commit", async () => {
    githubJwks({
      head: {
        ref: declaration.branch,
        sha: declaration.commit,
        repo: { full_name: project.repo },
      },
      base: { ref: declaration.baseBranch },
    });
    const audience = await ciProvenanceAudience(ORIGIN, declaration);
    const jwt = await token(audience, "acme/app", "refs/pull/12/merge", "f".repeat(40), "pull_request");
    expect(
      await verifyCiProvenance({ GITHUB_TOKEN: "ghp_test" } as Env, jwt, project, audience, declaration),
    ).toBe(true);
    expect(await verifyCiProvenance({} as Env, jwt, project, audience, declaration)).toBe(true);
    const wrongRef = await token(audience, "acme/app", "refs/heads/main", declaration.commit, "pull_request");
    expect(
      await verifyCiProvenance({ GITHUB_TOKEN: "ghp_test" } as Env, wrongRef, project, audience, declaration),
    ).toBe(false);
    const unsafeEvent = await token(
      audience,
      "acme/app",
      "refs/pull/12/merge",
      declaration.commit,
      "pull_request_target",
    );
    expect(
      await verifyCiProvenance(
        { GITHUB_TOKEN: "ghp_test" } as Env,
        unsafeEvent,
        project,
        audience,
        declaration,
      ),
    ).toBe(false);
    githubJwks({
      head: {
        ref: declaration.branch,
        sha: declaration.commit,
        repo: { full_name: "contributor/fork" },
      },
      base: { ref: declaration.baseBranch },
    });
    expect(await verifyCiProvenance({} as Env, jwt, project, audience, declaration)).toBe(true);
  });

  it("persists trusted provenance only through the upload-token route", async () => {
    await t.reset();
    githubJwks();
    const cookie = await login(t);
    const uploadToken = await createProject(t, cookie, "trusted", { repo: "acme/app" });
    const files = await describeFiles(storybook({ "a--a": {} }));
    const body = {
      branch: "main",
      commit: "0123456789abcdef0123456789abcdef01234567",
      viewports: [1280],
      files: files.map(({ path, hash, size }) => ({ path, hash, size })),
    };
    const audience = await ciProvenanceAudience(ORIGIN, {
      ...body,
      files: files.map(({ path, hash }) => ({ path, hash })),
    });
    const response = await call(t, "/api/ci/builds", {
      method: "POST",
      token: uploadToken,
      body: { ...body, provenance: await token(audience) },
    });
    expect(response.status).toBe(200);
    const row = await t.env.DB.prepare("SELECT trusted_ci FROM builds").first<{ trusted_ci: number }>();
    expect(row?.trusted_ci).toBe(1);
  });

  it("rejects another repository, ref, commit or upload declaration", async () => {
    githubJwks();
    const push = { ...declaration, pr: undefined, baseBranch: undefined };
    const audience = await ciProvenanceAudience(ORIGIN, push);
    const verify = (jwt: string, target = project) =>
      verifyCiProvenance({} as Env, jwt, target, audience, push);
    expect(await verify(await token(audience, "evil/other"))).toBe(false);
    expect(await verify(await token(audience, "acme/app", "refs/heads/other"))).toBe(false);
    expect(await verify(await token(audience, "acme/app", "refs/heads/main", "f".repeat(40)))).toBe(false);
    expect(await verify(await token("collima:other"))).toBe(false);
    expect(await verify("not-a-jwt")).toBe(false);
    expect(await verify(await token(audience), { repo: null } as ProjectRow)).toBe(false);
  });
});
