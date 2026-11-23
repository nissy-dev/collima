import type { Counts } from "./api";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What a passed build says: removed stories pass, but the reviewer should still see that they went. */
export function passedSummary(counts: Pick<Counts, "total" | "removed">): string {
  const match =
    counts.total === 1
      ? "The snapshot matches the baseline."
      : `All ${counts.total} snapshots match the baseline.`;
  if (counts.removed === 0) return match;
  const removed = plural(counts.removed, "snapshot");
  return `${match} ${removed} of the baseline ${counts.removed === 1 ? "is" : "are"} gone: see Removed.`;
}
