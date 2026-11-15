import { Hono } from "hono";
import type { AppEnv } from "./auth";
import type { ApiTokenRow, BuildRow, Env, ProjectRow, SnapshotRow } from "./env";
import { buildUrl, countSnapshots, isReviewable, reviewSnapshots } from "./pipeline";
import { keys, storybookToken } from "./storage";
import { now, sha256Hex } from "./util";

/**
 * Model Context Protocol endpoint (Streamable HTTP, stateless, JSON responses), so that coding
 * agents can read build results, look at the screenshots and, if their token allows, review them.
 *
 * Implemented directly on JSON-RPC: the server only offers tools, which needs four methods.
 */

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
/** Larger images are described instead of inlined; agents have limited room for them. */
const MAX_INLINE_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_LISTED_SNAPSHOTS = 200;
const MAX_BATCH = 20;

export const MCP_TOKEN_PREFIX = "vrt_mcp_";
/** How often, at most, the time a token was last used is written down. */
const LAST_USED_RESOLUTION_MS = 60 * 60 * 1000;

/**
 * Who is calling: an MCP token, created by a signed-in user in the review UI. It reads every
 * project, like its owner, and reviews in the owner's name if it was created with that right.
 * Upload tokens are not accepted here, so the credential CI holds cannot read or review.
 */
interface Scope {
  canReview: boolean;
  owner: string;
}

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

class ToolError extends Error {}

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Only offered to tokens that may review. */
  review?: boolean;
  run(ctx: { env: Env; scope: Scope; origin: string }, args: Record<string, unknown>): Promise<Content[]>;
}

const text = (value: unknown): Content[] => [
  { type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) },
];

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

const str = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

function summarizeBuild(b: BuildRow) {
  return {
    id: b.id,
    project: b.project_id,
    number: b.number,
    branch: b.branch,
    commit: b.commit_sha,
    message: b.commit_message,
    pullRequest: b.pr_number,
    status: b.status,
    error: b.error,
    createdAt: new Date(b.created_at).toISOString(),
    url: buildUrl(b),
  };
}

function summarizeSnapshot(s: SnapshotRow) {
  return {
    id: s.id,
    storyId: s.story_id,
    title: s.title,
    name: s.name,
    viewport: s.viewport,
    status: s.status,
    review: s.review,
    reviewedBy: s.reviewed_by,
    diffPixels: s.diff_pixels,
    width: s.width,
    height: s.height,
    error: s.error,
  };
}

/** The project a call is about: the named one, or the only one there is. */
async function projectId(env: Env, args: Record<string, unknown>): Promise<string> {
  const requested = str(args.project);
  if (requested) return requested;
  const { results } = await env.DB.prepare("SELECT id FROM projects LIMIT 2").all<{ id: string }>();
  if (results.length === 1 && results[0]) return results[0].id;
  throw new ToolError("project is required. Call list_projects to see the project ids.");
}

async function loadBuild(env: Env, id: unknown): Promise<BuildRow> {
  const buildId = str(id);
  if (!buildId) throw new ToolError("buildId is required");
  const build = await env.DB.prepare("SELECT * FROM builds WHERE id = ?").bind(buildId).first<BuildRow>();
  if (!build) throw new ToolError(`Build ${buildId} not found`);
  return build;
}

const TOOLS: Tool[] = [
  {
    name: "list_projects",
    description: "List the projects (one per Storybook) of this deployment.",
    inputSchema: { type: "object", properties: {} },
    async run({ env }) {
      const { results } = await env.DB.prepare(
        "SELECT * FROM projects ORDER BY created_at DESC",
      ).all<ProjectRow>();
      return text(
        results.map((p) => ({ id: p.id, name: p.name, repository: p.repo, defaultBranch: p.default_branch })),
      );
    },
  },
  {
    name: "list_builds",
    description:
      "List the visual test builds of a project, newest first. Filter by branch, pull request or " +
      "commit to find the build of the change you are working on. Statuses: passed (no visual " +
      "changes), pending (changes wait for a human review), accepted, rejected, failed, or " +
      "uploading/capturing/comparing while the build is still running.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project id. Optional when there is only one project." },
        branch: { type: "string" },
        pullRequest: { type: "integer" },
        commit: { type: "string", description: "Commit SHA or a prefix of it." },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
    },
    async run({ env }, args) {
      const filters = ["b.project_id = ?"];
      const values: unknown[] = [await projectId(env, args)];
      if (str(args.branch)) {
        filters.push("b.branch = ?");
        values.push(str(args.branch));
      }
      if (Number.isInteger(args.pullRequest)) {
        filters.push("b.pr_number = ?");
        values.push(args.pullRequest);
      }
      const commit = str(args.commit);
      if (commit) {
        filters.push("substr(b.commit_sha, 1, ?) = ?");
        values.push(commit.length, commit);
      }
      const limit = Math.min(Math.max(Number(args.limit) || 10, 1), 50);
      const { results } = await env.DB.prepare(
        `SELECT b.*,
           (SELECT COUNT(*) FROM snapshots s WHERE s.build_id = b.id AND s.status != 'removed') AS total,
           (SELECT COUNT(*) FROM snapshots s
            WHERE s.build_id = b.id AND s.status IN ('changed', 'new', 'removed')) AS changes
         FROM builds b WHERE ${filters.join(" AND ")} ORDER BY b.number DESC LIMIT ?`,
      )
        .bind(...values, limit)
        .all<BuildRow & { total: number; changes: number }>();
      return text(results.map((b) => ({ ...summarizeBuild(b), snapshots: b.total, changes: b.changes })));
    },
  },
  {
    name: "get_build",
    description:
      "Get one build: its status, the counts per kind of change, the build it was compared with, " +
      "and every snapshot that is not unchanged (changed, new, removed, or failed to render). " +
      "Use get_snapshot to look at the images of one of them.",
    inputSchema: {
      type: "object",
      properties: { buildId: { type: "string" } },
      required: ["buildId"],
    },
    async run({ env, origin }, args) {
      const build = await loadBuild(env, args.buildId);
      const { results } = await env.DB.prepare(
        `SELECT * FROM snapshots WHERE build_id = ? AND status NOT IN ('unchanged', 'queued', 'captured')
         ORDER BY title, name, viewport LIMIT ?`,
      )
        .bind(build.id, MAX_LISTED_SNAPSHOTS + 1)
        .all<SnapshotRow>();
      const baseline = build.baseline_build_id
        ? await env.DB.prepare("SELECT id, number, branch FROM builds WHERE id = ?")
            .bind(build.baseline_build_id)
            .first<{ id: string; number: number; branch: string }>()
        : null;
      return text({
        ...summarizeBuild(build),
        baseBranch: build.base_branch,
        viewports: JSON.parse(build.viewports),
        baseline,
        counts: await countSnapshots(env, build.id),
        storybookUrl: `${origin}/_sb/${build.id}/${await storybookToken(env, build.id, "view")}/index.html`,
        snapshots: results.slice(0, MAX_LISTED_SNAPSHOTS).map(summarizeSnapshot),
        truncated: results.length > MAX_LISTED_SNAPSHOTS,
      });
    },
  },
  {
    name: "get_snapshot",
    description:
      "Look at one snapshot: returns its details and the images as PNG — `current` (this build), " +
      "`baseline` (what it was compared with) and `diff` (changed pixels in magenta on a " +
      "transparent background). Ask only for the images you need; they can be large.",
    inputSchema: {
      type: "object",
      properties: {
        snapshotId: { type: "integer" },
        images: {
          type: "array",
          items: { type: "string", enum: ["current", "baseline", "diff"] },
          description: "Defaults to every image the snapshot has.",
        },
      },
      required: ["snapshotId"],
    },
    async run({ env, origin }, args) {
      if (!Number.isInteger(args.snapshotId)) throw new ToolError("snapshotId is required");
      const snapshot = await env.DB.prepare("SELECT * FROM snapshots WHERE id = ?")
        .bind(args.snapshotId)
        .first<SnapshotRow>();
      if (!snapshot) throw new ToolError(`Snapshot ${args.snapshotId} not found`);
      const build = await loadBuild(env, snapshot.build_id);

      const hashes = {
        current: snapshot.image_hash,
        baseline: snapshot.baseline_hash,
        diff: snapshot.diff_hash,
      };
      const wanted = Array.isArray(args.images) && args.images.length > 0 ? args.images : Object.keys(hashes);
      const token = await storybookToken(env, build.id, "view");
      const content = text({
        ...summarizeSnapshot(snapshot),
        buildId: build.id,
        buildUrl: buildUrl(build),
        storyUrl: `${origin}/_sb/${build.id}/${token}/iframe.html?id=${encodeURIComponent(snapshot.story_id)}&viewMode=story`,
      });
      for (const kind of ["current", "baseline", "diff"] as const) {
        const hash = hashes[kind];
        if (!wanted.includes(kind) || !hash) continue;
        const object = await env.BUCKET.get(keys.image(build.project_id, hash));
        if (!object) {
          content.push(...text(`${kind}: the image is no longer stored.`));
        } else if (object.size > MAX_INLINE_IMAGE_BYTES) {
          content.push(
            ...text(
              `${kind}: the image is ${Math.round(object.size / 1024)} KB, too large to show here. Open ${buildUrl(build)} instead.`,
            ),
          );
        } else {
          content.push(...text(`${kind}:`), {
            type: "image",
            data: base64(new Uint8Array(await object.arrayBuffer())),
            mimeType: "image/png",
          });
        }
      }
      return content;
    },
  },
  {
    name: "review_snapshots",
    description:
      "Accept or reject visual changes of a build, in the name of the person who created this " +
      "token. Without snapshotIds the verdict applies to every change that has no verdict yet. " +
      "`undo` withdraws the verdict of the given snapshots. Accepting makes the changes the " +
      "baseline for the next builds, so only do this when the user asked for it.",
    review: true,
    inputSchema: {
      type: "object",
      properties: {
        buildId: { type: "string" },
        review: { type: "string", enum: ["accepted", "rejected", "undo"] },
        snapshotIds: { type: "array", items: { type: "integer" } },
      },
      required: ["buildId", "review"],
    },
    async run({ env, scope }, args) {
      const build = await loadBuild(env, args.buildId);
      if (!isReviewable(build)) throw new ToolError(`A ${build.status} build cannot be reviewed`);
      const review = args.review;
      if (review !== "accepted" && review !== "rejected" && review !== "undo") {
        throw new ToolError("review must be accepted, rejected or undo");
      }
      const ids = Array.isArray(args.snapshotIds) ? args.snapshotIds.filter(Number.isInteger) : undefined;
      if (review === "undo" && !ids?.length) throw new ToolError("undo needs snapshotIds");
      const settled = await reviewSnapshots(env, build.id, {
        snapshotIds: ids as number[] | undefined,
        review: review === "undo" ? null : review,
        reviewer: `${scope.owner} (via MCP)`,
      });
      return text({
        status: settled.status,
        counts: await countSnapshots(env, build.id),
        url: buildUrl(settled),
      });
    },
  },
];

const INSTRUCTIONS =
  "Visual regression test results for Storybook. A build is one upload of a Storybook; its " +
  "snapshots are screenshots of every story, compared with a baseline build. Typical use: " +
  "list_builds for the branch or pull request you are working on, get_build to see what changed, " +
  "get_snapshot to look at a change and judge whether it is intended.";

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const result = (id: RpcRequest["id"], value: unknown) => ({ jsonrpc: "2.0", id, result: value });
const rpcError = (id: RpcRequest["id"], code: number, message: string) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

async function handle(env: Env, scope: Scope, origin: string, msg: RpcRequest) {
  if (msg?.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return rpcError(msg?.id, -32600, "Invalid request");
  }
  // Notifications get no response.
  if (msg.id === undefined || msg.id === null) return null;
  const tools = TOOLS.filter((tool) => scope.canReview || !tool.review);

  switch (msg.method) {
    case "initialize": {
      const requested = msg.params?.protocolVersion;
      return result(msg.id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(requested as string) ? requested : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "vrt-service", version: "0.1.0" },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return result(msg.id, {});
    case "tools/list":
      return result(msg.id, {
        tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      });
    case "tools/call": {
      const tool = tools.find((candidate) => candidate.name === msg.params?.name);
      if (!tool) return rpcError(msg.id, -32602, `Unknown tool: ${String(msg.params?.name)}`);
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      try {
        return result(msg.id, { content: await tool.run({ env, scope, origin }, args), isError: false });
      } catch (err) {
        // Problems the model can act on are tool results; anything else is a server error.
        if (!(err instanceof ToolError)) throw err;
        return result(msg.id, { content: text(err.message), isError: true });
      }
    }
    default:
      return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

async function authenticate(env: Env, header: string | undefined): Promise<Scope | null> {
  const token = header?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token?.startsWith(MCP_TOKEN_PREFIX)) return null;
  const row = await env.DB.prepare("SELECT * FROM api_tokens WHERE token_hash = ?")
    .bind(await sha256Hex(token))
    .first<ApiTokenRow>();
  if (!row) return null;
  if ((row.last_used_at ?? 0) < now() - LAST_USED_RESOLUTION_MS) {
    await env.DB.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?").bind(now(), row.id).run();
  }
  return { canReview: row.can_review === 1, owner: row.owner_name };
}

export const mcp = new Hono<AppEnv>();

mcp.post("/", async (c) => {
  const scope = await authenticate(c.env, c.req.header("authorization"));
  if (!scope) {
    return c.json(
      { error: "Send an MCP token as a bearer token. Create one under MCP tokens in the review UI." },
      401,
      { "www-authenticate": "Bearer" },
    );
  }
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json(rpcError(null, -32700, "Parse error"), 400);
  }
  const origin = (c.env.PUBLIC_URL || new URL(c.req.url).origin).replace(/\/$/, "");
  const messages = (Array.isArray(body) ? body : [body]) as RpcRequest[];
  if (messages.length > MAX_BATCH) {
    return c.json(rpcError(null, -32600, `A batch may hold at most ${MAX_BATCH} requests`), 400);
  }
  const responses = [];
  for (const msg of messages) {
    const response = await handle(c.env, scope, origin, msg);
    if (response) responses.push(response);
  }
  if (responses.length === 0) return c.body(null, 202);
  return c.json(Array.isArray(body) ? responses : responses[0]);
});

// No server-initiated messages and no sessions: there is nothing to stream or to close.
mcp.all("/", (c) => c.json({ error: "Use POST" }, 405, { allow: "POST" }));
