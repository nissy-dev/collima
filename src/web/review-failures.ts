import type { Review } from "./components/Viewer";

/** Which snapshots a review is for, and how to name them when it fails. No ids means everything left. */
export interface ReviewTarget {
  snapshotIds?: number[];
  label: string;
}

interface Failure {
  label: string;
  value: Review;
}

const ALL = "all" as const;

/** Reviews that were not saved, by snapshot id, or under ALL for an "accept all". */
export type ReviewFailures = ReadonlyMap<number | typeof ALL, Failure>;

const keysOf = (target: ReviewTarget): (number | typeof ALL)[] => target.snapshotIds ?? [ALL];

export function reviewFailed(failures: ReviewFailures, target: ReviewTarget, value: Review): ReviewFailures {
  const next = new Map(failures);
  for (const key of keysOf(target)) next.set(key, { label: target.label, value });
  return next;
}

/**
 * A failure goes when a review of the same snapshots is saved. Accepting everything left only touches
 * snapshots nobody reviewed, so a failed rejection of another snapshot stays.
 */
export function reviewSaved(failures: ReviewFailures, target: ReviewTarget): ReviewFailures {
  const next = new Map(failures);
  for (const key of keysOf(target)) next.delete(key);
  return next;
}

/** The failures the build does not show as done another way, such as an accept all saved after them. */
export function unsettled(
  failures: ReviewFailures,
  snapshots: { id: number; review: Review }[],
  unreviewed: number,
): ReviewFailures {
  const reviews = new Map(snapshots.map((s) => [s.id, s.review]));
  return new Map(
    [...failures].filter(([key, failure]) =>
      key === ALL ? unreviewed > 0 : reviews.get(key) !== failure.value,
    ),
  );
}

export function failureMessage(failures: ReviewFailures, reason: string): string | null {
  const labels = [...new Set([...failures.values()].map((f) => f.label))];
  if (labels.length === 0) return null;
  if (labels.length === 1) {
    return failures.has(ALL)
      ? `${labels[0]} was not saved: ${reason}`
      : `The review of ${labels[0]} was not saved: ${reason}`;
  }
  return `${labels.length} reviews were not saved: ${labels.join(", ")}. ${reason}`;
}
