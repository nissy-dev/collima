import { describe, expect, it } from "vitest";
import { allSettled, buildLifecycle, type Options } from "./build-lifecycle";
import { cannotReach, explore } from "./checker";

describe("build lifecycle", () => {
  const worlds: [string, Options, number][] = [
    ["2 builds, 2 reviewers and retried steps", { builds: 2, reviewers: 2 }, 10_000],
    ["3 builds and 1 reviewer", { builds: 3, reviewers: 1, retriedSteps: false }, 50_000],
    [
      "2 pushes to the default branch and 2 reviewers",
      { builds: 2, reviewers: 2, defaultBranch: true },
      5_000,
    ],
    [
      "2 builds of a project that uploads images and 2 reviewers",
      { builds: 2, reviewers: 2, images: true },
      5_000,
    ],
  ];

  it.each(worlds)("keeps every invariant in every interleaving of %s", (_name, options, trivialSize) => {
    const result = explore(buildLifecycle(options));
    expect(result.violation).toBeNull();
    expect(result.states.length).toBeGreaterThan(trivialSize);
  });

  it.each(worlds)(
    "can always still finish with %s: no build stays in progress for good",
    (_name, options) => {
      expect(cannotReach(explore(buildLifecycle(options)), allSettled)).toEqual([]);
    },
  );

  it("holds when requests are not interleaved, which is what the replay test runs", () => {
    const result = explore(buildLifecycle({ granularity: "operation", retriedSteps: false }));
    expect(result.violation).toBeNull();
    expect(cannotReach(result, allSettled)).toEqual([]);
  });

  it("catches a replaced build coming back to life when writes are not guarded", () => {
    const { violation } = explore(buildLifecycle({ guardedWrites: false }));
    expect(violation?.invariant).toBe("a build replaced by a newer one stays failed");
    expect(violation?.trace.map((s) => `${s.actor}: ${s.action}`)).toMatchInlineSnapshot(`
      [
        "CI: create build 0",
        "CI: finalize build 0: claim it",
        "CI: finalize build 0: fail older builds in progress",
        "CI: finalize build 0: start its workflow",
        "Workflow: plan build 0",
        "Workflow: capture build 0",
        "Workflow: baseline build 0",
        "CI: create build 1",
        "CI: finalize build 1: claim it",
        "CI: finalize build 1: fail older builds in progress",
        "Workflow: write the baseline of build 0",
      ]
    `);
  });

  it("catches a retried step failing a build when steps are not idempotent", () => {
    const { violation } = explore(buildLifecycle({ idempotentSteps: false }));
    expect(violation?.invariant).toBe(
      "a build fails only when it is replaced, its workflow gives up or its story does not render",
    );
    expect(violation?.trace.map((s) => `${s.actor}: ${s.action}`)).toMatchInlineSnapshot(`
      [
        "CI: create build 0",
        "CI: finalize build 0: claim it",
        "CI: finalize build 0: fail older builds in progress",
        "CI: finalize build 0: start its workflow",
        "Workflow: plan build 0",
        "Workflow: capture build 0",
        "Workflow: baseline build 0, then the step is retried",
        "Workflow: baseline build 0",
        "Workflow: fail build 0",
      ]
    `);
  });

  it("catches a verdict on a build that a newer one replaced when every build can be reviewed", () => {
    const { violation } = explore(buildLifecycle({ granularity: "operation", reviewLatestOnly: false }));
    expect(violation?.invariant).toBe("a build keeps its verdict once CI finalized a newer build");
    expect(violation?.trace.map((s) => `${s.actor}: ${s.action}`).slice(-3)).toMatchInlineSnapshot(`
      [
        "CI: create build 1",
        "CI: finalize build 1",
        "Reviewer: accept build 0",
      ]
    `);
  });

  it("catches a stale count overwriting a newer verdict when a review settles in two statements", () => {
    const { violation } = explore(buildLifecycle({ builds: 1, atomicSettle: false }));
    expect(violation?.invariant).toBe(
      "once reviews are answered, the status follows from the comparison and the verdict",
    );
    expect(violation?.trace.map((s) => `${s.actor}: ${s.action}`).slice(-6)).toMatchInlineSnapshot(`
      [
        "Reviewer 0: accept build 0",
        "Reviewer 0: count the verdicts of build 0",
        "Reviewer 1: reject build 0",
        "Reviewer 1: count the verdicts of build 0",
        "Reviewer 1: write the counted status of build 0",
        "Reviewer 0: write the counted status of build 0",
      ]
    `);
  });
});
