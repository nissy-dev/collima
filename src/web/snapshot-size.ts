import type { Snapshot } from "./api";

export function snapshotSize(s: Pick<Snapshot, "viewport" | "width" | "height">): string {
  if (s.viewport > 0) return `${s.viewport}px`;
  return s.width && s.height ? `${s.width}×${s.height}` : "";
}
