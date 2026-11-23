import type { Snapshot } from "./api";

export interface SnapshotGroup {
  title: string;
  snapshots: Snapshot[];
}

export type ListItem =
  | { kind: "group"; title: string; count: number; folded: boolean }
  | { kind: "snapshot"; snapshot: Snapshot };

export function matchesSnapshot(snapshot: Snapshot, search: string): boolean {
  const text = search.trim().toLowerCase();
  if (!text) return true;
  return [snapshot.title, snapshot.name, snapshot.storyId].some((field) =>
    field.toLowerCase().includes(text),
  );
}

export function groupByTitle(snapshots: Snapshot[]): SnapshotGroup[] {
  const groups = new Map<string, Snapshot[]>();
  for (const snapshot of snapshots) {
    const group = groups.get(snapshot.title);
    if (group) group.push(snapshot);
    else groups.set(snapshot.title, [snapshot]);
  }
  return [...groups].map(([title, list]) => ({ title, snapshots: list }));
}

/** The snapshots with these ids, in this order, taken from the newest list. */
export function snapshotsIn(snapshots: Snapshot[], ids: number[]): Snapshot[] {
  const byId = new Map(snapshots.map((s) => [s.id, s]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

export function listItems(groups: SnapshotGroup[], folded: ReadonlySet<string>): ListItem[] {
  return groups.flatMap((group): ListItem[] => {
    const isFolded = folded.has(group.title);
    const heading: ListItem = {
      kind: "group",
      title: group.title,
      count: group.snapshots.length,
      folded: isFolded,
    };
    if (isFolded) return [heading];
    return [heading, ...group.snapshots.map((snapshot): ListItem => ({ kind: "snapshot", snapshot }))];
  });
}
