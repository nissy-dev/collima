import { describe, expect, it } from "vitest";
import { passedSummary } from "./build-summary";

describe("passedSummary", () => {
  it("says that every snapshot matches when nothing was removed", () => {
    expect(passedSummary({ total: 30, removed: 0 })).toBe("All 30 snapshots match the baseline.");
    expect(passedSummary({ total: 1, removed: 0 })).toBe("The snapshot matches the baseline.");
  });

  it("points out the snapshots of the baseline that are gone", () => {
    expect(passedSummary({ total: 30, removed: 30 })).toBe(
      "All 30 snapshots match the baseline. 30 snapshots of the baseline are gone: see Removed.",
    );
    expect(passedSummary({ total: 2, removed: 1 })).toContain("1 snapshot of the baseline is gone");
  });
});
