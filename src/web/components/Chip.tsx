import { type BuildStatus, type Snapshot, type SnapshotStatus, STATUS_LABEL } from "../api";
import styles from "./Chip.module.css";
import { cx } from "./cx";

type Tone = "good" | "bad" | "wait" | "diff" | "neutral";

const BUILD_TONE: Record<BuildStatus, Tone> = {
  uploading: "neutral",
  capturing: "neutral",
  comparing: "neutral",
  passed: "good",
  pending: "wait",
  accepted: "good",
  rejected: "bad",
  failed: "bad",
};

const SNAPSHOT: Record<SnapshotStatus, { label: string; tone: Tone }> = {
  queued: { label: "Queued", tone: "neutral" },
  captured: { label: "Comparing", tone: "neutral" },
  unchanged: { label: "Unchanged", tone: "neutral" },
  changed: { label: "Changed", tone: "diff" },
  new: { label: "New", tone: "wait" },
  removed: { label: "Removed", tone: "neutral" },
  error: { label: "Error", tone: "bad" },
};

function Chip({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <span className={cx(styles.chip, styles[tone])}>{children}</span>;
}

/** Status of a whole build. */
export function StatusChip({ status }: { status: BuildStatus }) {
  return <Chip tone={BUILD_TONE[status]}>{STATUS_LABEL[status]}</Chip>;
}

/** Status of one snapshot; a review decision takes precedence over the comparison result. */
export function SnapshotChip({ snapshot }: { snapshot: Pick<Snapshot, "status" | "review"> }) {
  if (snapshot.review === "accepted") return <Chip tone="good">Accepted</Chip>;
  if (snapshot.review === "rejected") return <Chip tone="bad">Rejected</Chip>;
  const { label, tone } = SNAPSHOT[snapshot.status];
  return <Chip tone={tone}>{label}</Chip>;
}
