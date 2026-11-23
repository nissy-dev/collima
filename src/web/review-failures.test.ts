import { describe, expect, it } from "vitest";
import { failureMessage, type ReviewFailures, reviewFailed, reviewSaved, unsettled } from "./review-failures";

const primary = { snapshotIds: [1], label: "Primary (1280px)" };
const projects = { snapshotIds: [2], label: "Projects (1280px)" };
const all = { label: "Accept all" };
const none: ReviewFailures = new Map();

describe("review failures", () => {
  it("keeps every failure until the review of that snapshot is saved", () => {
    let failures = reviewFailed(reviewFailed(none, primary, "accepted"), projects, "accepted");
    expect(failureMessage(failures, "boom")).toBe(
      "2 reviews were not saved: Primary (1280px), Projects (1280px). boom",
    );
    failures = reviewSaved(failures, projects);
    expect(failureMessage(failures, "boom")).toBe("The review of Primary (1280px) was not saved: boom");
    expect(failureMessage(reviewSaved(failures, primary), "boom")).toBeNull();
  });

  it("keeps a failed review of one snapshot when accepting everything left succeeds", () => {
    const failures = reviewFailed(reviewFailed(none, primary, "rejected"), all, "accepted");
    expect(failureMessage(reviewSaved(failures, all), "boom")).toBe(
      "The review of Primary (1280px) was not saved: boom",
    );
  });

  it("forgets a failure once the build shows the review done another way", () => {
    const failures = reviewFailed(reviewFailed(none, primary, "accepted"), all, "accepted");
    const accepted = [{ id: 1, review: "accepted" as const }];
    expect(failureMessage(unsettled(failures, accepted, 0), "boom")).toBeNull();
    const rejected = [{ id: 1, review: "rejected" as const }];
    expect(failureMessage(unsettled(failures, rejected, 2), "boom")).toBe(
      "2 reviews were not saved: Primary (1280px), Accept all. boom",
    );
  });
});
