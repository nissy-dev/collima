import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Env, ProjectRow } from "./env";
import { signingKey } from "./secret";
import { hmacHex, randomHex, safeEqual } from "./util";

export interface Identity {
  /** provider:id, for example github:octocat. */
  sub: string;
  name: string;
  provider: "github" | "access" | "dev";
}

export type AppEnv = { Bindings: Env; Variables: { identity: Identity; project: ProjectRow } };
type Ctx = Context<AppEnv>;

export const SESSION_COOKIE = "vrt_session";
const STATE_COOKIE = "vrt_oauth_state";
const NEXT_COOKIE = "vrt_oauth_next";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14;

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** `dev` is localhost only; a deployed Worker never receives that hostname. */
export function authModes(env: Env, requestUrl: string) {
  return {
    github: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
    access: Boolean(env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD),
    dev: Boolean(env.DEV_USER) && LOCAL_HOSTS.includes(new URL(requestUrl).hostname),
  };
}

function b64urlEncode(text: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function b64urlDecode(text: string): string {
  const bin = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
}

export async function signSession(env: Env, identity: Identity): Promise<string> {
  const payload = b64urlEncode(
    JSON.stringify({ ...identity, exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS }),
  );
  return `${payload}.${await hmacHex(await signingKey(env), `session:${payload}`)}`;
}

async function verifySession(env: Env, cookie: string): Promise<Identity | null> {
  const [payload, sig] = cookie.split(".");
  if (!payload || !sig) return null;
  if (!(await safeEqual(sig, await hmacHex(await signingKey(env), `session:${payload}`)))) return null;
  try {
    const data = JSON.parse(b64urlDecode(payload)) as Identity & { exp: number };
    if (data.exp < Date.now() / 1000) return null;
    return { sub: data.sub, name: data.name, provider: data.provider };
  } catch {
    return null;
  }
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

async function verifyAccess(env: Env, jwt: string): Promise<Identity | null> {
  const team = (env.ACCESS_TEAM_DOMAIN ?? "").replace(/^https?:\/\//, "").replace(/\/$/, "");
  let jwks = jwksCache.get(team);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`));
    jwksCache.set(team, jwks);
  }
  try {
    const { payload } = await jwtVerify(jwt, jwks, {
      issuer: `https://${team}`,
      audience: env.ACCESS_AUD,
    });
    const email = typeof payload.email === "string" && payload.email ? payload.email : null;
    // Access service tokens carry common_name, not email, and are not reviewers.
    if (!email) return null;
    return { sub: `access:${email}`, name: email, provider: "access" };
  } catch {
    return null;
  }
}

export async function resolveIdentity(c: Ctx): Promise<Identity | null> {
  if (authModes(c.env, c.req.url).access) {
    const jwt = c.req.header("Cf-Access-Jwt-Assertion");
    if (jwt) {
      const identity = await verifyAccess(c.env, jwt);
      if (identity) return identity;
    }
  }
  const cookie = getCookie(c, SESSION_COOKIE);
  return cookie ? verifySession(c.env, cookie) : null;
}

async function startSession(c: Ctx, identity: Identity) {
  setCookie(c, SESSION_COOKIE, await signSession(c.env, identity), {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export async function loginForDevelopment(c: Ctx): Promise<boolean> {
  const name = c.env.DEV_USER?.trim();
  if (!name || !authModes(c.env, c.req.url).dev) return false;
  await startSession(c, { sub: `dev:${name.toLowerCase()}`, name, provider: "dev" });
  return true;
}

export function logout(c: Ctx) {
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}

function publicOrigin(c: Ctx): string {
  return (c.env.PUBLIC_URL || new URL(c.req.url).origin).replace(/\/$/, "");
}

/** Only a path on this site, so that the redirect after sign-in cannot send anyone elsewhere. */
export function localPath(value: string | undefined): string {
  return value && /^\/(?![/\\])/.test(value) && !/[\s\\]/.test(value) ? value : "/";
}

export function githubLoginRedirect(c: Ctx): Response {
  if (!authModes(c.env, c.req.url).github) return c.text("GitHub sign-in is not configured", 404);
  const state = randomHex(16);
  const cookie = {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/auth",
    maxAge: 600,
  } as const;
  setCookie(c, STATE_COOKIE, state, cookie);
  setCookie(c, NEXT_COOKIE, localPath(c.req.query("next")), cookie);
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", c.env.GITHUB_CLIENT_ID ?? "");
  url.searchParams.set("redirect_uri", `${publicOrigin(c)}/auth/github/callback`);
  url.searchParams.set("scope", "read:org");
  url.searchParams.set("state", state);
  return c.redirect(url.toString());
}

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export async function githubCallback(c: Ctx): Promise<Response> {
  if (!authModes(c.env, c.req.url).github) return c.text("GitHub sign-in is not configured", 404);
  const state = c.req.query("state");
  const code = c.req.query("code");
  const expected = getCookie(c, STATE_COOKIE);
  const next = localPath(getCookie(c, NEXT_COOKIE));
  deleteCookie(c, STATE_COOKIE, { path: "/auth" });
  deleteCookie(c, NEXT_COOKIE, { path: "/auth" });
  if (!state || !code || !expected || state !== expected) {
    return c.redirect("/login?error=state");
  }

  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_id: c.env.GITHUB_CLIENT_ID,
      client_secret: c.env.GITHUB_CLIENT_SECRET,
      code,
    }),
  });
  const { access_token: accessToken } = (await tokenRes.json()) as { access_token?: string };
  if (!accessToken) return c.redirect("/login?error=oauth");

  const headers = {
    authorization: `Bearer ${accessToken}`,
    accept: "application/vnd.github+json",
    "user-agent": "collima",
  };
  const userRes = await fetch("https://api.github.com/user", { headers });
  if (!userRes.ok) return c.redirect("/login?error=oauth");
  const user = (await userRes.json()) as { login: string };
  const login = user.login.toLowerCase();

  const users = list(c.env.GITHUB_ALLOWED_USERS);
  const orgs = list(c.env.GITHUB_ALLOWED_ORGS);
  // Fail closed: an empty allow-list admits nobody.
  let allowed = users.includes(login);
  for (const org of orgs) {
    if (allowed) break;
    const res = await fetch(`https://api.github.com/user/memberships/orgs/${org}`, { headers });
    if (res.ok && ((await res.json()) as { state?: string }).state === "active") allowed = true;
  }
  if (!allowed) return c.redirect("/login?error=forbidden");

  await startSession(c, { sub: `github:${login}`, name: user.login, provider: "github" });
  return c.redirect(next);
}
