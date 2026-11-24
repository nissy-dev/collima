import type { Model, Step } from "./checker";

/** A branch and pull request that builds come from; the project's default branch is `main`. */
export interface Lineage {
  name: string;
  branch: string;
  base: string;
  pr: number | null;
}

export const DEFAULT_BRANCH = "main";

export const LINEAGES = {
  pushes: { name: "pushes to main", branch: DEFAULT_BRANCH, base: DEFAULT_BRANCH, pr: null },
  forkMain: {
    name: "pull request 5 from a fork's main",
    branch: DEFAULT_BRANCH,
    base: DEFAULT_BRANCH,
    pr: 5,
  },
  feature: { name: "pull request 6 from feature", branch: "feature", base: DEFAULT_BRANCH, pr: 6 },
  forkFeature: {
    name: "pull request 7 from a fork's feature",
    branch: "feature",
    base: DEFAULT_BRANCH,
    pr: 7,
  },
  stacked: { name: "pull request 8 on top of feature", branch: "stacked", base: "feature", pr: 8 },
  queue: {
    name: "the merge queue of pull request 6",
    branch: "gh-readonly-queue/main/pr-6",
    base: DEFAULT_BRANCH,
    pr: 6,
  },
} satisfies Record<string, Lineage>;

export type Status = "uploading" | "capturing" | "comparing" | "good" | "pending" | "failed" | "deleted";

/** `day`: the day it was created; builds of one day are created in the order of their numbers. */
export interface Build {
  lineage: number;
  day: number;
  status: Status;
  baseline: number | null;
}

/** `selected`: builds a retention run picked and has not deleted yet. `lost`: what broke an invariant. */
export interface State {
  today: number;
  builds: Build[];
  selected: number[] | null;
  lost: string | null;
}

export type Op =
  | { type: "create"; build: number; lineage: number }
  | { type: "finalize" | "baseline" | "accept"; build: number }
  | { type: "finish"; build: number; outcome: "good" | "pending" }
  | { type: "day" }
  | { type: "retention" };

/**
 * Days are counted as in the code: everything of a day happens before its noon, and the retention run
 * and the choice of a baseline happen at noon. `granularity: "statement"` lets builds change between the
 * retention run's query and its deletions. `guards: false` models the code before retention kept what a
 * waiting build would compare with, and before freshness ignored other uploads.
 */
export interface Options {
  lineages: Lineage[];
  builds: number;
  days: number;
  idleDays: number;
  keepDays: number;
  retentionDays: number;
  granularity?: "statement" | "operation";
  guards?: boolean;
}

const IN_PROGRESS: Status[] = ["uploading", "capturing"];
const RUNNING: Status[] = ["capturing", "comparing"];
const GOOD: Status[] = ["good"];

type World = Options & { guards: boolean };

const exists = (b: Build) => b.status !== "deleted";
const lineageOf = (w: World, b: Build) => w.lineages[b.lineage] as Lineage;
const isPush = (l: Lineage) => l.branch === DEFAULT_BRANCH && l.pr === null;
const samePr = (a: number | null, b: number | null) => a !== null && a === b;

function lastDayOf(
  builds: Build[],
  lineage: number,
  counts: (b: Build, j: number) => boolean = () => true,
): number {
  return Math.max(
    ...builds.filter((b, j) => exists(b) && b.lineage === lineage && counts(b, j)).map((b) => b.day),
  );
}

function newestGoodOf(builds: Build[], lineage: number): number {
  return builds.findLastIndex((b) => b.lineage === lineage && GOOD.includes(b.status));
}

function mayCompareWith(x: Lineage, b: Lineage): boolean {
  const related = [x.branch, x.base].includes(b.branch) || samePr(b.pr, x.pr) || isPush(b);
  const notAnotherPrOnMain = b.branch !== DEFAULT_BRANCH || b.pr === null || samePr(b.pr, x.pr);
  const notAnotherPrOnBranch = !(b.branch === x.branch && b.pr !== null && x.pr !== null && b.pr !== x.pr);
  return related && notAnotherPrOnMain && notAnotherPrOnBranch;
}

function closeness(x: Lineage, b: Lineage): number {
  const sameBranch =
    b.branch === x.branch && (x.branch !== DEFAULT_BRANCH || x.pr === null || samePr(b.pr, x.pr));
  return sameBranch || b.branch === x.base || samePr(b.pr, x.pr) ? 1 : 0;
}

/**
 * chooseBaseline in src/worker/pipeline.ts, for build `i`. A lineage is fresh by its builds that are
 * not still uploading, since retention may delete those any time after a day.
 */
export function chooseBaseline(w: World, builds: Build[], today: number, i: number): number | null {
  const x = lineageOf(w, builds[i] as Build);
  const counts = (b: Build, j: number) => !w.guards || b.status !== "uploading" || j === i;
  const fresh = (b: Build) => today - lastDayOf(builds, b.lineage, counts) <= w.idleDays - 2;
  let best: number | null = null;
  builds.forEach((b, j) => {
    const l = lineageOf(w, b);
    if (j >= i || !GOOD.includes(b.status) || !mayCompareWith(x, l)) return;
    if (!isPush(l) && !fresh(b)) return;
    if (best === null || closeness(x, l) >= closeness(x, lineageOf(w, builds[best] as Build))) best = j;
  });
  return best;
}

function waitingBuildUses(w: World, builds: Build[], today: number, i: number): number | null {
  if (w.guards) return chooseBaseline(w, builds, today, i);
  const below = builds.findLastIndex((d, j) => j < i && isPush(lineageOf(w, d)) && GOOD.includes(d.status));
  return below === -1 ? null : below;
}

function inUse(w: World, builds: Build[], today: number): Set<number> {
  const used = new Set<number>();
  builds.forEach((x, i) => {
    if (RUNNING.includes(x.status)) used.add(i);
    if (RUNNING.includes(x.status) && x.baseline !== null) used.add(x.baseline);
    if (!IN_PROGRESS.includes(x.status)) return;
    const baseline = waitingBuildUses(w, builds, today, i);
    if (baseline !== null) used.add(baseline);
  });
  return used;
}

function newerInLineage(builds: Build[], i: number): number {
  const b = builds[i] as Build;
  return builds.filter((o, j) => j > i && exists(o) && o.lineage === b.lineage).length;
}

/** The builds cleanup in src/worker/retention.ts deletes. */
export function expired(w: World, builds: Build[], today: number): number[] {
  const used = inUse(w, builds, today);
  return builds.flatMap((b, i) => {
    if (!exists(b) || used.has(i)) return [];
    const newestGood = newestGoodOf(builds, b.lineage) === i;
    const push = isPush(lineageOf(w, b));
    const old = push && b.day <= today - w.retentionDays && !newestGood;
    const idle = !push && lastDayOf(builds, b.lineage) <= today - w.idleDays;
    const behind = !push && b.day <= today - w.keepDays && newerInLineage(builds, i) >= 2 && !newestGood;
    const abandoned = b.status === "uploading" && b.day <= today - 1;
    return old || idle || behind || abandoned ? [i] : [];
  });
}

/** supersedeOlderBuilds in src/worker/app.ts: the builds a new capture of `i` stops. */
export function superseded(w: World, builds: Build[], i: number): number[] {
  const x = lineageOf(w, builds[i] as Build);
  return builds.flatMap((b, j) => {
    const l = lineageOf(w, b);
    const sameBranch = j < i && l.branch === x.branch && RUNNING.includes(b.status);
    const onMain = l.branch !== DEFAULT_BRANCH || l.pr === x.pr;
    const samePrOrPush = l.pr === null || x.pr === null || l.pr === x.pr;
    return sameBranch && onMain && samePrOrPush ? [j] : [];
  });
}

function withBuild(state: State, i: number, change: Partial<Build>): Build[] {
  return state.builds.map((b, j) => (j === i ? { ...b, ...change } : b));
}

function at(
  state: State,
  actor: string,
  action: string,
  op: Op | undefined,
  next: Partial<State>,
): Step<State> {
  return { actor, action, op, next: { ...state, ...next } };
}

function buildSteps(o: World, state: State, i: number): Step<State>[] {
  const b = state.builds[i] as Build;
  const say = (action: string, op: Op, change: Partial<Build>) =>
    at(state, "CI", `${action} build ${i}`, op, { builds: withBuild(state, i, change) });
  switch (b.status) {
    case "uploading": {
      const builds = withBuild(state, i, { status: "capturing" });
      for (const j of superseded(o, builds, i)) builds[j] = { ...(builds[j] as Build), status: "failed" };
      return [at(state, "CI", `finalize build ${i}`, { type: "finalize", build: i }, { builds })];
    }
    case "capturing": {
      const baseline = chooseBaseline(o, state.builds, state.today, i);
      return [
        say("choose the baseline of", { type: "baseline", build: i }, { status: "comparing", baseline }),
      ];
    }
    case "comparing":
      return (["good", "pending"] as const).map((outcome) =>
        say(`finish as ${outcome}`, { type: "finish", build: i, outcome }, { status: outcome }),
      );
    case "pending":
      return [say("accept", { type: "accept", build: i }, { status: "good" })];
    default:
      return [];
  }
}

function createSteps(o: World, state: State): Step<State>[] {
  if (state.builds.length >= o.builds) return [];
  const i = state.builds.length;
  return o.lineages.map((l, lineage) =>
    at(
      state,
      "CI",
      `create build ${i} for ${l.name}`,
      { type: "create", build: i, lineage },
      {
        builds: [...state.builds, { lineage, day: state.today, status: "uploading", baseline: null }],
      },
    ),
  );
}

/** What each build waiting for a baseline, and a new build of each live lineage, would compare with. */
function choices(o: World, state: State): Map<string, number | null> {
  const seen = new Map<string, number | null>();
  state.builds.forEach((b, i) => {
    if (!IN_PROGRESS.includes(b.status)) return;
    seen.set(`build ${i}`, chooseBaseline(o, state.builds, state.today, i));
  });
  o.lineages.forEach((l, lineage) => {
    const live = state.builds.some((b) => exists(b) && b.lineage === lineage);
    if (!live || state.today - lastDayOf(state.builds, lineage) >= o.idleDays) return;
    const next = [
      ...state.builds,
      { lineage, day: state.today, status: "uploading" as const, baseline: null },
    ];
    seen.set(`a new build of ${l.name}`, chooseBaseline(o, next, state.today, next.length - 1));
  });
  return seen;
}

function deleteBuilds(o: World, state: State, ids: number[]): Partial<State> {
  const builds = state.builds.map((b, j) => (ids.includes(j) ? { ...b, status: "deleted" as const } : b));
  const after = choices(o, { ...state, builds });
  const lost = [...choices(o, state)].find(([who, before]) => after.has(who) && after.get(who) !== before);
  const said = lost ? `${lost[0]} compared with ${lost[1]}, then ${after.get(lost[0])}` : null;
  return { builds, lost: state.lost ?? said };
}

/** Each deletion checks the rules again, so a build that changed since the run picked it stays. */
function deleteIfExpired(o: World, state: State, id: number): State {
  if (o.guards && !expired(o, state.builds, state.today).includes(id)) return state;
  return { ...state, ...deleteBuilds(o, state, [id]) };
}

function retentionSteps(o: World, state: State): Step<State>[] {
  const say = (action: string, op: Op | undefined, next: Partial<State>) =>
    at(state, "Retention", action, op, next);
  if (o.granularity !== "statement") {
    const picked = expired(o, state.builds, state.today);
    return [
      say(
        "run",
        { type: "retention" },
        picked.reduce((s, id) => deleteIfExpired(o, s, id), state),
      ),
    ];
  }
  if (state.selected === null) {
    return [say("pick expired builds", undefined, { selected: expired(o, state.builds, state.today) })];
  }
  const [first, ...rest] = state.selected;
  if (first === undefined) return [say("finish", undefined, { selected: null })];
  return [say(`delete build ${first}`, undefined, { ...deleteIfExpired(o, state, first), selected: rest })];
}

function daySteps(o: World, state: State): Step<State>[] {
  if (state.today >= o.days || state.selected !== null) return [];
  return [at(state, "Clock", "a day passes", { type: "day" }, { today: state.today + 1 })];
}

/** Builds of several branches and pull requests, their baselines, and the hourly retention run. */
export function baselines(options: Options): Model<State> {
  const o: World = { ...options, guards: options.guards ?? true };
  return {
    name: "baselines and retention",
    initial: { today: 0, builds: [], selected: null, lost: null },
    steps(state) {
      return [
        ...createSteps(o, state),
        ...state.builds.flatMap((_b, i) => buildSteps(o, state, i)),
        ...retentionSteps(o, state),
        ...daySteps(o, state),
      ];
    },
    invariants: {
      "retention never deletes the baseline of a comparison": (state) =>
        state.builds.every(
          (b) => b.status !== "comparing" || b.baseline === null || exists(state.builds[b.baseline] as Build),
        ),
      "retention never changes what a waiting build or a new build of a live lineage compares with": (
        state,
      ) => state.lost === null,
      "a baseline is an earlier build": (state) =>
        state.builds.every((b, i) => b.baseline === null || b.baseline < i),
    },
  };
}
