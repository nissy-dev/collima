import { describe, expect, it } from "vitest";
import type { Build } from "./api";
import { joinBuildPages } from "./build-pages";

const build = (number: number, status: Build["status"] = "passed") =>
  ({ id: `b${number}`, number, status }) as Build;

describe("joinBuildPages", () => {
  it("keeps a build that new uploads pushed off the first page", () => {
    const firstWhenLoaded = [build(5), build(4)];
    const older = [...firstWhenLoaded, build(3), build(2)];
    const polled = [build(6), build(5)];
    expect(joinBuildPages(polled, older).map((b) => b.number)).toEqual([6, 5, 4, 3, 2]);
  });

  it("drops a build that left the first page's range, such as one that no longer matches the filter", () => {
    const older = [
      build(9, "capturing"),
      build(8, "capturing"),
      build(7, "capturing"),
      build(6, "capturing"),
    ];
    const polled = [build(8, "capturing"), build(7, "capturing")];
    expect(joinBuildPages(polled, older).map((b) => b.number)).toEqual([8, 7, 6]);
  });

  it("drops every older row when nothing matches any more", () => {
    expect(joinBuildPages([], [build(3), build(2)])).toEqual([]);
  });

  it("shows the newest state of a build listed on both", () => {
    const joined = joinBuildPages([build(5, "pending")], [build(5, "capturing"), build(4)]);
    expect(joined).toEqual([build(5, "pending"), build(4)]);
  });
});
