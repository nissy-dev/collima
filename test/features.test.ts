import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CALLERS, type Caller, FEATURES } from "../spec/features";
import { app } from "../src/worker/app";
import { call, createMcpToken, createProject, createTestEnv, login, type TestEnv } from "./helpers";

let t: TestEnv;
const credentials: Record<Caller, { cookie?: string; token?: string }> = {
  nobody: {},
  "upload token": {},
  "MCP token": {},
  "signed-in user": {},
};

beforeAll(async () => {
  t = await createTestEnv();
  const cookie = await login(t);
  credentials["signed-in user"] = { cookie };
  credentials["upload token"] = { token: await createProject(t, cookie) };
  credentials["MCP token"] = { token: await createMcpToken(t, cookie) };
});
afterAll(() => t.dispose());

function isHonoMiddlewareOrCatchAll(method: string): boolean {
  return method === "ALL";
}

function servedRoutes(): string[] {
  return app.routes
    .filter((route) => !isHonoMiddlewareOrCatchAll(route.method))
    .map((route) => `${route.method} ${route.path}`);
}

function requestPath(path: string): string {
  return path.replace(/\/\*$/, "/x").replace(/:[A-Za-z]+/g, "x");
}

const listed = new Set<string>(FEATURES.map((feature) => feature.route));

describe("the feature map matches the Worker", () => {
  it("lists every route the Worker serves", () => {
    const unlisted = servedRoutes().filter((route) => !listed.has(route));
    expect(unlisted, "routes served but missing from spec/features.ts").toEqual([]);
  });

  it("serves every route the feature map lists", () => {
    const served = new Set(servedRoutes());
    const missing = FEATURES.map((feature) => feature.route).filter((route) => !served.has(route));
    expect(missing, "routes in spec/features.ts that the Worker does not serve").toEqual([]);
  });
});

describe("each route turns away the callers it is not listed for", () => {
  const guarded = FEATURES.filter((feature) => Array.isArray(feature.access));

  it.each(
    guarded.flatMap((feature) =>
      CALLERS.filter((c) => !(feature.access as Caller[]).includes(c)).map(
        (caller) => [feature.route, caller] as const,
      ),
    ),
  )("%s refuses %s", async (route, caller) => {
    const [method, path] = route.split(" ") as [string, string];
    const res = await call(t, requestPath(path), { method, ...credentials[caller] });
    expect([401, 403], "401 without a credential, 403 from another site").toContain(res.status);
  });

  it.each(FEATURES.filter((feature) => feature.access === "link").map((feature) => [feature.route] as const))(
    "%s serves nothing without the link",
    async (route) => {
      const [method, path] = route.split(" ") as [string, string];
      for (const caller of CALLERS) {
        const res = await call(t, requestPath(path).replace(/^(\/_\w+\/x\/)x\//, "$1not-a-token/"), {
          method,
          ...credentials[caller],
        });
        expect(res.status, caller).toBe(404);
      }
    },
  );
});
