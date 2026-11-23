import { describe, expect, it } from "vitest";
import type { Snapshot } from "./api";
import { groupByTitle, listItems, matchesSnapshot, snapshotsIn } from "./snapshot-search";

const snapshot = (id: number, title: string, name: string, storyId = `${title}--${name}`.toLowerCase()) =>
  ({ id, title, name, storyId }) as Snapshot;

describe("matchesSnapshot", () => {
  const button = snapshot(1, "Components/Button", "Primary", "components-button--primary");

  it("matches the title, the name or the story id, ignoring case", () => {
    expect(matchesSnapshot(button, "button")).toBe(true);
    expect(matchesSnapshot(button, "PRIMARY")).toBe(true);
    expect(matchesSnapshot(button, "button--prim")).toBe(true);
    expect(matchesSnapshot(button, "secondary")).toBe(false);
  });

  it("matches everything when the search is blank", () => {
    expect(matchesSnapshot(button, "  ")).toBe(true);
  });
});

describe("groupByTitle", () => {
  it("groups by story title in the order the titles first appear", () => {
    const list = [snapshot(1, "B", "x"), snapshot(2, "A", "y"), snapshot(3, "B", "z")];
    expect(groupByTitle(list).map((g) => [g.title, g.snapshots.map((s) => s.id)])).toEqual([
      ["B", [1, 3]],
      ["A", [2]],
    ]);
  });
});

describe("listItems", () => {
  const groups = groupByTitle([snapshot(1, "A", "x"), snapshot(2, "A", "y"), snapshot(3, "B", "z")]);

  it("puts a heading with its count before each group's snapshots", () => {
    expect(listItems(groups, new Set())).toEqual([
      { kind: "group", title: "A", count: 2, folded: false },
      { kind: "snapshot", snapshot: expect.objectContaining({ id: 1 }) },
      { kind: "snapshot", snapshot: expect.objectContaining({ id: 2 }) },
      { kind: "group", title: "B", count: 1, folded: false },
      { kind: "snapshot", snapshot: expect.objectContaining({ id: 3 }) },
    ]);
  });

  it("keeps only the heading of a folded group", () => {
    expect(listItems(groups, new Set(["A"])).map((item) => item.kind)).toEqual([
      "group",
      "group",
      "snapshot",
    ]);
  });
});

describe("snapshotsIn", () => {
  it("keeps the viewer on the list it was opened from, with the newest data, after a review moves a snapshot out of its tab", () => {
    const opened = [3, 1];
    const reviewed = { ...snapshot(1, "A", "x"), review: "accepted" } as Snapshot;
    const latest = [reviewed, snapshot(2, "A", "y"), snapshot(3, "B", "z")];
    expect(snapshotsIn(latest, opened)).toEqual([latest[2], reviewed]);
  });

  it("skips a snapshot that is no longer in the build", () => {
    expect(snapshotsIn([snapshot(1, "A", "x")], [1, 9]).map((s) => s.id)).toEqual([1]);
  });
});
