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

function commentBody(project: ProjectRow, build: BuildRow, counts: Counts, url: string, marker: string) {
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
    marker,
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

    const marker = `<!-- collima:${project.id} -->`;
    const body = commentBody(project, build, counts, url, marker);
    const base = `/repos/${project.repo}/issues`;
    const listRes = await gh(env, "GET", `${base}/${build.pr_number}/comments?per_page=100`);
    const existing = listRes.ok
      ? ((await listRes.json()) as { id: number; body?: string }[]).find((c) => c.body?.includes(marker))
      : undefined;
    const commentRes = existing
      ? await gh(env, "PATCH", `${base}/comments/${existing.id}`, { body })
      : await gh(env, "POST", `${base}/${build.pr_number}/comments`, { body });
    if (!commentRes.ok) console.warn("GitHub comment failed", commentRes.status, await commentRes.text());
  } catch (err) {
    // A GitHub failure must not fail the build or the review.
    console.warn("GitHub reporting failed", err);
  }
}
