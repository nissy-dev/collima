import { describe, expect, it } from "vitest";
import { snapshotSize } from "./snapshot-size";

describe("snapshot size", () => {
  it("shows the viewport of a captured story", () => {
    expect(snapshotSize({ viewport: 1280, width: 1280, height: 900 })).toBe("1280px");
  });

  it("shows the width and height of a screenshot taken in CI", () => {
    expect(snapshotSize({ viewport: 0, width: 1280, height: 720 })).toBe("1280×720");
  });

  it("shows nothing for a screenshot that was not stored", () => {
    expect(snapshotSize({ viewport: 0, width: null, height: null })).toBe("");
  });
});
