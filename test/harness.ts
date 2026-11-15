import { encode } from "fast-png";
import { type Identity, SESSION_COOKIE, signSession } from "../src/worker/auth";
import type { Env } from "../src/worker/env";
import worker from "../src/worker/index";
import { sha256Hex } from "../src/worker/util";
import { runCapture } from "../src/worker/workflow";

/** Who `login` signs in as unless told otherwise. */
export const REVIEWER: Identity = { sub: "github:reviewer", name: "reviewer", provider: "github" };
export const ORIGIN = "https://vrt.test";

// biome-ignore lint/suspicious/noExplicitAny: API responses are asserted on, not typed.
export type Json = any;

export interface TestEnv {
  env: Env;
  /** Build ids for which a capture workflow was started / terminated. */
  created: string[];
  terminated: string[];
  /** Called when a workflow is created; set it to run the pipeline right away. */
  onWorkflowCreate: ((buildId: string) => Promise<void>) | null;
  /** An execution context to hand to the Worker. */
  createContext(): unknown;
  /** Empty the database and restore the default configuration. */
  reset(): Promise<void>;
  dispose(): Promise<void>;
}

export interface TestEnvOptions {
  /**
   * Keep the Workflows binding of `bindings`, so that finalizing a build starts a real workflow.
   * By default the binding only records what was started, and tests run the workflow themselves
   * with `runWorkflow`, which lets them change the configuration per test.
   */
  realWorkflows?: boolean;
  /** The runtime's own execution context, where there is one. */
  createContext?: () => unknown;
  dispose?: () => Promise<void>;
}

/**
 * A Worker environment for tests on top of `bindings`, which must provide a D1 database with
 * the migrations applied and an R2 bucket. See `createTestEnv` in helpers.ts.
 */
export async function makeTestEnv(
  bindings: Pick<Env, "DB" | "BUCKET"> & Record<string, unknown>,
  options: TestEnvOptions = {},
): Promise<TestEnv> {
  const t: TestEnv = {
    env: {} as Env,
    created: [],
    terminated: [],
    onWorkflowCreate: null,
    async reset() {
      await bindings.DB.batch(
        ["snapshots", "builds", "files", "projects", "usage", "api_tokens"].map((table) =>
          bindings.DB.prepare(`DELETE FROM ${table}`),
        ),
      );
      t.created.length = 0;
      t.terminated.length = 0;
      t.onWorkflowCreate = null;
      for (const key of Object.keys(t.env)) delete (t.env as unknown as Record<string, unknown>)[key];
      Object.assign(t.env, bindings, { BROWSER: {}, PUBLIC_URL: "", DEV_USER: "" });
      if (options.realWorkflows) return;
      Object.assign(t.env, {
        CAPTURE_WORKFLOW: {
          async create({ id }: { id: string }) {
            t.created.push(id);
            await t.onWorkflowCreate?.(id);
          },
          async get(id: string) {
            return { terminate: async () => void t.terminated.push(id) };
          },
        },
      });
    },
    createContext: options.createContext ?? (() => ({ waitUntil() {}, passThroughOnException() {} })),
    dispose: async () => options.dispose?.(),
  };
  await t.reset();
  return t;
}

const fetchWorker = worker.fetch as unknown as (req: Request, env: Env, ctx: unknown) => Promise<Response>;

export interface CallInit {
  method?: string;
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as is. */
  raw?: BodyInit;
  /** Session cookie from `login`. */
  cookie?: string;
  /** Upload token or MCP token, sent as a bearer token. */
  token?: string;
  headers?: Record<string, string>;
}

/** Send a request to the Worker. */
export function call(t: TestEnv, path: string, init: CallInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set("cookie", init.cookie);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  if (init.body !== undefined) headers.set("content-type", "application/json");
  const request = new Request(`${ORIGIN}${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.raw ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
    redirect: "manual",
  });
  return fetchWorker(request, t.env, t.createContext());
}

/** The `name=value` of a cookie set by a response, or undefined. */
export function cookieFrom(res: Response, name: string): string | undefined {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0]!)
    .find((c) => c.startsWith(`${name}=`) && c !== `${name}=`);
}

/**
 * The session cookie of a signed-in user. People sign in through GitHub or Cloudflare Access
 * (see auth.test.ts); this hands out the session they end up with.
 */
export async function login(t: TestEnv, identity: Identity = REVIEWER): Promise<string> {
  return `${SESSION_COOKIE}=${await signSession(t.env, identity)}`;
}

/** Create an MCP token and return it. */
export async function createMcpToken(
  t: TestEnv,
  cookie: string,
  options: { name?: string; canReview?: boolean } = {},
): Promise<string> {
  const res = await call(t, "/api/tokens", {
    method: "POST",
    cookie,
    body: { name: options.name ?? "test", canReview: options.canReview ?? false },
  });
  if (!res.ok) throw new Error(`Could not create token: ${await res.text()}`);
  return ((await res.json()) as { token: string }).token;
}

/** Create a project and return its upload token. */
export async function createProject(
  t: TestEnv,
  cookie: string,
  id = "demo",
  extra: { repo?: string; defaultBranch?: string } = {},
): Promise<string> {
  const res = await call(t, "/api/projects", { method: "POST", cookie, body: { id, ...extra } });
  if (!res.ok) throw new Error(`Could not create project: ${await res.text()}`);
  return ((await res.json()) as { token: string }).token;
}

export type Files = Record<string, string | Uint8Array>;

interface Story {
  title?: string;
  name?: string;
  type?: string;
  tags?: string[];
}

/** The files of a minimal Storybook build with the given stories (`component--story` ids). */
export function storybook(stories: Record<string, Story>, extra: Files = {}): Files {
  const entries = Object.fromEntries(
    Object.entries(stories).map(([id, s]) => [
      id,
      {
        id,
        title: s.title ?? id.split("--")[0],
        name: s.name ?? id.split("--")[1] ?? id,
        type: s.type ?? "story",
        tags: s.tags ?? [],
      },
    ]),
  );
  return {
    "index.json": JSON.stringify({ v: 5, entries }),
    "iframe.html": "<!doctype html><div id=storybook-root></div>",
    ...extra,
  };
}

export async function describeFiles(files: Files) {
  const encoder = new TextEncoder();
  return Promise.all(
    Object.entries(files).map(async ([path, content]) => {
      const bytes = typeof content === "string" ? encoder.encode(content) : content;
      return { path, hash: await sha256Hex(bytes), size: bytes.byteLength, bytes };
    }),
  );
}

export interface BuildMeta {
  branch: string;
  commit?: string;
  pr?: number;
  baseBranch?: string;
  viewports?: number[];
}

/** What the CLI does: declare the files, upload the missing ones, finalize. */
export async function upload(
  t: TestEnv,
  token: string,
  files: Files,
  meta: BuildMeta,
  /** Runs once the build id is known, before the workflow is started. */
  beforeFinalize?: (buildId: string) => Promise<void>,
) {
  const described = await describeFiles(files);
  const createRes = await call(t, "/api/ci/builds", {
    method: "POST",
    token,
    body: {
      commit: "0123456789abcdef0123456789abcdef01234567",
      ...meta,
      files: described.map(({ path, hash, size }) => ({ path, hash, size })),
    },
  });
  if (!createRes.ok) throw new Error(`Could not create build: ${await createRes.text()}`);
  const build = (await createRes.json()) as { id: string; number: number; missing: string[]; url: string };
  for (const hash of build.missing) {
    const file = described.find((f) => f.hash === hash)!;
    const res = await call(t, `/api/ci/builds/${build.id}/files/${hash}`, {
      method: "PUT",
      token,
      raw: file.bytes,
    });
    if (!res.ok) throw new Error(`Could not upload ${file.path}: ${await res.text()}`);
  }
  await beforeFinalize?.(build.id);
  const finalizeRes = await call(t, `/api/ci/builds/${build.id}/finalize`, { method: "POST", token });
  if (!finalizeRes.ok) throw new Error(`Could not finalize: ${await finalizeRes.text()}`);
  return build;
}

/**
 * Run the capture workflow of a build to completion, the way the Workflows engine would but
 * without retries. Returns the names of the steps that ran.
 */
export async function runWorkflow(t: TestEnv, buildId: string): Promise<string[]> {
  const steps: string[] = [];
  const step = {
    async do(name: string, a: unknown, b?: unknown) {
      steps.push(name);
      return ((b ?? a) as () => Promise<unknown>)();
    },
  };
  await runCapture(t.env, buildId, step as unknown as Parameters<typeof runCapture>[2]);
  return steps;
}

/** Upload a Storybook and run its workflow. Returns the build id. */
export async function build(t: TestEnv, token: string, files: Files, meta: BuildMeta): Promise<string> {
  const { id } = await upload(t, token, files, meta);
  await runWorkflow(t, id);
  return id;
}

/** The build as the review UI sees it. */
export async function detail(t: TestEnv, cookie: string, buildId: string): Promise<Json> {
  const res = await call(t, `/api/builds/${buildId}`, { cookie });
  if (!res.ok) throw new Error(`Could not load build: ${await res.text()}`);
  return res.json();
}

/** A PNG filled with one colour. */
export function solid(width: number, height: number, rgb: [number, number, number]): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([...rgb, 255], i * 4);
  return encode({ width, height, data, channels: 4, depth: 8 });
}
