import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { call, cookieFrom, createTestEnv, type Json, type TestEnv } from "./helpers";

let t: TestEnv;

beforeAll(async () => {
  t = await createTestEnv();
});
afterAll(() => t.dispose());
beforeEach(() => t.reset());
afterEach(() => {
  vi.unstubAllGlobals();
});

const me = async (init: Parameters<typeof call>[2]) =>
  ((await (await call(t, "/api/me", init)).json()) as Json).identity;

describe("GitHub sign-in", () => {
  let github: { login: string; orgs: Record<string, string>; accessToken: string | undefined };
  let exchanged: Json[];

  beforeEach(() => {
    t.env.GITHUB_CLIENT_ID = "client-id";
    t.env.GITHUB_CLIENT_SECRET = "client-secret";
    github = { login: "Octocat", orgs: {}, accessToken: "gho_test" };
    exchanged = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        if (url === "https://github.com/login/oauth/access_token") {
          exchanged.push(JSON.parse(init.body as string));
          return Response.json({ access_token: github.accessToken });
        }
        if (new Headers(init.headers).get("authorization") !== "Bearer gho_test") {
          return new Response("Unauthorized", { status: 401 });
        }
        if (url === "https://api.github.com/user") return Response.json({ login: github.login });
        const org = url.match(/^https:\/\/api\.github\.com\/user\/memberships\/orgs\/(.+)$/)?.[1];
        if (org && github.orgs[org]) return Response.json({ state: github.orgs[org] });
        return new Response("Not found", { status: 404 });
      }),
    );
  });

  async function signIn(startPath = "/auth/github") {
    const start = await call(t, startPath);
    expect(start.status).toBe(302);
    const authorize = new URL(start.headers.get("location")!);
    expect(authorize.origin + authorize.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(authorize.searchParams.get("client_id")).toBe("client-id");
    expect(authorize.searchParams.get("redirect_uri")).toBe("https://vrt.test/auth/github/callback");
    const state = authorize.searchParams.get("state")!;
    return call(t, `/auth/github/callback?code=the-code&state=${state}`, {
      cookie: [cookieFrom(start, "vrt_oauth_state"), cookieFrom(start, "vrt_oauth_next")]
        .filter(Boolean)
        .join("; "),
    });
  }

  it("is not available until it is configured", async () => {
    t.env.GITHUB_CLIENT_SECRET = "";
    expect((await call(t, "/auth/github")).status).toBe(404);
    expect((await call(t, "/auth/github/callback?code=a&state=b")).status).toBe(404);
  });

  it("signs in a user on the allow-list", async () => {
    t.env.GITHUB_ALLOWED_USERS = "someone, octocat";
    const res = await signIn();
    expect(res.headers.get("location")).toBe("/");
    expect(exchanged).toEqual([{ client_id: "client-id", client_secret: "client-secret", code: "the-code" }]);
    expect(await me({ cookie: cookieFrom(res, "vrt_session") })).toEqual({
      sub: "github:octocat",
      name: "Octocat",
      provider: "github",
    });
  });

  it("signs in an active member of an allowed organization", async () => {
    t.env.GITHUB_ALLOWED_ORGS = "acme";
    github.orgs = { acme: "active" };
    const res = await signIn();
    expect(res.headers.get("location")).toBe("/");
    expect(cookieFrom(res, "vrt_session")).toBeDefined();
  });

  it.each([
    ["nobody when there is no allow-list", {}, {}],
    ["a user who is not on the list", { GITHUB_ALLOWED_USERS: "someone-else" }, {}],
    ["a member of another organization", { GITHUB_ALLOWED_ORGS: "acme" }, { other: "active" }],
    ["a member whose invitation is still pending", { GITHUB_ALLOWED_ORGS: "acme" }, { acme: "pending" }],
  ])("lets in %s", async (_name, vars, orgs) => {
    Object.assign(t.env, vars);
    github.orgs = orgs;
    const res = await signIn();
    expect(res.headers.get("location")).toBe("/login?error=forbidden");
    expect(cookieFrom(res, "vrt_session")).toBeUndefined();
  });

  it("returns to the page the person was opening", async () => {
    t.env.GITHUB_ALLOWED_USERS = "octocat";
    const res = await signIn(`/auth/github?next=${encodeURIComponent("/builds/abc?q=button")}`);
    expect(res.headers.get("location")).toBe("/builds/abc?q=button");
  });

  it.each([
    "https://evil.example/",
    "//evil.example/",
    "/\\evil.example/",
    "javascript:alert(1)",
    "builds/abc",
  ])("goes to the home page instead of %s", async (next) => {
    t.env.GITHUB_ALLOWED_USERS = "octocat";
    const res = await signIn(`/auth/github?next=${encodeURIComponent(next)}`);
    expect(res.headers.get("location")).toBe("/");
  });

  it("refuses a callback whose state does not match the one it issued", async () => {
    t.env.GITHUB_ALLOWED_USERS = "octocat";
    const start = await call(t, "/auth/github");
    const stateCookie = cookieFrom(start, "vrt_oauth_state");

    const forged = await call(t, "/auth/github/callback?code=the-code&state=forged", { cookie: stateCookie });
    expect(forged.headers.get("location")).toBe("/login?error=state");
    const noCookie = await call(t, "/auth/github/callback?code=the-code&state=forged");
    expect(noCookie.headers.get("location")).toBe("/login?error=state");
    expect(exchanged).toEqual([]);
  });

  it("fails cleanly when GitHub does not hand out a token", async () => {
    t.env.GITHUB_ALLOWED_USERS = "octocat";
    github.accessToken = undefined;
    const res = await signIn();
    expect(res.headers.get("location")).toBe("/login?error=oauth");
  });
});

describe("Cloudflare Access", () => {
  const TEAM = "acme.cloudflareaccess.com";
  const AUD = "access-audience-tag";
  let sign: (
    claims: Record<string, unknown>,
    options?: { audience?: string; issuer?: string },
  ) => Promise<string>;
  let signWithOtherKey: typeof sign;

  beforeAll(async () => {
    const make = async (kid: string) => {
      const { publicKey, privateKey } = await generateKeyPair("RS256");
      const jwk = { ...(await exportJWK(publicKey)), kid, alg: "RS256", use: "sig" };
      const signer: typeof sign = (claims, options = {}) =>
        new SignJWT(claims)
          .setProtectedHeader({ alg: "RS256", kid })
          .setIssuer(options.issuer ?? `https://${TEAM}`)
          .setAudience(options.audience ?? AUD)
          .setExpirationTime("5 minutes")
          .sign(privateKey);
      return { jwk, signer };
    };
    const kid = "key-1";
    const real = await make(kid);
    sign = real.signer;
    const otherKeySameKid = await make(kid);
    signWithOtherKey = otherKeySameKid.signer;
    certs = { keys: [real.jwk] };
  });
  let certs: { keys: unknown[] };

  beforeEach(() => {
    t.env.ACCESS_TEAM_DOMAIN = `https://${TEAM}/`;
    t.env.ACCESS_AUD = AUD;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        if (String(url) === `https://${TEAM}/cdn-cgi/access/certs`) return Response.json(certs);
        return new Response("Not found", { status: 404 });
      }),
    );
  });

  const withJwt = (jwt: string) => ({ headers: { "Cf-Access-Jwt-Assertion": jwt } });

  it("trusts the identity in a valid Access token", async () => {
    const jwt = await sign({ email: "reviewer@example.com" });
    expect(await me(withJwt(jwt))).toEqual({
      sub: "access:reviewer@example.com",
      name: "reviewer@example.com",
      provider: "access",
    });
    expect((await call(t, "/api/projects", withJwt(jwt))).status).toBe(200);
  });

  it("ignores the header unless Access is configured", async () => {
    t.env.ACCESS_AUD = "";
    expect(await me(withJwt(await sign({ email: "reviewer@example.com" })))).toBeNull();
  });

  it("rejects a token for another application, team or key", async () => {
    const claims = { email: "reviewer@example.com" };
    expect(await me(withJwt(await sign(claims, { audience: "another-app" })))).toBeNull();
    expect(await me(withJwt(await sign(claims, { issuer: "https://evil.cloudflareaccess.com" })))).toBeNull();
    expect(await me(withJwt(await signWithOtherKey(claims)))).toBeNull();
    expect(await me(withJwt("not-a-jwt"))).toBeNull();
  });

  it("does not treat a service token as a reviewer", async () => {
    expect(await me(withJwt(await sign({ common_name: "ci.access" })))).toBeNull();
  });
});
