import { type Identity, SESSION_COOKIE, signSession } from "../src/worker/auth";
import type { Env } from "../src/worker/env";
import worker from "../src/worker/index";
import { encodePng } from "../src/worker/png";
import { sha256Hex } from "../src/worker/util";
import { runCapture } from "../src/worker/workflow";

export const REVIEWER: Identity = { sub: "github:reviewer", name: "reviewer", provider: "github" };
export const ORIGIN = "https://vrt.test";

// biome-ignore lint/suspicious/noExplicitAny: API responses are asserted on, not typed.
export type Json = any;

export interface TestEnv {
  env: Env;
  startedWorkflows: string[];
  terminatedWorkflows: string[];
  onWorkflowCreate: ((buildId: string) => Promise<void>) | null;
  createContext(): unknown;
  reset(): Promise<void>;
  dispose(): Promise<void>;
}

export interface TestEnvOptions {
  realWorkflows?: boolean;
  createContext?: () => unknown;
  dispose?: () => Promise<void>;
}

export async function makeTestEnv(
  bindings: Pick<Env, "DB" | "BUCKET"> & Record<string, unknown>,
  options: TestEnvOptions = {},
): Promise<TestEnv> {
  const t: TestEnv = {
    env: {} as Env,
    startedWorkflows: [],
    terminatedWorkflows: [],
    onWorkflowCreate: null,
    async reset() {
      await bindings.DB.batch(
        ["snapshots", "builds", "files", "pr_comments", "projects", "usage", "api_tokens"].map((table) =>
          bindings.DB.prepare(`DELETE FROM ${table}`),
        ),
      );
      t.startedWorkflows.length = 0;
      t.terminatedWorkflows.length = 0;
      t.onWorkflowCreate = null;
      for (const key of Object.keys(t.env)) delete (t.env as unknown as Record<string, unknown>)[key];
      Object.assign(t.env, bindings, { BROWSER: {}, PUBLIC_URL: "", DEV_USER: "" });
      if (options.realWorkflows) return;
      Object.assign(t.env, {
        CAPTURE_WORKFLOW: {
          async create({ id }: { id: string }) {
            t.startedWorkflows.push(id);
            await t.onWorkflowCreate?.(id);
          },
          async get(id: string) {
            if (!t.startedWorkflows.includes(id)) throw new Error(`No workflow instance ${id}`);
            return { terminate: async () => void t.terminatedWorkflows.push(id) };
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
  body?: unknown;
  raw?: BodyInit;
  cookie?: string;
  token?: string;
  headers?: Record<string, string>;
}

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

export function cookieFrom(res: Response, name: string): string | undefined {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0]!)
    .find((c) => c.startsWith(`${name}=`) && c !== `${name}=`);
}

export async function login(t: TestEnv, identity: Identity = REVIEWER): Promise<string> {
  return `${SESSION_COOKIE}=${await signSession(t.env, identity)}`;
}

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

export async function createProject(
  t: TestEnv,
  cookie: string,
  id = "demo",
  extra: { repo?: string; defaultBranch?: string; capture?: "storybook" | "images" } = {},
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

export async function upload(
  t: TestEnv,
  token: string,
  files: Files,
  meta: BuildMeta,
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

/** Uploads screenshots taken in CI, keyed by snapshot name; returns the build and the hashes it sent. */
export async function uploadImages(
  t: TestEnv,
  token: string,
  images: Record<string, Uint8Array>,
  meta: BuildMeta,
) {
  const described = await Promise.all(
    Object.entries(images).map(async ([name, bytes]) => ({
      name,
      hash: await sha256Hex(bytes),
      size: bytes.byteLength,
      bytes,
    })),
  );
  const createRes = await call(t, "/api/ci/builds", {
    method: "POST",
    token,
    body: {
      commit: "0123456789abcdef0123456789abcdef01234567",
      ...meta,
      images: described.map(({ name, hash, size }) => ({ name, hash, size })),
    },
  });
  if (!createRes.ok) throw new Error(`Could not create build: ${await createRes.text()}`);
  const build = (await createRes.json()) as { id: string; number: number; missing: string[] };
  for (const hash of build.missing) {
    const image = described.find((d) => d.hash === hash)!;
    const res = await call(t, `/api/ci/builds/${build.id}/files/${hash}`, {
      method: "PUT",
      token,
      raw: image.bytes,
    });
    if (!res.ok) throw new Error(`Could not upload ${image.name}: ${await res.text()}`);
  }
  const finalizeRes = await call(t, `/api/ci/builds/${build.id}/finalize`, { method: "POST", token });
  if (!finalizeRes.ok) throw new Error(`Could not finalize: ${await finalizeRes.text()}`);
  return build;
}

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

export async function build(t: TestEnv, token: string, files: Files, meta: BuildMeta): Promise<string> {
  const { id } = await upload(t, token, files, meta);
  await runWorkflow(t, id);
  return id;
}

export async function detail(t: TestEnv, cookie: string, buildId: string): Promise<Json> {
  const res = await call(t, `/api/builds/${buildId}`, { cookie });
  if (!res.ok) throw new Error(`Could not load build: ${await res.text()}`);
  return res.json();
}

/** The link to a build's Storybook that the UI's "Open Storybook" redirects to. */
export async function storybookLink(t: TestEnv, cookie: string, buildId: string): Promise<string> {
  const { storybookUrl } = await detail(t, cookie, buildId);
  const res = await call(t, storybookUrl as string, { cookie });
  const location = res.headers.get("location");
  if (res.status !== 302 || !location) throw new Error(`No Storybook link: ${res.status}`);
  return location;
}

export function solid(width: number, height: number, rgb: [number, number, number]): Promise<Uint8Array> {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([...rgb, 255], i * 4);
  return encodePng({ width, height, data });
}
