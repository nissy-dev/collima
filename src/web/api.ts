import { useCallback, useEffect, useRef, useState } from "react";

export type BuildStatus =
  | "uploading"
  | "capturing"
  | "comparing"
  | "passed"
  | "pending"
  | "accepted"
  | "rejected"
  | "failed";

export type SnapshotStatus = "queued" | "captured" | "unchanged" | "changed" | "new" | "removed" | "error";

export interface Me {
  identity: { sub: string; name: string; provider: string } | null;
  auth: { github: boolean; access: boolean; dev: boolean };
  demo: { enabled: false } | { enabled: true; projectId: string };
  updateAvailable: boolean;
}

export interface McpToken {
  id: string;
  name: string;
  owner: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface Project {
  id: string;
  name: string;
  repo: string | null;
  defaultBranch: string;
  createdAt: number;
  buildCount?: number;
  lastStatus?: BuildStatus | null;
  lastBuildAt?: number | null;
}

export interface Build {
  id: string;
  projectId: string;
  number: number;
  branch: string;
  commit: string;
  message: string | null;
  pr: number | null;
  baseBranch: string;
  baselineBuildId: string | null;
  status: BuildStatus;
  viewports: number[];
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
  total?: number;
  changes?: number;
}

export type ImageKind = "current" | "baseline" | "diff";

export interface Snapshot {
  id: number;
  storyId: string;
  title: string;
  name: string;
  viewport: number;
  status: SnapshotStatus;
  image: string | null;
  baseline: string | null;
  diff: string | null;
  diffPixels: number | null;
  width: number | null;
  height: number | null;
  review: "accepted" | "rejected" | null;
  reviewedBy: string | null;
  error: string | null;
}

export interface Counts {
  total: number;
  unchanged: number;
  changed: number;
  new: number;
  removed: number;
  error: number;
  accepted: number;
  rejected: number;
  unreviewed: number;
}

export interface BuildDetail {
  project: Project;
  build: Build;
  baseline: { id: string; number: number; branch: string } | null;
  counts: Counts;
  storybookUrl: string;
  snapshots: Snapshot[];
}

export interface BuildFilter {
  q?: string;
  status?: string;
  before?: number;
}

export function projectPath(projectId: string, demo: boolean, filter: BuildFilter = {}): string {
  const params = new URLSearchParams();
  if (filter.q) params.set("q", filter.q);
  if (filter.status) params.set("status", filter.status);
  if (filter.before) params.set("before", String(filter.before));
  const query = params.size ? `?${params}` : "";
  return `${demo ? "/api/demo" : `/api/projects/${encodeURIComponent(projectId)}`}${query}`;
}

export interface BuildPage {
  project: Project;
  builds: Build[];
  next: number | null;
}

export const buildPath = (buildId: string, demo: boolean) =>
  demo ? `/api/demo/builds/${buildId}` : `/api/builds/${buildId}`;

export const imagePath = (buildId: string, snapshotId: number, kind: ImageKind, demo: boolean) =>
  demo ? `/api/demo/img/${buildId}/${snapshotId}/${kind}` : `/img/${buildId}/${snapshotId}/${kind}`;

export const storybookPath = (projectId: string, demo: boolean) =>
  demo ? "/api/demo/storybook" : `/api/projects/${projectId}/storybook`;

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Sent on window when a request finds the session gone, so that the app can show the sign-in page. */
export const SIGNED_OUT_EVENT = "collima:signed-out";

export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? "GET",
    headers: init?.body ? { "content-type": "application/json" } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  if (res.status === 401) window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export function useResource<T>(
  path: string,
  shouldPoll?: (data: T) => boolean,
  { pollMs = 2500, keepPrevious = false }: { pollMs?: number; keepPrevious?: boolean } = {},
) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const pollRef = useRef(shouldPoll);
  pollRef.current = shouldPoll;
  const currentPath = useRef(path);
  currentPath.current = path;

  const reload = useCallback(async () => {
    try {
      const next = await api<T>(path);
      if (currentPath.current !== path) return null;
      setData(next);
      setError(null);
      return next;
    } catch (err) {
      if (currentPath.current !== path) return null;
      setError(err instanceof ApiError ? err : new ApiError(0, String(err)));
      return null;
    }
  }, [path]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    if (!keepPrevious) setData(null);
    const tick = async () => {
      const next = await reload();
      if (!cancelled && next && pollRef.current?.(next)) timer = setTimeout(tick, pollMs);
    };
    tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [reload, pollMs, keepPrevious]);

  return { data, error, reload, setData };
}

export function timeAgo(ms: number): string {
  const s = Math.max(1, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return "just now";
  const units: [number, string][] = [
    [60, "minute"],
    [60, "hour"],
    [24, "day"],
    [30, "month"],
    [12, "year"],
  ];
  let value = s;
  let label = "second";
  for (const [size, name] of units) {
    if (value < size) break;
    value = Math.floor(value / size);
    label = name;
  }
  return `${value} ${label}${value === 1 ? "" : "s"} ago`;
}

export const STATUS_LABEL: Record<BuildStatus, string> = {
  uploading: "Uploading",
  capturing: "Capturing",
  comparing: "Comparing",
  passed: "No changes",
  pending: "Needs review",
  accepted: "Accepted",
  rejected: "Rejected",
  failed: "Failed",
};

export const inProgress = (status: BuildStatus) =>
  status === "uploading" || status === "capturing" || status === "comparing";
