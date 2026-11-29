import type { BuildRow, Env, ProjectRow } from "./env";

export interface Counts {
  total: number;
  unchanged: number;
  changed: number;
  new: number;
  removed: number;
  error: number;
  // Among changed + new only.
  accepted: number;
  rejected: number;
  unreviewed: number;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function describeBuild(build: BuildRow, counts: Counts) {
  const reviewable = counts.changed + counts.new;
  switch (build.status) {
    case "passed":
      return { state: "success", text: `No visual changes in ${plural(counts.total, "snapshot")}` };
    case "pending":
      return { state: "pending", text: `${plural(counts.unreviewed, "change")} to review` };
    case "accepted":
      return { state: "success", text: `${plural(reviewable, "change")} accepted` };
    case "rejected":
      return { state: "failure", text: `${plural(counts.rejected, "change")} rejected` };
    case "failed":
      return { state: "error", text: (build.error ?? "Build failed").slice(0, 140) };
    default:
      return { state: "pending", text: "Capturing snapshots…" };
  }
}

async function gh(env: Env, method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env.GITHUB_TOKEN}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "collima",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

function commentBody(project: ProjectRow, build: BuildRow, counts: Counts, url: string) {
  const { text } = describeBuild(build, counts);
  const icon = { passed: "✅", accepted: "✅", pending: "🟡", rejected: "❌", failed: "💥" }[
    build.status as string
  ];
  const rows = [
    ["Changed", counts.changed],
    ["New", counts.new],
    ["Removed", counts.removed],
    ["Errors", counts.error],
    ["Unchanged", counts.unchanged],
  ]
    .filter(([, n]) => (n as number) > 0)
    .map(([label, n]) => `| ${label} | ${n} |`)
    .join("\n");
  const failed = build.status === "failed";
  return [
    `### ${icon ?? "⏳"} Visual tests — ${project.name}`,
    "",
    `**${failed ? "Build failed" : text}** · [Review build #${build.number}](${url}) · \`${build.commit_sha.slice(0, 7)}\``,
    "",
    failed ? `${asCode(text)}\n` : "",
    rows ? `| | Snapshots |\n|---|---:|\n${rows}` : "",
  ].join("\n");
}

/**
 * A failed build's reason can quote uploaded text, such as a story id. Inside a code span GitHub renders
 * no link, mention, image or HTML from it.
 */
const asCode = (text: string) => `\`${text.replace(/[`\r\n]/g, " ")}\``;

async function postedCommentId(env: Env, projectId: string, prNumber: number): Promise<number | null> {
  const row = await env.DB.prepare(
    "SELECT comment_id FROM pr_comments WHERE project_id = ? AND pr_number = ?",
  )
    .bind(projectId, prNumber)
    .first<{ comment_id: number }>();
  return row?.comment_id ?? null;
}

async function rememberComment(env: Env, projectId: string, prNumber: number, commentId: number) {
  await env.DB.prepare(
    `INSERT INTO pr_comments (project_id, pr_number, comment_id) VALUES (?, ?, ?)
     ON CONFLICT (project_id, pr_number) DO UPDATE SET comment_id = excluded.comment_id`,
  )
    .bind(projectId, prNumber, commentId)
    .run();
}

const COMMENT_DELETED = 404;

/**
 * Updates the comment collima posted on the pull request, or posts one. Which comment that is comes
 * from pr_comments only: anyone can comment on a pull request, so a comment is never found by its text.
 */
async function writeComment(env: Env, project: ProjectRow, prNumber: number, body: string): Promise<void> {
  const issues = `/repos/${project.repo}/issues`;
  const posted = await postedCommentId(env, project.id, prNumber);
  if (posted !== null) {
    const updated = await gh(env, "PATCH", `${issues}/comments/${posted}`, { body });
    if (updated.ok) return;
    if (updated.status !== COMMENT_DELETED) {
      console.warn("GitHub comment failed", updated.status, await updated.text());
      return;
    }
  }
  const created = await gh(env, "POST", `${issues}/${prNumber}/comments`, { body });
  if (!created.ok) {
    console.warn("GitHub comment failed", created.status, await created.text());
    return;
  }
  const { id } = (await created.json()) as { id?: unknown };
  if (typeof id === "number" && Number.isInteger(id)) await rememberComment(env, project.id, prNumber, id);
}

export async function reportToGitHub(
  env: Env,
  project: ProjectRow,
  build: BuildRow,
  counts: Counts,
  url: string,
  { comment = true }: { comment?: boolean } = {},
): Promise<void> {
  if (!env.GITHUB_TOKEN || !project.repo) return;
  const { state, text } = describeBuild(build, counts);
  try {
    const res = await gh(env, "POST", `/repos/${project.repo}/statuses/${build.commit_sha}`, {
      state,
      description: text,
      target_url: url,
      context: `VRT / ${project.id}`,
    });
    if (!res.ok) console.warn("GitHub status failed", res.status, await res.text());

    const inProgress = ["uploading", "capturing", "comparing"].includes(build.status);
    if (!comment || !build.pr_number || inProgress) return;

    await writeComment(env, project, build.pr_number, commentBody(project, build, counts, url));
  } catch (err) {
    // A GitHub failure must not fail the build or the review.
    console.warn("GitHub reporting failed", err);
  }
}
