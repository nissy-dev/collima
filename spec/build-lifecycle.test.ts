import { describe, expect, it } from "vitest";
import { allSettled, buildLifecycle } from "./build-lifecycle";
import { cannotReach, explore } from "./checker";

describe("build lifecycle", () => {
  it.each([2, 3])("keeps every invariant in every interleaving of %i builds", (builds) => {
    const result = explore(buildLifecycle({ builds }));
    expect(result.violation).toBeNull();
    const trivialSize = builds === 2 ? 200 : 5000;
    expect(result.states.length).toBeGreaterThan(trivialSize);
  });

  it("can always still finish: no state leaves a build in progress for good", () => {
    const result = explore(buildLifecycle({ builds: 3 }));
    expect(cannotReach(result, allSettled)).toEqual([]);
  });

  it("holds when requests are not interleaved, which is what the replay test runs", () => {
    const result = explore(buildLifecycle({ granularity: "operation" }));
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
});
