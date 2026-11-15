import type { Model, Step } from "./checker";

export type Status =
  | "none"
  | "uploading"
  | "capturing"
  | "comparing"
  | "passed"
  | "pending"
  | "accepted"
  | "rejected"
  | "failed";

export type Verdict = "accepted" | "rejected" | null;

/** `stopped`: the workflow was terminated from outside. */
export type WorkflowStep =
  | "idle"
  | "plan"
  | "capture"
  | "baseline"
  | "baseline-write"
  | "compare"
  | "finish"
  | "fail"
  | "done"
  | "stopped";

/** One build with a single story; `terminating`: a newer finalize is about to stop its workflow. */
export interface Build {
  status: Status;
  finalize: "idle" | "claimed" | "superseded" | "done";
  workflows: number;
  workflow: WorkflowStep;
  terminating: boolean;
  superseded: boolean;
  baseline: number | null;
  candidate: number | null;
  outcome: "none" | "same" | "changed" | "new";
  review: Verdict;
  wasGood: boolean;
}

export interface State {
  builds: Build[];
}

export type Op =
  | { type: "create"; build: number }
  | { type: "finalize"; build: number; terminate: "none" | "ok" | "fails" }
  | { type: "plan" | "capture" | "baseline" | "finish" | "fail"; build: number }
  | { type: "compare"; build: number; outcome: "same" | "changed" | "new" }
  | { type: "review"; build: number; verdict: Verdict };

/** `statement` interleaves finalize's writes, as D1 allows; `operation` runs each request whole. */
export interface Options {
  builds?: number;
  granularity?: "statement" | "operation";
  guardedWrites?: boolean;
}

const IN_PROGRESS: Status[] = ["capturing", "comparing"];
const REVIEWABLE: Status[] = ["pending", "accepted", "rejected"];
const GOOD: Status[] = ["passed", "accepted"];

const EMPTY: Build = {
  status: "none",
  finalize: "idle",
  workflows: 0,
  workflow: "idle",
  terminating: false,
  superseded: false,
  baseline: null,
  candidate: null,
  outcome: "none",
  review: null,
  wasGood: false,
};

export function settledStatus(build: Pick<Build, "outcome" | "review">): Status {
  if (build.outcome === "same") return "passed";
  return build.review ?? "pending";
}

function withStatus(build: Build, status: Status): Build {
  return { ...build, status, wasGood: build.wasGood || GOOD.includes(status) };
}

type Change = (builds: Build[]) => void;

function step(state: State, actor: string, action: string, op: Op | undefined, change: Change): Step<State> {
  const builds = state.builds.map((b) => ({ ...b }));
  change(builds);
  return { actor, action, op, next: { builds } };
}

function latestGood(builds: Build[], before: number): number | null {
  for (let j = before - 1; j >= 0; j--) if (GOOD.includes(builds[j]?.status ?? "none")) return j;
  return null;
}

const claim =
  (i: number): Change =>
  (builds) => {
    builds[i] = { ...(builds[i] as Build), status: "capturing", finalize: "claimed" };
  };

const supersede =
  (i: number): Change =>
  (builds) => {
    builds.forEach((older, j) => {
      if (j < i && IN_PROGRESS.includes(older.status)) {
        builds[j] = { ...older, status: "failed", superseded: true, terminating: true };
      }
    });
    builds[i] = { ...(builds[i] as Build), finalize: "superseded" };
  };

const terminate =
  (j: number, works: boolean): Change =>
  (builds) => {
    const b = builds[j] as Build;
    const running = b.workflows > 0 && !["done", "stopped", "idle"].includes(b.workflow);
    builds[j] = { ...b, terminating: false, workflow: works && running ? "stopped" : b.workflow };
  };

const startWorkflow =
  (i: number): Change =>
  (builds) => {
    const b = builds[i] as Build;
    builds[i] = { ...b, finalize: "done", workflows: b.workflows + 1, workflow: "plan" };
  };

function createSteps(state: State, i: number): Step<State>[] {
  const b = state.builds[i] as Build;
  const previousExists = i === 0 || state.builds[i - 1]?.status !== "none";
  if (b.status !== "none" || !previousExists) return [];
  return [
    step(state, "CI", `create build ${i}`, { type: "create", build: i }, (builds) => {
      builds[i] = { ...b, status: "uploading" };
    }),
  ];
}

function finalizeAtOnce(state: State, i: number): Step<State>[] {
  if (state.builds[i]?.status !== "uploading") return [];
  const victims = state.builds.some(
    (older, j) => j < i && IN_PROGRESS.includes(older.status) && older.workflows > 0,
  );
  const finalize = (terminates: "none" | "ok" | "fails", label: string) =>
    step(
      state,
      "CI",
      `finalize build ${i}${label}`,
      { type: "finalize", build: i, terminate: terminates },
      (builds) => {
        claim(i)(builds);
        supersede(i)(builds);
        builds.forEach((older, j) => {
          if (older.terminating) terminate(j, terminates === "ok")(builds);
        });
        startWorkflow(i)(builds);
      },
    );
  if (!victims) return [finalize("none", "")];
  return [
    finalize("ok", ", terminating the older workflow works"),
    finalize("fails", ", terminating the older workflow fails"),
  ];
}

function finalizeByStatement(state: State, i: number): Step<State>[] {
  const b = state.builds[i] as Build;
  const say = (what: string, change: Change) =>
    step(state, "CI", `finalize build ${i}: ${what}`, undefined, change);
  if (b.status === "uploading" && b.finalize === "idle") return [say("claim it", claim(i))];
  if (b.finalize === "claimed") return [say("fail older builds in progress", supersede(i))];
  if (b.finalize !== "superseded") return [];
  const victim = state.builds.findIndex((older) => older.terminating);
  if (victim === -1) return [say("start its workflow", startWorkflow(i))];
  return [
    say(`terminating the workflow of build ${victim} works`, terminate(victim, true)),
    say(`terminating the workflow of build ${victim} fails`, terminate(victim, false)),
  ];
}

function compareSteps(state: State, i: number, guarded: boolean): Step<State>[] {
  const b = state.builds[i] as Build;
  const compare = (outcome: "same" | "changed" | "new", label: string, after: Build) =>
    step(
      state,
      "Workflow",
      `compare build ${i}${label}`,
      { type: "compare", build: i, outcome },
      (builds) => {
        builds[i] = after;
      },
    );
  if (guarded && b.status !== "comparing") return [compare("new", "", { ...b, workflow: "fail" })];
  const outcomes = b.baseline === null ? (["new"] as const) : (["same", "changed"] as const);
  return outcomes.map((outcome) => compare(outcome, `: ${outcome}`, { ...b, outcome, workflow: "finish" }));
}

function workflowSteps(state: State, i: number, guarded: boolean): Step<State>[] {
  const b = state.builds[i] as Build;
  const at = (type: "plan" | "capture" | "baseline" | "finish" | "fail", after: Build) =>
    step(state, "Workflow", `${type} build ${i}`, { type, build: i }, (builds) => {
      builds[i] = after;
    });
  const cancelled: Build = { ...b, workflow: "fail" };
  const capturing = b.status === "capturing";
  const candidate = latestGood(state.builds, i);

  switch (b.workflow) {
    case "plan":
      return [at("plan", { ...b, workflow: "capture" })];
    case "capture":
      return [at("capture", capturing ? { ...b, workflow: "baseline" } : cancelled)];
    case "baseline":
      if (!capturing) return [at("baseline", cancelled)];
      if (!guarded) return [at("baseline", { ...b, candidate, workflow: "baseline-write" })];
      return [at("baseline", { ...withStatus(b, "comparing"), baseline: candidate, workflow: "compare" })];
    case "baseline-write":
      return [
        step(state, "Workflow", `write the baseline of build ${i}`, undefined, (builds) => {
          builds[i] = {
            ...b,
            status: "comparing",
            baseline: b.candidate,
            candidate: null,
            workflow: "compare",
          };
        }),
      ];
    case "compare":
      return compareSteps(state, i, guarded);
    case "finish":
      if (guarded && b.status !== "comparing") return [at("finish", cancelled)];
      return [at("finish", { ...withStatus(b, settledStatus(b)), workflow: "done" })];
    case "fail":
      return [at("fail", { ...b, status: "failed", workflow: "done" })];
    default:
      return [];
  }
}

function reviewerSteps(state: State, i: number): Step<State>[] {
  const b = state.builds[i] as Build;
  if (!REVIEWABLE.includes(b.status)) return [];
  const verdicts: [Verdict, string][] = [
    ["accepted", "accept"],
    ["rejected", "reject"],
    [null, "undo the verdict on"],
  ];
  return verdicts
    .filter(([verdict]) => verdict !== b.review)
    .map(([verdict, verb]) =>
      step(state, "Reviewer", `${verb} build ${i}`, { type: "review", build: i, verdict }, (builds) => {
        builds[i] = withStatus({ ...b, review: verdict }, settledStatus({ ...b, review: verdict }));
      }),
    );
}

const every = (holds: (build: Build, i: number, builds: Build[]) => boolean) => (state: State) =>
  state.builds.every(holds);

/** What CI, the capture workflow and reviewers can do to the builds of one branch. */
export function buildLifecycle(options: Options = {}): Model<State> {
  const finalizeSteps = options.granularity === "operation" ? finalizeAtOnce : finalizeByStatement;
  const guarded = options.guardedWrites ?? true;
  return {
    name: "build lifecycle",
    initial: { builds: Array.from({ length: options.builds ?? 2 }, () => ({ ...EMPTY })) },
    steps(state) {
      return state.builds.flatMap((_build, i) => [
        ...createSteps(state, i),
        ...finalizeSteps(state, i),
        ...workflowSteps(state, i, guarded),
        ...reviewerSteps(state, i),
      ]);
    },
    invariants: {
      "a build replaced by a newer one stays failed": every((b) => !b.superseded || b.status === "failed"),
      "a build never gets more than one workflow": every((b) => b.workflows <= 1),
      "a workflow that is over does not leave its build in progress": every(
        (b) => !["done", "stopped"].includes(b.workflow) || !IN_PROGRESS.includes(b.status),
      ),
      "a baseline is an earlier build that was passed or accepted": every(
        (b, i, builds) => b.baseline === null || (b.baseline < i && builds[b.baseline]?.wasGood === true),
      ),
      "the status of a compared build follows from the comparison and the verdict": every(
        (b) => ![...REVIEWABLE, "passed"].includes(b.status) || b.status === settledStatus(b),
      ),
    },
  };
}

export function allSettled(state: State): boolean {
  return state.builds.every((b) => !IN_PROGRESS.includes(b.status));
}
