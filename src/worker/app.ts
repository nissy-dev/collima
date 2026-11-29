import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import {
  type AppEnv,
  authModes,
  githubCallback,
  githubLoginRedirect,
  loginForDevelopment,
  logout,
  resolveIdentity,
} from "./auth";
import { type BuildPage, listBuilds, PROJECT_BUILD_SUMMARY, parseBuildQuery } from "./build-list";
import {
  demoAvailability,
  demoStorybookBuildId,
  latestDemoStorybookBuildId,
  listDemoProjects,
  readDemoBuild,
  readDemoImage,
  readDemoProject,
} from "./demo";
import {
  type ApiTokenRow,
  type BuildRow,
  CAPTURE_KINDS,
  type CaptureKind,
  type Env,
  type ProjectRow,
  type SnapshotRow,
} from "./env";
import { bytesToStore, type Declaration, imageManifestOf } from "./images";
import { browserMsToday, limits, reserveBuildToday, reserveUploadToday } from "./limits";
import { MCP_TOKEN_PREFIX, mcp } from "./mcp";
import { newerBuildOf } from "./newer-build";
import { buildUrl, countSnapshots, isReviewable, reviewSnapshots } from "./pipeline";
import { checkPng } from "./png";
import {
  captureToken,
  getManifest,
  IMAGE_KINDS,
  type ImageKind,
  keys,
  type Manifest,
  storybookPath,
  viewTokenLifetime,
} from "./storage";
import { templateUpdateAvailable } from "./template-update";
import { contentTypeFor, now, randomHex, safeEqual, sha256Hex } from "./util";

type App = AppEnv;

/** Every HTTP route of the Worker. spec/features.ts says who may call each of them. */
export const app = new Hono<App>();

app.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: "Internal error" }, 500);
});

const NO_FRAMING = { "x-frame-options": "DENY", "content-security-policy": "frame-ancestors 'none'" };

app.use("*", async (c, next) => {
  await next();
  if (c.req.path.startsWith("/_sb/") || c.req.path.startsWith("/_capture/")) return;
  for (const [name, value] of Object.entries(NO_FRAMING)) c.res.headers.set(name, value);
});

const HASH_RE = /^[0-9a-f]{64}$/;
const COMMIT_RE = /^[0-9a-f]{7,64}$/i;
const PROJECT_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MAX_FILES = 20_000;
const MAX_FILE_BYTES = 95 * 1024 * 1024;
const MAX_PATH_LENGTH = 1024;
/** The manifest is kept in memory while a build runs and while its Storybook is served. */
const MAX_MANIFEST_CHARS = 4 * 1024 * 1024;
const MAX_API_TOKENS = 100;

function publicOrigin(env: Env, req: Request): string {
  return new URL(env.PUBLIC_URL || req.url).origin;
}

app.get("/api/me", async (c) => {
  const identity = await resolveIdentity(c);
  return c.json({
    identity,
    auth: authModes(c.env, c.req.url),
    demo: demoAvailability(c.env),
    updateAvailable: await templateUpdateAvailable(c.env),
  });
});

app.post("/api/auth/dev", async (c) => {
  if (!(await loginForDevelopment(c))) return c.json({ error: "Not found" }, 404);
  return c.json({ ok: true });
});

app.post("/api/auth/logout", (c) => {
  logout(c);
  return c.json({ ok: true });
});

app.get("/auth/github", (c) => githubLoginRedirect(c));
app.get("/auth/github/callback", (c) => githubCallback(c));

const ci = new Hono<App>();

ci.use("*", async (c, next) => {
  const token = c.req.header("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return c.json({ error: "Missing project token" }, 401);
  const project = await c.env.DB.prepare("SELECT * FROM projects WHERE token_hash = ?")
    .bind(await sha256Hex(token))
    .first<ProjectRow>();
  if (!project) return c.json({ error: "Invalid project token" }, 401);
  c.set("project", project);
  await next();
});

async function ciBuild(c: { env: Env; var: { project: ProjectRow } }, id: string) {
  const build = await c.env.DB.prepare("SELECT * FROM builds WHERE id = ? AND project_id = ?")
    .bind(id, c.var.project.id)
    .first<BuildRow>();
  return build;
}

type JsonObject = Record<string, unknown>;

const badRequest = (message: string) => new HTTPException(400, { message });

async function readJson(c: Context<App>): Promise<JsonObject> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw badRequest("The body must be JSON");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw badRequest("The body must be a JSON object");
  }
  return body as JsonObject;
}

function optionalString(value: unknown, field: string, max = Number.POSITIVE_INFINITY): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string" && value.length <= max) return value;
  throw badRequest(
    Number.isFinite(max)
      ? `${field} must be a string of at most ${max} characters`
      : `${field} must be a string`,
  );
}

interface BuildRequest {
  branch: string;
  commit: string;
  message?: string;
  pr?: number;
  baseBranch?: string;
  declaration: Declaration;
  uploadKey?: string;
}

function checkCommitAndBranch(body: JsonObject): { branch: string; commit: string } {
  const { branch, commit } = body;
  if (!branch || !commit) throw badRequest("branch and commit are required");
  // The commit is interpolated into a GitHub API path.
  if (typeof commit !== "string" || !COMMIT_RE.test(commit)) {
    throw badRequest("commit must be a commit SHA (7 to 64 hex characters)");
  }
  if (typeof branch !== "string" || branch.length > 255) {
    throw badRequest("branch must be a string of at most 255 characters");
  }
  return { branch, commit };
}

interface FileEntry {
  path: string;
  hash: string;
  size: number;
}

function fileEntry(value: unknown): FileEntry {
  const f = (typeof value === "object" && value !== null ? value : {}) as Partial<
    Record<keyof FileEntry, unknown>
  >;
  if (typeof f.path !== "string" || typeof f.hash !== "string" || !HASH_RE.test(f.hash)) {
    throw badRequest(`Invalid file entry: ${String(f.path)}`);
  }
  if (f.path.length > MAX_PATH_LENGTH)
    throw badRequest(`File path longer than ${MAX_PATH_LENGTH} characters`);
  if (f.path.split("/").includes("..")) throw badRequest(`Invalid file entry: ${f.path}`);
  const size = Number(f.size) || 0;
  if (size > MAX_FILE_BYTES) throw badRequest(`File too large: ${f.path}`);
  return { path: f.path, hash: f.hash, size };
}

function manifestOf(files: unknown, maxBuildBytes: number): Manifest {
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES) {
    throw badRequest(`files must contain between 1 and ${MAX_FILES} entries`);
  }
  const entries = files.map(fileEntry);
  const totalBytes = entries.reduce((sum, f) => sum + f.size, 0);
  if (totalBytes > maxBuildBytes) {
    throw new HTTPException(413, {
      message:
        `The Storybook is ${Math.ceil(totalBytes / 1024 / 1024)} MB, above the limit of ` +
        `${maxBuildBytes / 1024 / 1024} MB (MAX_BUILD_MB).`,
    });
  }
  const manifest: Manifest = {};
  for (const f of entries) manifest[f.path.replace(/^\/+/, "")] = f.hash;
  if (!manifest["index.json"] || !manifest["iframe.html"]) {
    throw badRequest("Not a Storybook build: index.json and iframe.html are required (Storybook 7+)");
  }
  if (JSON.stringify(manifest).length > MAX_MANIFEST_CHARS) {
    throw badRequest(`The list of files is larger than ${MAX_MANIFEST_CHARS / 1024 / 1024} MB`);
  }
  return manifest;
}

const isViewport = (v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= 200 && (v as number) <= 3840;

function viewportsOf(value: unknown): number[] {
  const error = badRequest("viewports must be up to 8 integer widths between 200 and 3840");
  if (value !== undefined && value !== null && !Array.isArray(value)) throw error;
  const viewports = [...new Set(Array.isArray(value) && value.length > 0 ? value : [1280])];
  if (viewports.length > 8 || !viewports.every(isViewport)) throw error;
  return viewports;
}

const WRONG_KIND: Record<CaptureKind, string> = {
  storybook: "This project captures a Storybook: upload it with `vrt upload`, not images.",
  images: "This project takes screenshots from CI: upload them with `vrt upload-images`, not a Storybook.",
};

function declarationOf(body: JsonObject, capture: CaptureKind, env: Env): Declaration {
  const { maxBuildBytes, maxImageBytes, maxSnapshotsPerBuild } = limits(env);
  const other = capture === "images" ? (body.files ?? body.viewports) : body.images;
  if (other !== undefined && other !== null) throw badRequest(WRONG_KIND[capture]);
  if (capture === "storybook") {
    return {
      kind: "storybook",
      manifest: manifestOf(body.files, maxBuildBytes),
      viewports: viewportsOf(body.viewports),
    };
  }
  const imageLimits = { maxImages: maxSnapshotsPerBuild, maxImageBytes, maxBuildBytes };
  return { kind: "images", manifest: imageManifestOf(body.images, imageLimits) };
}

/** Refused, not ignored: a build declared without its pull request counts as a push, which the default branch accepts. */
function pullRequestOf(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (Number.isInteger(value) && (value as number) > 0) return value as number;
  throw badRequest("pr must be a pull request number");
}

function parseBuildRequest(body: JsonObject, project: ProjectRow, env: Env): BuildRequest {
  return {
    ...checkCommitAndBranch(body),
    declaration: declarationOf(body, project.capture, env),
    message: optionalString(body.message, "message"),
    pr: pullRequestOf(body.pr),
    baseBranch: optionalString(body.baseBranch, "baseBranch", 255),
    uploadKey: optionalString(body.uploadKey, "uploadKey", 64),
  };
}

async function extendFileRetention(env: Env, projectId: string, hashes: string[]): Promise<void> {
  await env.DB.prepare(
    `UPDATE files SET last_used_at = ?
     WHERE project_id = ? AND hash IN (SELECT value FROM json_each(?))`,
  )
    .bind(now(), projectId, JSON.stringify(hashes))
    .run();
}

interface DeclaredBuild {
  id: string;
  number: number;
}

async function uploadWithKey(env: Env, projectId: string, uploadKey: string | undefined) {
  if (!uploadKey) return null;
  return env.DB.prepare("SELECT id, number FROM builds WHERE project_id = ? AND upload_key = ?")
    .bind(projectId, uploadKey)
    .first<DeclaredBuild>();
}

async function insertBuild(
  env: Env,
  project: ProjectRow,
  request: BuildRequest,
  origin: string,
): Promise<DeclaredBuild> {
  const { declaration } = request;
  const { manifest } = declaration;
  const viewports = declaration.kind === "storybook" ? declaration.viewports : [];
  const id = randomHex(8);
  await env.BUCKET.put(keys.manifest(id), JSON.stringify(manifest), {
    httpMetadata: { contentType: "application/json" },
  });
  const contentHash =
    declaration.kind === "storybook"
      ? await sha256Hex(
          JSON.stringify([
            Object.entries(manifest).sort(([a], [b]) => (a < b ? -1 : 1)),
            [...viewports].sort(),
          ]),
        )
      : null;
  try {
    const inserted = await env.DB.prepare(
      `INSERT INTO builds (id, project_id, number, branch, commit_sha, commit_message, pr_number,
                           base_branch, status, viewports, origin, created_at, content_hash, upload_key)
       SELECT ?, ?, COALESCE(MAX(number), 0) + 1, ?, ?, ?, ?, ?, 'uploading', ?, ?, ?, ?, ?
       FROM builds WHERE project_id = ?
       RETURNING number`,
    )
      .bind(
        id,
        project.id,
        request.branch,
        request.commit,
        request.message?.slice(0, 500) ?? null,
        request.pr ?? null,
        request.baseBranch || project.default_branch,
        JSON.stringify(viewports),
        origin,
        now(),
        contentHash,
        request.uploadKey ?? null,
        project.id,
      )
      .first<{ number: number }>();
    return { id, number: inserted?.number ?? 0 };
  } catch (err) {
    // The same upload sent twice at once: the first insert wins.
    const existing = await uploadWithKey(env, project.id, request.uploadKey);
    if (!existing) throw err;
    await env.BUCKET.delete(keys.manifest(id));
    return existing;
  }
}

async function insertNewBuild(
  env: Env,
  project: ProjectRow,
  request: BuildRequest,
  origin: string,
): Promise<DeclaredBuild> {
  if (!(await reserveBuildToday(env))) {
    throw new HTTPException(429, {
      message:
        `Today's limit of ${limits(env).maxBuildsPerDay} builds is reached. Uploads resume at 00:00 UTC; ` +
        "raise MAX_BUILDS_PER_DAY to allow more.",
    });
  }
  return insertBuild(env, project, request, origin);
}

ci.post("/builds", async (c) => {
  const project = c.var.project;
  const request = parseBuildRequest(await readJson(c), project, c.env);
  const origin = publicOrigin(c.env, c.req.raw);
  const build =
    (await uploadWithKey(c.env, project.id, request.uploadKey)) ??
    (await insertNewBuild(c.env, project, request, origin));
  const { id } = build;

  const hashes = [...new Set(Object.values(request.declaration.manifest))];
  await extendFileRetention(c.env, project.id, hashes);
  const { results } = await c.env.DB.prepare(
    `SELECT value AS hash FROM json_each(?)
     WHERE value NOT IN (SELECT hash FROM files WHERE project_id = ?)`,
  )
    .bind(JSON.stringify(hashes), project.id)
    .all<{ hash: string }>();

  return c.json({
    id,
    number: build.number,
    missing: results.map((r) => r.hash),
    url: `${origin}/builds/${id}`,
  });
});

/** Reads the data, not only the header: an image that compare cannot read would fail every later build. */
async function refuseImage(
  png: Uint8Array,
  maxImageBytes: number,
): Promise<{ error: string; status: 400 | 413 } | null> {
  if (png.byteLength > maxImageBytes) {
    return {
      error: `The image is above the limit of ${maxImageBytes / 1024 / 1024} MB (MAX_IMAGE_MB).`,
      status: 413,
    };
  }
  try {
    await checkPng(png);
    return null;
  } catch (err) {
    return { error: `The image cannot be compared: ${(err as Error).message}`, status: 400 };
  }
}

ci.put("/builds/:id/files/:hash", async (c) => {
  const build = await ciBuild(c, c.req.param("id"));
  if (!build) return c.json({ error: "Build not found" }, 404);
  if (build.status !== "uploading") return c.json({ error: "Build is already finalized" }, 409);
  const hash = c.req.param("hash");
  const manifest = await getManifest(c.env, build.id);
  if (!manifest || !Object.values(manifest).includes(hash)) {
    return c.json({ error: "File is not part of this build" }, 400);
  }
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength > MAX_FILE_BYTES) return c.json({ error: "File too large" }, 413);
  if ((await sha256Hex(bytes)) !== hash) return c.json({ error: "Hash mismatch" }, 400);
  if (c.var.project.capture === "images") {
    const refused = await refuseImage(new Uint8Array(bytes), limits(c.env).maxImageBytes);
    if (refused) return c.json({ error: refused.error }, refused.status);
  }
  const stored = await c.env.DB.prepare("SELECT 1 FROM files WHERE project_id = ? AND hash = ?")
    .bind(build.project_id, hash)
    .first();
  if (stored) return c.json({ ok: true });
  // Declared sizes are untrusted; the limit counts the bytes that arrive.
  const { maxBuildBytes } = limits(c.env);
  const reserved = await c.env.DB.prepare(
    "UPDATE builds SET uploaded_bytes = uploaded_bytes + ?1 WHERE id = ?2 AND uploaded_bytes + ?1 <= ?3",
  )
    .bind(bytes.byteLength, build.id, maxBuildBytes)
    .run();
  if (reserved.meta.changes === 0) {
    return c.json(
      {
        error: `The Storybook is above the limit of ${maxBuildBytes / 1024 / 1024} MB (MAX_BUILD_MB).`,
      },
      413,
    );
  }
  if (!(await reserveUploadToday(c.env, bytes.byteLength))) {
    await c.env.DB.prepare("UPDATE builds SET uploaded_bytes = uploaded_bytes - ? WHERE id = ?")
      .bind(bytes.byteLength, build.id)
      .run();
    const { uploadBytesPerDay } = limits(c.env);
    return c.json(
      {
        error:
          `Today's upload limit of ${uploadBytesPerDay / 1024 / 1024} MB is reached. Uploads resume at ` +
          "00:00 UTC; raise UPLOAD_MB_PER_DAY to allow more.",
      },
      429,
    );
  }
  await c.env.BUCKET.put(keys.file(build.project_id, hash), bytes);
  await c.env.DB.prepare(
    "INSERT OR IGNORE INTO files (project_id, hash, size, last_used_at) VALUES (?, ?, ?, ?)",
  )
    .bind(build.project_id, hash, bytes.byteLength, now())
    .run();
  return c.json({ ok: true });
});

const SUPERSEDED = "Superseded by build #";

async function supersedeOlderBuilds(env: Env, build: BuildRow): Promise<void> {
  const { results } = await env.DB.prepare(
    `UPDATE builds SET status = 'failed', error = ?1, finished_at = ?2
     WHERE project_id = ?3 AND branch = ?4 AND number < ?6 AND status IN ('capturing', 'comparing')
       AND (branch != (SELECT default_branch FROM projects WHERE id = ?3) OR pr_number IS ?5)
       AND (pr_number IS NULL OR ?5 IS NULL OR pr_number = ?5)
     RETURNING id`,
  )
    .bind(
      `${SUPERSEDED}${build.number}`,
      now(),
      build.project_id,
      build.branch,
      build.pr_number,
      build.number,
    )
    .all<{ id: string }>();
  for (const { id } of results) {
    try {
      await (await env.CAPTURE_WORKFLOW.get(id)).terminate();
    } catch (err) {
      // Capture steps also stop when the build is no longer capturing.
      console.warn(`Could not terminate workflow ${id}`, err);
    }
  }
}

async function claimUploadingBuild(env: Env, id: string): Promise<boolean> {
  const claimed = await env.DB.prepare(
    "UPDATE builds SET status = 'capturing', capture_key = ? WHERE id = ? AND status = 'uploading'",
  )
    .bind(randomHex(16), id)
    .run();
  return claimed.meta.changes > 0;
}

async function imagesAboveLimit(env: Env, project: ProjectRow, manifest: Manifest): Promise<string | null> {
  if (project.capture !== "images") return null;
  const { maxBuildBytes } = limits(env);
  const bytes = await bytesToStore(env, project.id, manifest);
  if (bytes <= maxBuildBytes) return null;
  return (
    `The images of this build are ${Math.ceil(bytes / 1024 / 1024)} MB, counting an image once for each ` +
    `name, above the limit of ${maxBuildBytes / 1024 / 1024} MB (MAX_BUILD_MB).`
  );
}

ci.post("/builds/:id/finalize", async (c) => {
  const build = await ciBuild(c, c.req.param("id"));
  if (!build) return c.json({ error: "Build not found" }, 404);
  if (build.status !== "uploading") return c.json({ ok: true, url: buildUrl(build) });

  const manifest = (await getManifest(c.env, build.id)) ?? {};
  const { results } = await c.env.DB.prepare(
    `SELECT value AS hash FROM json_each(?)
     WHERE value NOT IN (SELECT hash FROM files WHERE project_id = ?)`,
  )
    .bind(JSON.stringify([...new Set(Object.values(manifest))]), build.project_id)
    .all<{ hash: string }>();
  if (results.length > 0) {
    return c.json(
      {
        error: `${results.length} files have not been uploaded`,
        missing: results.map((r) => r.hash),
      },
      409,
    );
  }
  const tooLarge = await imagesAboveLimit(c.env, c.var.project, manifest);
  if (tooLarge) return c.json({ error: tooLarge }, 413);

  if (await claimUploadingBuild(c.env, build.id)) await startCapture(c.env, build);
  return c.json({ ok: true, url: buildUrl(build) });
});

async function workflowExists(env: Env, id: string): Promise<boolean> {
  try {
    await env.CAPTURE_WORKFLOW.get(id);
    return true;
  } catch {
    return false;
  }
}

/** A build left capturing without an instance would never finish, so a failed start hands it back to finalize. */
async function startCapture(env: Env, build: BuildRow): Promise<void> {
  const id = build.id;
  try {
    await supersedeOlderBuilds(env, build);
    await env.CAPTURE_WORKFLOW.create({ id, params: { buildId: id } });
  } catch (err) {
    if (await workflowExists(env, id)) return;
    await env.DB.prepare("UPDATE builds SET status = 'uploading' WHERE id = ? AND status = 'capturing'")
      .bind(id)
      .run();
    throw err;
  }
}

ci.get("/builds/:id", async (c) => {
  const build = await ciBuild(c, c.req.param("id"));
  if (!build) return c.json({ error: "Build not found" }, 404);
  return c.json({
    id: build.id,
    number: build.number,
    status: build.status,
    error: build.error,
    superseded: build.status === "failed" && Boolean(build.error?.startsWith(SUPERSEDED)),
    url: buildUrl(build),
    counts: await countSnapshots(c.env, build.id),
  });
});

app.route("/api/ci", ci);

function storybookFilePath(encoded: string): string | null {
  try {
    return decodeURIComponent(encoded) || "index.html";
  } catch {
    return null;
  }
}

async function serveStorybookFile(
  c: Context<App>,
  build: { id: string; project_id: string },
  prefix: string,
  cacheControl: string,
): Promise<Response> {
  const path = storybookFilePath(new URL(c.req.url).pathname.slice(prefix.length));
  if (path === null) return c.text("Not found", 404);
  const manifest = await getManifest(c.env, build.id);
  const hash = manifest?.[path];
  if (!hash) return c.text("Not found", 404);
  if (c.req.header("if-none-match") === `"${hash}"`) return c.body(null, 304);
  const obj = await c.env.BUCKET.get(keys.file(build.project_id, hash));
  if (!obj) return c.text("Not found", 404);

  const headers = new Headers({
    "content-type": contentTypeFor(path),
    etag: `"${hash}"`,
    "cache-control": cacheControl,
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex",
  });
  // Untrusted HTML on this host: CSP sandbox (opaque origin) so scripts cannot use the session.
  // A story can read its URL, so the capture link is sandboxed too.
  headers.set(
    "content-security-policy",
    "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads",
  );
  headers.set("access-control-allow-origin", "*");
  return new Response(obj.body, { headers });
}

/** A build of a project that captures a Storybook; a build of an images project has none to serve. */
async function storybookBuild(env: Env, buildId: string): Promise<{ id: string; project_id: string } | null> {
  return env.DB.prepare(
    `SELECT b.id, b.project_id FROM builds b JOIN projects p ON p.id = b.project_id
     WHERE b.id = ? AND p.capture = 'storybook'`,
  )
    .bind(buildId)
    .first<{ id: string; project_id: string }>();
}

const storybookUrlOf = (project: ProjectRow, url: string) => (project.capture === "storybook" ? url : null);

app.get("/_sb/:buildId/:token/*", async (c) => {
  const { buildId, token } = c.req.param();
  const lifetime = await viewTokenLifetime(c.env, buildId, token);
  if (lifetime === null) return c.text("Not found", 404);
  if (lifetime <= 0) {
    return c.text("This link to the Storybook has expired. Open the Storybook again from collima.", 403);
  }
  const build = await storybookBuild(c.env, buildId);
  if (!build) return c.text("Not found", 404);
  const maxAge = Math.min(86_400, Math.floor(lifetime / 1000));
  return serveStorybookFile(c, build, `/_sb/${buildId}/${token}/`, `private, max-age=${maxAge}`);
});

app.get("/_capture/:buildId/:token/*", async (c) => {
  const { buildId, token } = c.req.param();
  const build = await c.env.DB.prepare(
    `SELECT b.id, b.project_id, b.capture_key FROM builds b JOIN projects p ON p.id = b.project_id
     WHERE b.id = ? AND b.status = 'capturing' AND p.capture = 'storybook'`,
  )
    .bind(buildId)
    .first<{ id: string; project_id: string; capture_key: string | null }>();
  if (!build?.capture_key) return c.text("Not found", 404);
  if (!(await safeEqual(token, await captureToken(c.env, buildId, build.capture_key)))) {
    return c.text("Not found", 404);
  }
  return serveStorybookFile(c, build, `/_capture/${buildId}/${token}/`, "no-store");
});

const requireUser = createMiddleware<App>(async (c, next) => {
  const identity = await resolveIdentity(c);
  if (!identity) return c.json({ error: "Not signed in" }, 401);
  c.set("identity", identity);
  await next();
});

app.use("/img/*", requireUser);
app.get("/img/:buildId/:snapshotId/:kind", async (c) => {
  const { buildId, snapshotId, kind } = c.req.param();
  if (!/^\d+$/.test(snapshotId) || !IMAGE_KINDS.includes(kind as ImageKind)) return c.text("Not found", 404);
  const id = Number(snapshotId);
  const exists = await c.env.DB.prepare("SELECT 1 FROM snapshots WHERE id = ? AND build_id = ?")
    .bind(id, buildId)
    .first();
  if (!exists) return c.text("Not found", 404);
  const obj = await c.env.BUCKET.get(keys.snapshotImage(buildId, id, kind as ImageKind));
  if (!obj) return c.text("Not found", 404);
  return new Response(obj.body, {
    headers: {
      "content-type": "image/png",
      "cache-control": "private, max-age=31536000, immutable",
    },
  });
});

const api = new Hono<App>();
// Access sends its cookie cross-site; refuse a write whose Origin is another site.
api.use("*", async (c, next) => {
  const origin = c.req.header("origin");
  if (!/^(GET|HEAD|OPTIONS)$/.test(c.req.method) && origin && origin !== new URL(c.req.url).origin) {
    return c.json({ error: "Requests from other sites are not allowed" }, 403);
  }
  await next();
});
api.use("*", requireUser);

function publicProject(p: ProjectRow) {
  return {
    id: p.id,
    name: p.name,
    repo: p.repo,
    defaultBranch: p.default_branch,
    capture: p.capture,
    createdAt: p.created_at,
  };
}

function publicBuild(b: BuildRow) {
  return {
    id: b.id,
    projectId: b.project_id,
    number: b.number,
    branch: b.branch,
    commit: b.commit_sha,
    message: b.commit_message,
    pr: b.pr_number,
    baseBranch: b.base_branch,
    baselineBuildId: b.baseline_build_id,
    status: b.status,
    viewports: JSON.parse(b.viewports) as number[],
    error: b.error,
    createdAt: b.created_at,
    finishedAt: b.finished_at,
  };
}

function publicSnapshot(s: SnapshotRow) {
  return {
    id: s.id,
    storyId: s.story_id,
    title: s.title,
    name: s.name,
    viewport: s.viewport,
    status: s.status,
    image: s.image_hash,
    baseline: s.baseline_hash,
    diff: s.diff_hash,
    diffPixels: s.diff_pixels,
    width: s.width,
    height: s.height,
    review: s.review,
    reviewedBy: s.reviewed_by,
    error: s.error,
  };
}

function publicBuildPage(page: BuildPage) {
  return {
    builds: page.builds.map((build) => ({
      ...publicBuild(build),
      total: build.total,
      changes: build.changes,
      outdated: Boolean(build.outdated),
    })),
    next: page.next,
  };
}

app.get("/api/demo", async (c) => {
  const projects = await listDemoProjects(c.env);
  if (!projects) return c.json({ error: "Demo not found" }, 404);
  return c.json({
    projects: projects.map((p) => ({
      ...publicProject(p),
      buildCount: p.build_count,
      lastStatus: p.last_status,
      lastBuildAt: p.last_build_at,
    })),
  });
});

app.get("/api/demo/projects/:id", async (c) => {
  const parsed = parseBuildQuery(c.req.query());
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const data = await readDemoProject(c.env, c.req.param("id"), parsed.query);
  if (!data) return c.json({ error: "Demo project not found" }, 404);
  return c.json({ project: publicProject(data.project), ...publicBuildPage(data) });
});

app.get("/api/demo/builds/:id", async (c) => {
  const data = await readDemoBuild(c.env, c.req.param("id"));
  if (!data) return c.json({ error: "Build not found" }, 404);
  return c.json({
    project: publicProject(data.project),
    build: publicBuild(data.build),
    baseline: data.baseline,
    newerBuild: await newerBuildOf(c.env, data.build.id),
    counts: await countSnapshots(c.env, data.build.id),
    storybookUrl: storybookUrlOf(data.project, `/api/demo/builds/${data.build.id}/storybook`),
    snapshots: data.snapshots.map(publicSnapshot),
  });
});

app.get("/api/demo/img/:buildId/:snapshotId/:kind", async (c) => {
  const { buildId, snapshotId, kind } = c.req.param();
  if (!/^\d+$/.test(snapshotId) || !IMAGE_KINDS.includes(kind as ImageKind)) return c.text("Not found", 404);
  const object = await readDemoImage(c.env, buildId, Number(snapshotId), kind as ImageKind);
  if (!object) return c.text("Not found", 404);
  return new Response(object.body, {
    headers: {
      "content-type": "image/png",
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
});

app.get("/api/demo/projects/:id/storybook", async (c) => {
  const buildId = await latestDemoStorybookBuildId(c.env, c.req.param("id"), c.req.query("branch"));
  if (!buildId) return c.json({ error: "Demo build not found" }, 404);
  return c.redirect(`${await storybookPath(c.env, buildId)}index.html`);
});

app.get("/api/demo/builds/:id/storybook", async (c) => {
  const buildId = await demoStorybookBuildId(c.env, c.req.param("id"));
  if (!buildId) return c.json({ error: "Build not found" }, 404);
  return c.redirect(`${await storybookPath(c.env, buildId)}index.html`);
});

api.get("/projects", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT p.*, ${PROJECT_BUILD_SUMMARY} FROM projects p ORDER BY p.created_at DESC`,
  ).all<
    ProjectRow & {
      build_count: number;
      last_status: string | null;
      last_build_at: number | null;
    }
  >();
  return c.json({
    projects: results.map((p) => ({
      ...publicProject(p),
      buildCount: p.build_count,
      lastStatus: p.last_status,
      lastBuildAt: p.last_build_at,
    })),
    githubReporting: Boolean(c.env.GITHUB_TOKEN),
    usage: {
      browserMinutesToday: Math.round((await browserMsToday(c.env)) / 6000) / 10,
      browserMinutesPerDay: limits(c.env).browserMinutesPerDay,
      retentionDays: limits(c.env).retentionDays,
    },
  });
});

function captureKindOf(value: unknown): CaptureKind {
  if (value === undefined || value === null) return "storybook";
  if (CAPTURE_KINDS.includes(value as CaptureKind)) return value as CaptureKind;
  throw badRequest(`capture must be one of ${CAPTURE_KINDS.join(", ")}`);
}

api.post("/projects", async (c) => {
  const body = await readJson(c);
  const id = optionalString(body.id, "ID", 63)?.trim() ?? "";
  if (!PROJECT_ID_RE.test(id)) {
    return c.json({ error: "ID must be lowercase letters, digits and hyphens" }, 400);
  }
  const name = optionalString(body.name, "name", 100)?.trim() || id;
  const defaultBranch = optionalString(body.defaultBranch, "defaultBranch", 255)?.trim() || "main";
  const repo = optionalString(body.repo, "repo", 200)?.trim() || null;
  if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    return c.json({ error: "Repository must look like owner/name" }, 400);
  }
  const capture = captureKindOf(body.capture);
  const token = `vrt_${randomHex(24)}`;
  try {
    await c.env.DB.prepare(
      `INSERT INTO projects (id, name, repo, default_branch, token_hash, capture, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(id, name, repo, defaultBranch, await sha256Hex(token), capture, now())
      .run();
  } catch (err) {
    if (String(err).includes("UNIQUE"))
      return c.json({ error: "A project with this ID already exists" }, 409);
    throw err;
  }
  // Returned once; only the hash is stored.
  return c.json({ id, token });
});

api.post("/projects/:id/token", async (c) => {
  const token = `vrt_${randomHex(24)}`;
  const res = await c.env.DB.prepare("UPDATE projects SET token_hash = ? WHERE id = ?")
    .bind(await sha256Hex(token), c.req.param("id"))
    .run();
  if (res.meta.changes === 0) return c.json({ error: "Project not found" }, 404);
  return c.json({ token });
});

api.get("/projects/:id", async (c) => {
  const parsed = parseBuildQuery(c.req.query());
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const project = await c.env.DB.prepare("SELECT * FROM projects WHERE id = ?")
    .bind(c.req.param("id"))
    .first<ProjectRow>();
  if (!project) return c.json({ error: "Project not found" }, 404);
  const page = await listBuilds(c.env, project.id, parsed.query);
  return c.json({ project: publicProject(project), ...publicBuildPage(page) });
});

api.get("/projects/:id/storybook", async (c) => {
  const project = await c.env.DB.prepare("SELECT * FROM projects WHERE id = ?")
    .bind(c.req.param("id"))
    .first<ProjectRow>();
  if (!project) return c.json({ error: "Project not found" }, 404);
  if (project.capture !== "storybook") return c.json({ error: "This project has no Storybook" }, 404);
  const branch = c.req.query("branch") || project.default_branch;
  const build = await c.env.DB.prepare(
    `SELECT id FROM builds WHERE project_id = ? AND branch = ? AND status != 'uploading'
       AND (branch != ? OR pr_number IS NULL)
     ORDER BY number DESC LIMIT 1`,
  )
    .bind(project.id, branch, project.default_branch)
    .first<{ id: string }>();
  if (!build) return c.json({ error: `No build on branch ${branch} yet` }, 404);
  return c.redirect(`${await storybookPath(c.env, build.id)}index.html`);
});

/** The UI links here rather than to the Storybook, whose link expires while a page stays open. */
api.get("/builds/:id/storybook", async (c) => {
  const build = await storybookBuild(c.env, c.req.param("id"));
  if (!build) return c.json({ error: "Build not found" }, 404);
  return c.redirect(`${await storybookPath(c.env, build.id)}index.html`);
});

api.get("/builds/:id", async (c) => {
  const build = await c.env.DB.prepare("SELECT * FROM builds WHERE id = ?")
    .bind(c.req.param("id"))
    .first<BuildRow>();
  if (!build) return c.json({ error: "Build not found" }, 404);
  const project = await c.env.DB.prepare("SELECT * FROM projects WHERE id = ?")
    .bind(build.project_id)
    .first<ProjectRow>();
  if (!project) return c.json({ error: "Build not found" }, 404);
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM snapshots WHERE build_id = ? ORDER BY title, name, viewport",
  )
    .bind(build.id)
    .all<SnapshotRow>();
  const baseline = build.baseline_build_id
    ? await c.env.DB.prepare("SELECT id, number, branch FROM builds WHERE id = ?")
        .bind(build.baseline_build_id)
        .first<{ id: string; number: number; branch: string }>()
    : null;
  return c.json({
    project: publicProject(project),
    build: publicBuild(build),
    baseline,
    newerBuild: await newerBuildOf(c.env, build.id),
    counts: await countSnapshots(c.env, build.id),
    storybookUrl: storybookUrlOf(project, `/api/builds/${build.id}/storybook`),
    snapshots: results.map(publicSnapshot),
  });
});

function snapshotIdsOf(value: unknown): number[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value) && value.every(Number.isInteger)) return value;
  throw badRequest("snapshotIds must be a list of snapshot ids");
}

function reviewOf(value: unknown): "accepted" | "rejected" | null {
  if (value === undefined || value === null) return null;
  if (value === "accepted" || value === "rejected") return value;
  throw badRequest("review must be accepted, rejected or null");
}

api.post("/builds/:id/review", async (c) => {
  const body = await readJson(c);
  const snapshotIds = snapshotIdsOf(body.snapshotIds);
  const review = reviewOf(body.review);
  const build = await c.env.DB.prepare("SELECT * FROM builds WHERE id = ?")
    .bind(c.req.param("id"))
    .first<BuildRow>();
  if (!build) return c.json({ error: "Build not found" }, 404);
  if (!isReviewable(build)) return c.json({ error: `A ${build.status} build cannot be reviewed` }, 409);
  const newer = await newerBuildOf(c.env, build.id);
  if (newer) {
    return c.json({ error: `Build #${newer.number} is newer on this branch: review that one` }, 409);
  }
  const settled = await reviewSnapshots(c.env, build.id, {
    snapshotIds,
    review,
    reviewer: c.var.identity.name,
  });
  return c.json({ status: settled.status });
});

// Any signed-in user may revoke any token; the token acts as its creator.

api.get("/tokens", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM api_tokens ORDER BY created_at DESC",
  ).all<ApiTokenRow>();
  return c.json({
    tokens: results.map((row) => ({
      id: row.id,
      name: row.name,
      owner: row.owner_name,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
    })),
  });
});

api.post("/tokens", async (c) => {
  const body = await readJson(c);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 100) return c.json({ error: "Name must be 1 to 100 characters" }, 400);
  const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM api_tokens").first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_API_TOKENS) {
    return c.json(
      {
        error: `There are already ${MAX_API_TOKENS} tokens. Revoke one first.`,
      },
      409,
    );
  }
  const id = randomHex(8);
  const token = `${MCP_TOKEN_PREFIX}${randomHex(24)}`;
  await c.env.DB.prepare(
    `INSERT INTO api_tokens (id, name, token_hash, can_review, owner_sub, owner_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, name, await sha256Hex(token), 0, c.var.identity.sub, c.var.identity.name, now())
    .run();
  // Returned once; only the hash is stored.
  return c.json({ id, token });
});

api.delete("/tokens/:id", async (c) => {
  const res = await c.env.DB.prepare("DELETE FROM api_tokens WHERE id = ?").bind(c.req.param("id")).run();
  if (res.meta.changes === 0) return c.json({ error: "Token not found" }, 404);
  return c.json({ ok: true });
});

app.route("/api", api);
app.route("/mcp", mcp);
app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
