import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Build, baselines, LINEAGES, type Op, type Options, type State } from "../spec/baselines";
import { coveringTraces, explore } from "../spec/checker";
import type { Env } from "../src/worker/env";
import { DAY_MS } from "../src/worker/limits";
import { chooseBaseline } from "../src/worker/pipeline";
import { cleanup } from "../src/worker/retention";
import { createTestEnv, type TestEnv } from "./helpers";

const { pushes, forkMain } = LINEAGES;
const OPTIONS: Options = {
  lineages: [pushes, forkMain],
  builds: 2,
  days: 2,
  idleDays: 2,
  keepDays: 1,
  retentionDays: 3,
};
const model = baselines(OPTIONS);
const exploration = explore(model);
const traces = coveringTraces(model, exploration);
const START = Date.UTC(2026, 0, 1);
const STATUS: Record<string, Build["status"]> = { passed: "good", accepted: "good" };
const replayTimeoutMs = 300_000;

let t: TestEnv;
beforeAll(async () => {
  t = await createTestEnv();
});
afterAll(() => t.dispose());

const noon = (state: State) => START + state.today * DAY_MS + DAY_MS / 2;
const id = (build: number) => `b${build}`;

function configured(): Env {
  return {
    ...t.env,
    BRANCH_IDLE_DAYS: String(OPTIONS.idleDays),
    BRANCH_KEEP_DAYS: String(OPTIONS.keepDays),
    RETENTION_DAYS: String(OPTIONS.retentionDays),
  };
}

async function create(op: Extract<Op, { type: "create" }>, state: State): Promise<void> {
  const lineage = OPTIONS.lineages[op.lineage]!;
  await t.env.DB.prepare(
    `INSERT INTO builds (id, project_id, number, branch, commit_sha, base_branch, status, viewports, created_at, pr_number)
     VALUES (?, 'demo', ?, ?, ?, ?, 'uploading', '[1280]', ?, ?)`,
  )
    .bind(
      id(op.build),
      op.build + 1,
      lineage.branch,
      `c${op.build}`,
      lineage.base,
      START + state.today * DAY_MS + op.build,
      lineage.pr,
    )
    .run();
}

async function setStatus(build: number, status: string): Promise<void> {
  await t.env.DB.prepare("UPDATE builds SET status = ? WHERE id = ?").bind(status, id(build)).run();
}

async function apply(op: Op, before: State, after: State): Promise<void> {
  switch (op.type) {
    case "create":
      return create(op, before);
    case "finalize":
      await setStatus(op.build, "capturing");
      for (const [j, b] of after.builds.entries()) if (b.status === "failed") await setStatus(j, "failed");
      return;
    case "baseline":
      await chooseBaseline(configured(), id(op.build), noon(before));
      return;
    case "finish":
      return setStatus(op.build, op.outcome === "good" ? "passed" : "pending");
    case "accept":
      return setStatus(op.build, "accepted");
    case "retention":
      await cleanup(configured(), noon(before));
      return;
    case "day":
      return;
  }
}

async function observe(state: State): Promise<Pick<Build, "status" | "baseline">[]> {
  const { results } = await t.env.DB.prepare("SELECT id, status, baseline_build_id FROM builds").all<{
    id: string;
    status: string;
    baseline_build_id: string | null;
  }>();
  return state.builds.map((_b, i) => {
    const row = results.find((r) => r.id === id(i));
    if (!row) return { status: "deleted", baseline: null };
    const baseline = row.baseline_build_id === null ? null : Number(row.baseline_build_id.slice(1));
    return { status: STATUS[row.status] ?? (row.status as Build["status"]), baseline };
  });
}

const predicted = (state: State) =>
  state.builds.map((b) => ({ status: b.status, baseline: b.status === "deleted" ? null : b.baseline }));

describe("the baseline choice and retention match the model", () => {
  it("has something to replay", () => {
    expect(exploration.violation).toBeNull();
    expect(traces.length).toBeGreaterThan(50);
  });

  it(
    `behaves as the model says on all ${exploration.edges.length} transitions`,
    async () => {
      for (const [n, trace] of traces.entries()) {
        await t.reset();
        await t.env.DB.prepare(
          "INSERT INTO projects (id, name, default_branch, token_hash, created_at) VALUES ('demo', 'demo', 'main', 'h', 0)",
        ).run();
        let state = model.initial;
        const done: string[] = [];
        for (const step of trace) {
          await apply(step.op as Op, state, step.next);
          done.push(`${step.actor}: ${step.action}`);
          expect(await observe(step.next), `trace ${n} after\n  ${done.join("\n  ")}`).toEqual(
            predicted(step.next),
          );
          state = step.next;
        }
      }
    },
    replayTimeoutMs,
  );
});
