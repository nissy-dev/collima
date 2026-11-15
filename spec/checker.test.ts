import { describe, expect, it } from "vitest";
import { cannotReach, coveringTraces, explore, type Model } from "./checker";

/** Two people each add 1 to a shared counter by reading it, then writing it back. */
interface Counter {
  value: number;
  read: (number | null | "done")[];
}

function counter(atomic: boolean): Model<Counter> {
  return {
    name: "counter",
    initial: { value: 0, read: [null, null] },
    steps(state) {
      return state.read.flatMap((seen, who) => {
        const set = (value: number, mine: Counter["read"][number]) => ({
          value,
          read: state.read.map((r, i) => (i === who ? mine : r)),
        });
        if (seen === "done") return [];
        if (atomic) return [{ actor: `p${who}`, action: "add", next: set(state.value + 1, "done") }];
        if (seen === null) return [{ actor: `p${who}`, action: "read", next: set(state.value, state.value) }];
        return [{ actor: `p${who}`, action: "write", next: set(seen + 1, "done") }];
      });
    },
    invariants: {
      "no update is lost": (s) => s.read.some((r) => r !== "done") || s.value === 2,
    },
  };
}

describe("explore", () => {
  it("visits every state and finds nothing wrong with a correct model", () => {
    const result = explore(counter(true));
    expect(result.violation).toBeNull();
    // Nobody, either one, or both done.
    expect(result.states).toHaveLength(4);
    expect(result.edges).toHaveLength(4);
  });

  it("finds the interleaving that breaks an invariant, with a shortest trace to it", () => {
    const { violation } = explore(counter(false));
    expect(violation?.invariant).toBe("no update is lost");
    expect(violation?.trace.map((s) => s.action).sort()).toEqual(["read", "read", "write", "write"]);
    expect(violation?.trace.slice(0, 2).map((s) => s.action)).toEqual(["read", "read"]);
    expect(violation?.trace.at(-1)?.next.value).toBe(1);
  });

  it("checks the initial state too", () => {
    const { violation } = explore({ ...counter(true), invariants: { never: () => false } });
    expect(violation).toEqual({ invariant: "never", trace: [] });
  });

  it("treats states that differ only in key order as the same state", () => {
    const model: Model<Record<string, number>> = {
      name: "keys",
      initial: { a: 1, b: 2 },
      steps: (s) => (s.a === 1 ? [{ actor: "x", action: "swap", next: { b: 2, a: 1 } }] : []),
      invariants: {},
    };
    expect(explore(model).states).toHaveLength(1);
  });

  it("refuses to run away on a model that is too large", () => {
    const endless: Model<number> = {
      name: "endless",
      initial: 0,
      steps: (n) => [{ actor: "x", action: "inc", next: n + 1 }],
      invariants: {},
    };
    expect(() => explore(endless, { maxStates: 100 })).toThrow("more than 100 states");
  });
});

describe("cannotReach", () => {
  it("lists the states from which the goal is out of reach", () => {
    const model: Model<number> = {
      name: "fork",
      initial: 0,
      steps: (n) =>
        ({ 0: [1, 3], 1: [2] })[n]?.map((next) => ({ actor: "x", action: `to ${next}`, next })) ?? [],
      invariants: {},
    };
    expect(cannotReach(explore(model), (n) => n === 2)).toEqual([3]);
    expect(cannotReach(explore(model), (n) => n >= 2)).toEqual([]);
  });
});

describe("coveringTraces", () => {
  it("takes every edge at least once, starting from the initial state each time", () => {
    const model = counter(false);
    const exploration = explore({ ...model, invariants: {} });
    const traces = coveringTraces(model, exploration);

    const taken = new Set<string>();
    for (const trace of traces) {
      let state = model.initial;
      for (const step of trace) {
        const real = model.steps(state).find((s) => s.actor === step.actor && s.action === step.action);
        expect(real, `${step.actor} cannot ${step.action} here`).toBeDefined();
        taken.add(`${JSON.stringify(state)} ${step.actor} ${step.action}`);
        state = step.next;
      }
    }
    expect(taken.size).toBe(exploration.edges.length);
    expect(traces.length).toBeLessThan(exploration.edges.length);
  });
});
