import type { BrowserWorker } from "@cloudflare/puppeteer";

export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
  BROWSER: BrowserWorker;
  CAPTURE_WORKFLOW: Workflow<CaptureParams>;

  PUBLIC_URL?: string;
  TEMPLATE_REVISION?: string;
  DEMO_PROJECT_ID?: string;
  DEV_USER?: string;
  CAPTURE_BROWSERS?: string;
  CAPTURE_PAGES?: string;
  MAX_CONCURRENT_BROWSERS?: string;
  BROWSER_MINUTES_PER_DAY?: string;
  MAX_SNAPSHOTS_PER_BUILD?: string;
  MAX_BUILD_MB?: string;
  MAX_IMAGE_MB?: string;
  UPLOAD_MB_PER_DAY?: string;
  MAX_BUILDS_PER_DAY?: string;
  MAX_SNAPSHOTS_PER_DAY?: string;
  RETENTION_DAYS?: string;
  BRANCH_IDLE_DAYS?: string;
  BRANCH_KEEP_DAYS?: string;

  GITHUB_TOKEN?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GITHUB_ALLOWED_USERS?: string;
  GITHUB_ALLOWED_ORGS?: string;

  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
}

export interface CaptureParams {
  buildId: string;
}

export const BUILD_STATUSES = [
  "uploading",
  "capturing",
  "comparing",
  "passed",
  "pending",
  "accepted",
  "rejected",
  "failed",
] as const;

export type BuildStatus = (typeof BUILD_STATUSES)[number];

export type SnapshotStatus = "queued" | "captured" | "unchanged" | "changed" | "new" | "removed" | "error";

/** `storybook`: collima captures an uploaded Storybook; `images`: CI uploads the screenshots. */
export const CAPTURE_KINDS = ["storybook", "images"] as const;

export type CaptureKind = (typeof CAPTURE_KINDS)[number];

export interface ProjectRow {
  id: string;
  name: string;
  repo: string | null;
  default_branch: string;
  token_hash: string;
  capture: CaptureKind;
  created_at: number;
}

export interface ApiTokenRow {
  id: string;
  name: string;
  token_hash: string;
  can_review: number;
  owner_sub: string;
  owner_name: string;
  created_at: number;
  last_used_at: number | null;
}

export interface BuildRow {
  id: string;
  project_id: string;
  number: number;
  branch: string;
  commit_sha: string;
  commit_message: string | null;
  pr_number: number | null;
  base_branch: string;
  baseline_build_id: string | null;
  status: BuildStatus;
  viewports: string;
  origin: string | null;
  /** Set only while capturing; see migrations/0009_capture_key.sql. */
  capture_key: string | null;
  content_hash: string | null;
  reused_from: string | null;
  browser_ms: number;
  uploaded_bytes: number;
  files_used_at: number | null;
  error: string | null;
  created_at: number;
  finished_at: number | null;
}

export interface SnapshotRow {
  id: number;
  build_id: string;
  story_id: string;
  title: string;
  name: string;
  viewport: number;
  status: SnapshotStatus;
  image_hash: string | null;
  width: number | null;
  height: number | null;
  baseline_hash: string | null;
  diff_hash: string | null;
  diff_pixels: number | null;
  copy_from: number | null;
  review: "accepted" | "rejected" | null;
  reviewed_by: string | null;
  reviewed_at: number | null;
  error: string | null;
}
