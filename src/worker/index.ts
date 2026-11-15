import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import {
  type AppEnv,
  authModes,
  githubCallback,
  githubLoginRedirect,
  loginForDevelopment,
  logout,
  resolveIdentity,
} from "./auth";
import type { ApiTokenRow, BuildRow, Env, ProjectRow, SnapshotRow } from "./env";
import { browserMsToday, limits } from "./limits";
import { MCP_TOKEN_PREFIX, mcp } from "./mcp";
import { buildUrl, countSnapshots, getBuild, isReviewable, reviewSnapshots } from "./pipeline";
import { cleanup } from "./retention";
import { getManifest, keys, type Manifest, storybookToken } from "./storage";
import { contentTypeFor, now, randomHex, safeEqual, sha256Hex } from "./util";

export { CaptureWorkflow } from "./workflow";

type App = AppEnv;

const app = new Hono<App>();

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: err instanceof Error ? err.message : "Internal error" }, 500);
});

const HASH_RE = /^[0-9a-f]{64}$/;
const COMMIT_RE = /^[0-9a-f]{7,64}$/i;
const PROJECT_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MAX_FILES = 20_000;
const MAX_FILE_BYTES = 95 * 1024 * 1024;
const MAX_API_TOKENS = 100;

function publicOrigin(env: Env, req: Request): string {
  return (env.PUBLIC_URL || new URL(req.url).origin).replace(/\/$/, "");
}

// ---------------------------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------------------------

app.get("/api/me", async (c) => {
  const identity = await resolveIdentity(c);
  return c.json({ identity, auth: authModes(c.env, c.req.url) });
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

// ---------------------------------------------------------------------------------------------
// CI API (authenticated with a project token)
// ---------------------------------------------------------------------------------------------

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

ci.post("/builds", async (c) => {
  const project = c.var.project;
  const body = await c.req.json<{
    branch?: string;
    commit?: string;
    message?: string;
    pr?: number;
    baseBranch?: string;
    viewports?: number[];
    files?: { path: string; hash: string; size: number }[];
  }>();
  const files = body.files ?? [];
  if (!body.branch || !body.commit) return c.json({ error: "branch and commit are required" }, 400);
  // The commit becomes part of a GitHub API path, so it must be nothing but a SHA.
  if (typeof body.commit !== "string" || !COMMIT_RE.test(body.commit)) {
    return c.json({ error: "commit must be a commit SHA (7 to 64 hex characters)" }, 400);
  }
  if (typeof body.branch !== "string" || body.branch.length > 255) {
    return c.json({ error: "branch must be a string of at most 255 characters" }, 400);
  }
  if (files.length === 0 || files.length > MAX_FILES) {
    return c.json({ error: `files must contain between 1 and ${MAX_FILES} entries` }, 400);
  }
  const { maxBuildBytes } = limits(c.env);
  const totalBytes = files.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
  if (totalBytes > maxBuildBytes) {
    return c.json(
      {
        error:
          `The Storybook is ${Math.ceil(totalBytes / 1024 / 1024)} MB, above the limit of ` +
          `${maxBuildBytes / 1024 / 1024} MB (MAX_BUILD_MB).`,
      },
      413,
    );
  }
  const manifest: Manifest = {};
  for (const f of files) {
    if (typeof f.path !== "string" || !HASH_RE.test(f.hash) || f.path.split("/").includes("..")) {
      return c.json({ error: `Invalid file entry: ${f.path}` }, 400);
    }
    if (f.size > MAX_FILE_BYTES) return c.json({ error: `File too large: ${f.path}` }, 400);
    manifest[f.path.replace(/^\/+/, "")] = f.hash;
  }
  if (!manifest["index.json"] || !manifest["iframe.html"]) {
    return c.json(
      { error: "Not a Storybook build: index.json and iframe.html are required (Storybook 7+)" },
      400,
    );
  }
  const viewports = [...new Set(body.viewports?.length ? body.viewports : [1280])];
  if (viewports.length > 8 || viewports.some((v) => !Number.isInteger(v) || v < 200 || v > 3840)) {
    return c.json({ error: "viewports must be up to 8 integer widths between 200 and 3840" }, 400);
  }

  const id = randomHex(8);
  await c.env.BUCKET.put(keys.manifest(id), JSON.stringify(manifest), {
    httpMetadata: { contentType: "application/json" },
  });
  // Identifies "the same Storybook at the same viewports", whatever the commit.
  const contentHash = await sha256Hex(
    JSON.stringify([Object.entries(manifest).sort(([a], [b]) => (a < b ? -1 : 1)), [...viewports].sort()]),
  );
  const inserted = await c.env.DB.prepare(
    `INSERT INTO builds (id, project_id, number, branch, commit_sha, commit_message, pr_number,
                         base_branch, status, viewports, origin, created_at, content_hash)
     SELECT ?, ?, COALESCE(MAX(number), 0) + 1, ?, ?, ?, ?, ?, 'uploading', ?, ?, ?, ?
     FROM builds WHERE project_id = ?
     RETURNING number`,
  )
    .bind(
      id,
      project.id,
      body.branch,
      body.commit,
      body.message?.slice(0, 500) ?? null,
      Number.isInteger(body.pr) ? body.pr : null,
      body.baseBranch || project.default_branch,
      JSON.stringify(viewports),
      publicOrigin(c.env, c.req.raw),
      now(),
      contentHash,
      project.id,
    )
    .first<{ number: number }>();

  const hashes = [...new Set(Object.values(manifest))];
  // Files this build shares with earlier ones stay alive for another retention period.
  await c.env.DB.prepare(
    `UPDATE files SET last_used_at = ?
     WHERE project_id = ? AND hash IN (SELECT value FROM json_each(?))`,
  )
    .bind(now(), project.id, JSON.stringify(hashes))
    .run();
  const { results } = await c.env.DB.prepare(
    `SELECT value AS hash FROM json_each(?)
     WHERE value NOT IN (SELECT hash FROM files WHERE project_id = ?)`,
  )
    .bind(JSON.stringify(hashes), project.id)
    .all<{ hash: string }>();

  return c.json({
    id,
    number: inserted?.number ?? 0,
    missing: results.map((r) => r.hash),
    url: `${publicOrigin(c.env, c.req.raw)}/builds/${id}`,
  });
});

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
  const stored = await c.env.DB.prepare("SELECT 1 FROM files WHERE project_id = ? AND hash = ?")
    .bind(build.project_id, hash)
    .first();
  if (stored) return c.json({ ok: true });
  // The sizes in the build request are only what the client claimed. Count what really arrives,
  // so that the size limit cannot be passed by declaring small files and sending large ones.
  const { maxBuildBytes } = limits(c.env);
  const reserved = await c.env.DB.prepare(
    "UPDATE builds SET uploaded_bytes = uploaded_bytes + ?1 WHERE id = ?2 AND uploaded_bytes + ?1 <= ?3",
  )
    .bind(bytes.byteLength, build.id, maxBuildBytes)
    .run();
  if (reserved.meta.changes === 0) {
    return c.json(
      { error: `The Storybook is above the limit of ${maxBuildBytes / 1024 / 1024} MB (MAX_BUILD_MB).` },
      413,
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

/**
 * A push that arrives while an older build of the same branch is still capturing makes that
 * older build pointless: stop it so it does not keep burning browser time.
 */
async function supersedeOlderBuilds(env: Env, build: BuildRow): Promise<void> {
  const { results } = await env.DB.prepare(
    `UPDATE builds SET status = 'failed', error = ?, finished_at = ?
     WHERE project_id = ? AND branch = ? AND number < ? AND status IN ('capturing', 'comparing')
     RETURNING id`,
  )
    .bind(`Superseded by build #${build.number}`, now(), build.project_id, build.branch, build.number)
    .all<{ id: string }>();
  for (const { id } of results) {
    try {
      await (await env.CAPTURE_WORKFLOW.get(id)).terminate();
    } catch (err) {
      // The pipeline also checks the build status before each capture step.
      console.warn(`Could not terminate workflow ${id}`, err);
    }
  }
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
      { error: `${results.length} files have not been uploaded`, missing: results.map((r) => r.hash) },
      409,
    );
  }

  // Claim the build first so a concurrent finalize cannot start a second workflow.
  const claimed = await c.env.DB.prepare(
    "UPDATE builds SET status = 'capturing' WHERE id = ? AND status = 'uploading'",
  )
    .bind(build.id)
    .run();
  if (claimed.meta.changes > 0) {
    await supersedeOlderBuilds(c.env, build);
    await c.env.CAPTURE_WORKFLOW.create({ id: build.id, params: { buildId: build.id } });
  }
  return c.json({ ok: true, url: buildUrl(build) });
});

ci.get("/builds/:id", async (c) => {
  const build = await ciBuild(c, c.req.param("id"));
  if (!build) return c.json({ error: "Build not found" }, 404);
  return c.json({
    id: build.id,
    number: build.number,
    status: build.status,
    error: build.error,
    url: buildUrl(build),
    counts: await countSnapshots(c.env, build.id),
  });
});

app.route("/api/ci", ci);

// ---------------------------------------------------------------------------------------------
// Hosted Storybook (capability URL, see storage.ts)
// ---------------------------------------------------------------------------------------------

app.get("/_sb/:buildId/:token/*", async (c) => {
  const { buildId, token } = c.req.param();
  const [viewToken, captureToken] = await Promise.all([
    storybookToken(c.env, buildId, "view"),
    storybookToken(c.env, buildId, "capture"),
  ]);
  if (!(await safeEqual(token, captureToken)) && !(await safeEqual(token, viewToken))) {
    return c.text("Not found", 404);
  }

  const prefix = `/_sb/${buildId}/${token}/`;
  const path = decodeURIComponent(new URL(c.req.url).pathname.slice(prefix.length)) || "index.html";
  const manifest = await getManifest(c.env, buildId);
  const hash = manifest?.[path];
  if (!hash) return c.text("Not found", 404);
  if (c.req.header("if-none-match") === `"${hash}"`) return c.body(null, 304);

  const build = await getBuild(c.env, buildId);
  const obj = await c.env.BUCKET.get(keys.file(build.project_id, hash));
  if (!obj) return c.text("Not found", 404);

  const headers = new Headers({
    "content-type": contentTypeFor(path),
    etag: `"${hash}"`,
    "cache-control": "private, max-age=86400",
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex",
  });
  // Uploaded Storybooks are untrusted HTML on the review site's own hostname. Sandboxing gives
  // them an opaque origin, so their scripts cannot call the review API with a reviewer's session.
  // This holds for the capture link too: a story can read its own URL and send it anywhere, so
  // that link must be no more powerful than the one reviewers get.
  headers.set(
    "content-security-policy",
    "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads",
  );
  headers.set("access-control-allow-origin", "*");
  return new Response(obj.body, { headers });
});

// ---------------------------------------------------------------------------------------------
// Review API (authenticated with a session)
// ---------------------------------------------------------------------------------------------

const requireUser = createMiddleware<App>(async (c, next) => {
  const identity = await resolveIdentity(c);
  if (!identity) return c.json({ error: "Not signed in" }, 401);
  c.set("identity", identity);
  await next();
});

app.use("/img/*", requireUser);
app.get("/img/:projectId/:hash", async (c) => {
  const { projectId, hash } = c.req.param();
  if (!HASH_RE.test(hash)) return c.text("Not found", 404);
  const obj = await c.env.BUCKET.get(keys.image(projectId, hash));
  if (!obj) return c.text("Not found", 404);
  return new Response(obj.body, {
    headers: {
      "content-type": "image/png",
      "cache-control": "private, max-age=31536000, immutable",
    },
  });
});

const api = new Hono<App>();
// Cloudflare Access identifies people by a cookie that browsers may also send on requests made
// by other sites. Browsers name the site a write comes from; refuse it unless it is this one, so
// that another site cannot review or create tokens through a visitor.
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

api.get("/projects", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT p.*, (SELECT COUNT(*) FROM builds b WHERE b.project_id = p.id) AS build_count,
            (SELECT status FROM builds b WHERE b.project_id = p.id ORDER BY number DESC LIMIT 1) AS last_status,
            (SELECT created_at FROM builds b WHERE b.project_id = p.id ORDER BY number DESC LIMIT 1) AS last_build_at
     FROM projects p ORDER BY p.created_at DESC`,
  ).all<ProjectRow & { build_count: number; last_status: string | null; last_build_at: number | null }>();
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

api.post("/projects", async (c) => {
  const body = await c.req.json<{ id?: string; name?: string; repo?: string; defaultBranch?: string }>();
  const id = body.id?.trim() ?? "";
  if (!PROJECT_ID_RE.test(id)) {
    return c.json({ error: "ID must be lowercase letters, digits and hyphens" }, 400);
  }
  const repo = body.repo?.trim() || null;
  if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    return c.json({ error: "Repository must look like owner/name" }, 400);
  }
  const token = `vrt_${randomHex(24)}`;
  try {
    await c.env.DB.prepare(
      "INSERT INTO projects (id, name, repo, default_branch, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
      .bind(
        id,
        body.name?.trim() || id,
        repo,
        body.defaultBranch?.trim() || "main",
        await sha256Hex(token),
        now(),
      )
      .run();
  } catch (err) {
    if (String(err).includes("UNIQUE"))
      return c.json({ error: "A project with this ID already exists" }, 409);
    throw err;
  }
  // The token is only ever shown here; the database keeps a hash.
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
  const project = await c.env.DB.prepare("SELECT * FROM projects WHERE id = ?")
    .bind(c.req.param("id"))
    .first<ProjectRow>();
  if (!project) return c.json({ error: "Project not found" }, 404);
  const { results } = await c.env.DB.prepare(
    `SELECT b.*,
       (SELECT COUNT(*) FROM snapshots s WHERE s.build_id = b.id AND s.status != 'removed') AS total,
       (SELECT COUNT(*) FROM snapshots s WHERE s.build_id = b.id AND s.status IN ('changed', 'new')) AS changes
     FROM builds b WHERE b.project_id = ? ORDER BY b.number DESC LIMIT 100`,
  )
    .bind(project.id)
    .all<BuildRow & { total: number; changes: number }>();
  return c.json({
    project: publicProject(project),
    builds: results.map((b) => ({ ...publicBuild(b), total: b.total, changes: b.changes })),
  });
});

/** Stable link to the Storybook of the newest build on a branch (default: the default branch). */
api.get("/projects/:id/storybook", async (c) => {
  const project = await c.env.DB.prepare("SELECT * FROM projects WHERE id = ?")
    .bind(c.req.param("id"))
    .first<ProjectRow>();
  if (!project) return c.json({ error: "Project not found" }, 404);
  const branch = c.req.query("branch") || project.default_branch;
  const build = await c.env.DB.prepare(
    `SELECT id FROM builds WHERE project_id = ? AND branch = ? AND status != 'uploading'
     ORDER BY number DESC LIMIT 1`,
  )
    .bind(project.id, branch)
    .first<{ id: string }>();
  if (!build) return c.json({ error: `No build on branch ${branch} yet` }, 404);
  return c.redirect(`/_sb/${build.id}/${await storybookToken(c.env, build.id, "view")}/index.html`);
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
    counts: await countSnapshots(c.env, build.id),
    storybookUrl: `/_sb/${build.id}/${await storybookToken(c.env, build.id, "view")}/index.html`,
    snapshots: results.map((s) => ({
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
    })),
  });
});

api.post("/builds/:id/review", async (c) => {
  const build = await c.env.DB.prepare("SELECT * FROM builds WHERE id = ?")
    .bind(c.req.param("id"))
    .first<BuildRow>();
  if (!build) return c.json({ error: "Build not found" }, 404);
  if (!isReviewable(build)) return c.json({ error: `A ${build.status} build cannot be reviewed` }, 409);
  const body = await c.req.json<{ snapshotIds?: number[]; review?: "accepted" | "rejected" | null }>();
  const review = body.review ?? null;
  if (review !== null && review !== "accepted" && review !== "rejected") {
    return c.json({ error: "review must be accepted, rejected or null" }, 400);
  }
  const settled = await reviewSnapshots(c.env, build.id, {
    snapshotIds: body.snapshotIds,
    review,
    reviewer: c.var.identity.name,
  });
  return c.json({ status: settled.status });
});

// MCP tokens. Everyone who is signed in has the same rights, so anyone can revoke any token;
// a token acts in the name of whoever created it.

api.get("/tokens", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM api_tokens ORDER BY created_at DESC",
  ).all<ApiTokenRow>();
  return c.json({
    tokens: results.map((row) => ({
      id: row.id,
      name: row.name,
      canReview: row.can_review === 1,
      owner: row.owner_name,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
    })),
  });
});

api.post("/tokens", async (c) => {
  const body = await c.req.json<{ name?: string; canReview?: boolean }>();
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 100) return c.json({ error: "Name must be 1 to 100 characters" }, 400);
  const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM api_tokens").first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_API_TOKENS) {
    return c.json({ error: `There are already ${MAX_API_TOKENS} tokens. Revoke one first.` }, 409);
  }
  const id = randomHex(8);
  const token = `${MCP_TOKEN_PREFIX}${randomHex(24)}`;
  await c.env.DB.prepare(
    `INSERT INTO api_tokens (id, name, token_hash, can_review, owner_sub, owner_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      name,
      await sha256Hex(token),
      body.canReview === true ? 1 : 0,
      c.var.identity.sub,
      c.var.identity.name,
      now(),
    )
    .run();
  // The token is only ever shown here; the database keeps a hash.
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

export default {
  fetch: app.fetch,
  /** Daily cron: delete builds past the retention period and whatever only they used. */
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(cleanup(env).then((result) => console.log("retention", JSON.stringify(result))));
  },
} satisfies ExportedHandler<Env>;
