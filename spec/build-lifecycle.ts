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

/** A review request: it writes the verdict, counts the verdicts, then writes the status it counted. */
export interface ReviewRequest {
  phase: "idle" | "written" | "counted";
  counted: Status | null;
}

/** `error`: the story did not render, so the build cannot pass. */
export type Outcome = "same" | "changed" | "new" | "error";

/**
 * One build with a single story; `terminating`: a newer finalize is about to stop its workflow;
 * `gaveUp`: the workflow stopped on its own, for example when the day's browser budget ran out;
 * `browserUsed`: a capture step opened a browser for it; `lateVerdict`: a reviewer changed its verdict
 * after CI finalized a newer build.
 */
export interface Build {
  status: Status;
  reviewers: ReviewRequest[];
  finalize: "idle" | "claimed" | "superseded" | "done";
  workflows: number;
  workflow: WorkflowStep;
  terminating: boolean;
  superseded: boolean;
  gaveUp: boolean;
  browserUsed: boolean;
  lateVerdict: boolean;
  baseline: number | null;
  candidate: number | null;
  outcome: "none" | Outcome;
  review: Verdict;
  wasGood: boolean;
}

export interface State {
  builds: Build[];
}

export type Op =
  | { type: "create"; build: number }
  | { type: "finalize"; build: number; terminate: "none" | "ok" | "fails" }
  | { type: "plan" | "baseline" | "finish" | "fail"; build: number }
  | { type: "capture"; build: number; budget: "left" | "spent" }
  | { type: "compare"; build: number; outcome: Outcome }
  | { type: "review"; build: number; verdict: Verdict };

/**
 * `statement` interleaves the writes of finalize and of reviews, as D1 allows; `operation` runs each
 * request whole. `retriedSteps`: Workflows may run a step again after its writes were committed.
 * `idempotentSteps: false` and `atomicSettle: false` model the code before those fixes.
 * `defaultBranch`: the builds are pushes to the default branch, whose changes are accepted when they finish.
 * `images`: the project uploads screenshots taken in CI, which the capture step stores without a browser.
 * `reviewLatestOnly: false` models the code before only the newest build of a branch could be reviewed.
 */
export interface Options {
  builds?: number;
  reviewers?: number;
  granularity?: "statement" | "operation";
  guardedWrites?: boolean;
  retriedSteps?: boolean;
  idempotentSteps?: boolean;
  atomicSettle?: boolean;
  defaultBranch?: boolean;
  images?: boolean;
  reviewLatestOnly?: boolean;
}

const IN_PROGRESS: Status[] = ["capturing", "comparing"];
const REVIEWABLE: Status[] = ["pending", "accepted", "rejected"];
const FINISHED: Status[] = ["passed", ...REVIEWABLE];
const GOOD: Status[] = ["passed", "accepted"];

const EMPTY: Build = {
  status: "none",
  reviewers: [],
  finalize: "idle",
  workflows: 0,
  workflow: "idle",
  terminating: false,
  superseded: false,
  gaveUp: false,
  browserUsed: false,
  lateVerdict: false,
  baseline: null,
  candidate: null,
  outcome: "none",
  review: null,
  wasGood: false,
};

export function settledStatus(build: Pick<Build, "outcome" | "review">): Status {
  if (build.outcome === "error") return "failed";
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

/** An uploaded image was decoded when CI sent it, and finalize waits for all of them, so none fails to render. */
function outcomesOf(b: Build, images: boolean): readonly Outcome[] {
  const outcomes: Outcome[] = b.baseline === null ? ["new", "error"] : ["same", "changed", "error"];
  return images ? outcomes.filter((outcome) => outcome !== "error") : outcomes;
}

function compareSteps(state: State, i: number, rules: Rules): Step<State>[] {
  const b = state.builds[i] as Build;
  const compare = (outcome: Outcome, label: string, after: Build) =>
    step(
      state,
      "Workflow",
      `compare build ${i}${label}`,
      { type: "compare", build: i, outcome },
      (builds) => {
        builds[i] = after;
      },
    );
  if (rules.guarded && b.status !== "comparing") return [compare("new", "", { ...b, workflow: "fail" })];
  return outcomesOf(b, rules.images).map((outcome) =>
    compare(outcome, `: ${outcome}`, { ...b, outcome, workflow: "finish" }),
  );
}

interface Rules {
  guarded: boolean;
  retried: boolean;
  idempotent: boolean;
  atomicSettle: boolean;
  defaultBranch: boolean;
  images: boolean;
  reviewLatestOnly: boolean;
}

type WorkflowOp = "plan" | "baseline" | "finish" | "fail";

/** The step commits `after`; with retries, Workflows may also run it again from where it was. */
function committed(state: State, i: number, type: WorkflowOp, after: Build, retried: boolean): Step<State>[] {
  const b = state.builds[i] as Build;
  const at = (label: string, next: Build) =>
    step(state, "Workflow", `${type} build ${i}${label}`, { type, build: i }, (builds) => {
      builds[i] = next;
    });
  const done = at("", after);
  if (!retried) return [done];
  return [done, at(", then the step is retried", { ...after, workflow: b.workflow })];
}

/** A rerun of an idempotent step that already committed moves on; otherwise the build was cancelled. */
function baselineSteps(state: State, i: number, rules: Rules): Step<State>[] {
  const b = state.builds[i] as Build;
  const at = (after: Build) => committed(state, i, "baseline", after, false);
  if (b.status === "capturing") {
    const candidate = latestGood(state.builds, i);
    if (!rules.guarded) return at({ ...b, candidate, workflow: "baseline-write" });
    const moved = { ...withStatus(b, "comparing"), baseline: candidate, workflow: "compare" as const };
    return committed(state, i, "baseline", moved, rules.retried);
  }
  if (rules.idempotent && b.status === "comparing") return at({ ...b, workflow: "compare" });
  return at({ ...b, workflow: "fail" });
}

function autoAccepted(b: Build, rules: Rules): Build {
  const changed = b.outcome === "changed" || b.outcome === "new";
  return rules.defaultBranch && changed ? { ...b, review: "accepted" } : b;
}

function finishSteps(state: State, i: number, rules: Rules): Step<State>[] {
  const b = state.builds[i] as Build;
  const at = (after: Build) => committed(state, i, "finish", after, false);
  if (!rules.guarded || b.status === "comparing") {
    const reviewed = autoAccepted(b, rules);
    const settled = { ...withStatus(reviewed, settledStatus(reviewed)), workflow: "done" as const };
    return committed(state, i, "finish", settled, rules.retried);
  }
  if (rules.idempotent && FINISHED.includes(b.status)) return at({ ...b, workflow: "done" });
  return at({ ...b, workflow: "fail" });
}

function failedStatus(b: Build, rules: Rules): Status {
  return !rules.idempotent || IN_PROGRESS.includes(b.status) ? "failed" : b.status;
}

function captureSteps(state: State, i: number, images: boolean): Step<State>[] {
  const b = state.builds[i] as Build;
  const verb = images ? "store the uploaded images of" : "capture";
  const capture = (budget: "left" | "spent", label: string, after: Build) =>
    step(state, "Workflow", `${verb} build ${i}${label}`, { type: "capture", build: i, budget }, (builds) => {
      builds[i] = after;
    });
  if (b.status !== "capturing") return [capture("left", "", { ...b, workflow: "fail" })];
  if (images) return [capture("left", "", { ...b, workflow: "baseline" })];
  const captured = { ...b, browserUsed: true };
  return [
    capture("left", "", { ...captured, workflow: "baseline" }),
    capture("spent", ": the browser budget is used up", { ...captured, workflow: "fail", gaveUp: true }),
  ];
}

function workflowSteps(state: State, i: number, rules: Rules): Step<State>[] {
  const b = state.builds[i] as Build;
  const at = (type: WorkflowOp, after: Build) => committed(state, i, type, after, false);

  switch (b.workflow) {
    case "plan":
      return at("plan", { ...b, workflow: "capture" });
    case "capture":
      return captureSteps(state, i, rules.images);
    case "baseline":
      return baselineSteps(state, i, rules);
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
      return compareSteps(state, i, rules);
    case "finish":
      return finishSteps(state, i, rules);
    case "fail":
      return at("fail", { ...b, status: failedStatus(b, rules), workflow: "done" });
    default:
      return [];
  }
}

const VERDICTS: [Verdict, string][] = [
  ["accepted", "accept"],
  ["rejected", "reject"],
  [null, "undo the verdict on"],
];

/** CI finalized a later build of the branch: that one shows what the branch looks like now. */
const replaced = (builds: Build[], i: number) =>
  builds.some((later, j) => j > i && later.status !== "none" && later.status !== "uploading");

/** The builds a reviewer may give a verdict, and the build with a verdict written now. */
function verdictsOn(state: State, i: number, rules: Rules): [Verdict, string, Build][] {
  const b = state.builds[i] as Build;
  const late = replaced(state.builds, i);
  if (!REVIEWABLE.includes(b.status) || (late && rules.reviewLatestOnly)) return [];
  return VERDICTS.filter(([verdict]) => verdict !== b.review).map(([verdict, verb]) => [
    verdict,
    verb,
    { ...b, review: verdict, lateVerdict: b.lateVerdict || late },
  ]);
}

const reviewerSteps =
  (rules: Rules) =>
  (state: State, i: number): Step<State>[] =>
    verdictsOn(state, i, rules).map(([verdict, verb, reviewed]) =>
      step(state, "Reviewer", `${verb} build ${i}`, { type: "review", build: i, verdict }, (builds) => {
        builds[i] = withStatus(reviewed, settledStatus(reviewed));
      }),
    );

function withRequest(build: Build, r: number, request: ReviewRequest): Build {
  return { ...build, reviewers: build.reviewers.map((old, k) => (k === r ? request : old)) };
}

const IDLE: ReviewRequest = { phase: "idle", counted: null };

const writeCounted = (b: Build, counted: Status) =>
  REVIEWABLE.includes(b.status) ? withStatus(b, counted) : b;

function settleStatement(b: Build, r: number, atomic: boolean): [string, Build] {
  const request = b.reviewers[r] as ReviewRequest;
  if (atomic)
    return [
      "count the verdicts and write the status of",
      withRequest(writeCounted(b, settledStatus(b)), r, IDLE),
    ];
  if (request.phase === "written") {
    return ["count the verdicts of", withRequest(b, r, { phase: "counted", counted: settledStatus(b) })];
  }
  return ["write the counted status of", withRequest(writeCounted(b, request.counted as Status), r, IDLE)];
}

function reviewStatement(state: State, i: number, r: number, rules: Rules): Step<State>[] {
  const b = state.builds[i] as Build;
  const say = (what: string, after: Build) =>
    step(state, `Reviewer ${r}`, `${what} build ${i}`, undefined, (builds) => {
      builds[i] = after;
    });
  if ((b.reviewers[r] as ReviewRequest).phase !== "idle") {
    return [say(...settleStatement(b, r, rules.atomicSettle))];
  }
  return verdictsOn(state, i, rules).map(([, verb, reviewed]) =>
    say(`${verb}`, withRequest(reviewed, r, { phase: "written", counted: null })),
  );
}

const reviewStatements =
  (rules: Rules) =>
  (state: State, i: number): Step<State>[] => {
    const b = state.builds[i] as Build;
    return b.reviewers.flatMap((_request, r) => reviewStatement(state, i, r, rules));
  };

const reviewing = (b: Build) => b.reviewers.some((request) => request.phase !== "idle");

const every = (holds: (build: Build, i: number, builds: Build[]) => boolean) => (state: State) =>
  state.builds.every(holds);

/** What CI, the capture workflow and reviewers can do to the builds of one branch. */
export function buildLifecycle(options: Options = {}): Model<State> {
  const byStatement = options.granularity !== "operation";
  const rules: Rules = {
    guarded: options.guardedWrites ?? true,
    retried: options.retriedSteps ?? true,
    idempotent: options.idempotentSteps ?? true,
    atomicSettle: options.atomicSettle ?? true,
    defaultBranch: options.defaultBranch ?? false,
    images: options.images ?? false,
    reviewLatestOnly: options.reviewLatestOnly ?? true,
  };
  const finalizeSteps = byStatement ? finalizeByStatement : finalizeAtOnce;
  const reviewSteps = byStatement ? reviewStatements(rules) : reviewerSteps(rules);
  const reviewers = byStatement ? Array.from({ length: options.reviewers ?? 2 }, () => IDLE) : [];
  return {
    name: "build lifecycle",
    initial: { builds: Array.from({ length: options.builds ?? 2 }, () => ({ ...EMPTY, reviewers })) },
    steps(state) {
      return state.builds.flatMap((_build, i) => [
        ...createSteps(state, i),
        ...finalizeSteps(state, i),
        ...workflowSteps(state, i, rules),
        ...reviewSteps(state, i),
      ]);
    },
    invariants: {
      "a build replaced by a newer one stays failed": every((b) => !b.superseded || b.status === "failed"),
      "a build fails only when it is replaced, its workflow gives up or its story does not render": every(
        (b) => b.status !== "failed" || b.superseded || b.gaveUp || b.outcome === "error",
      ),
      "a build keeps its verdict once CI finalized a newer build": every((b) => !b.lateVerdict),
      "a build never gets more than one workflow": every((b) => b.workflows <= 1),
      "a build of a project that uploads images never opens a browser": every(
        (b) => !rules.images || !b.browserUsed,
      ),
      "a workflow that is over does not leave its build in progress": every(
        (b) => !["done", "stopped"].includes(b.workflow) || !IN_PROGRESS.includes(b.status),
      ),
      "a baseline is an earlier build that was passed or accepted": every(
        (b, i, builds) => b.baseline === null || (b.baseline < i && builds[b.baseline]?.wasGood === true),
      ),
      "once reviews are answered, the status follows from the comparison and the verdict": every(
        (b) => reviewing(b) || ![...REVIEWABLE, "passed"].includes(b.status) || b.status === settledStatus(b),
      ),
    },
  };
}

export function allSettled(state: State): boolean {
  return state.builds.every((b) => !IN_PROGRESS.includes(b.status));
}
