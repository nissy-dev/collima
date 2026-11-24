import { describe, expect, it } from "vitest";
import { baselines, LINEAGES, type Options } from "./baselines";
import { explore } from "./checker";

const { pushes, forkMain, feature, forkFeature, stacked, queue } = LINEAGES;
const TIME = { days: 3, idleDays: 2, keepDays: 1, retentionDays: 3 };
const maxStates = 1_000_000;
const LOST = "retention never changes what a waiting build or a new build of a live lineage compares with";

describe("baselines and retention", () => {
  const worlds: [string, Options][] = [
    ["a fork's main next to the pushes", { lineages: [pushes, forkMain], builds: 3, ...TIME }],
    ["forks sharing a branch name", { lineages: [pushes, feature, forkFeature], builds: 3, ...TIME }],
    ["a stacked pull request", { lineages: [pushes, feature, stacked], builds: 3, ...TIME }],
    ["the merge queue", { lineages: [pushes, feature, queue], builds: 3, ...TIME }],
    [
      "a retention run interleaved with builds",
      { lineages: [pushes, feature], builds: 3, ...TIME, granularity: "statement" },
    ],
  ];

  it.each(worlds)("keeps every invariant with %s", (_name, options) => {
    const result = explore(baselines(options), { maxStates });
    expect(result.violation).toBeNull();
    expect(result.states.length).toBeGreaterThan(5000);
  });

  it("catches retention deleting what an upload in progress compares with, without the guards", () => {
    const { violation } = explore(
      baselines({ lineages: [pushes, feature], builds: 3, ...TIME, guards: false }),
    );
    expect(violation?.invariant).toBe(LOST);
    expect(violation?.trace.map((s) => `${s.actor}: ${s.action}`)).toMatchInlineSnapshot(`
      [
        "CI: create build 0 for pull request 6 from feature",
        "CI: create build 1 for pull request 6 from feature",
        "CI: finalize build 0",
        "CI: choose the baseline of build 0",
        "CI: finish as good build 0",
        "Clock: a day passes",
        "CI: create build 2 for pull request 6 from feature",
        "CI: finalize build 2",
        "CI: choose the baseline of build 2",
        "CI: finish as good build 2",
        "Retention: run",
      ]
    `);
  });

  it("catches a deletion the retention run picked before the build changed, without the guards", () => {
    const { violation } = explore(
      baselines({ lineages: [pushes], builds: 2, ...TIME, granularity: "statement", guards: false }),
    );
    expect(violation?.invariant).toBe(LOST);
    expect(violation?.trace.map((s) => `${s.actor}: ${s.action}`)).toMatchInlineSnapshot(`
      [
        "CI: create build 0 for pushes to main",
        "CI: create build 1 for pushes to main",
        "Clock: a day passes",
        "Retention: pick expired builds",
        "CI: finalize build 0",
        "CI: choose the baseline of build 0",
        "CI: finish as good build 0",
        "Retention: delete build 0",
      ]
    `);
  });
});
