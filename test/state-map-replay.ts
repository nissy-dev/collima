import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Build, buildLifecycle, type Op, type State } from "../spec/build-lifecycle";
import { coveringTraces, explore, type Step } from "../spec/checker";
import type { BuildRow, SnapshotRow } from "../src/worker/env";
import { planImages, storeImagesBatch } from "../src/worker/images";
import { limits, recordBrowserTime } from "../src/worker/limits";
import {
  captureBatch,
  chooseBaseline,
  compareBatch,
  failBuild,
  finishBuild,
  planSnapshots,
} from "../src/worker/pipeline";
import { fake, installFakeCapture } from "./fake-capture";
import {
  call,
  createProject,
  createTestEnv,
  describeFiles,
  type Json,
  login,
  solid,
  storybook,
  type TestEnv,
} from "./helpers";
import { integrityProblems } from "./integrity";

installFakeCapture();

const SAME = await solid(20, 20, [255, 255, 255]);
const CHANGED = await solid(20, 20, [255, 0, 0]);
const realWorkerReplayTimeoutMs = 300_000;

const RENDER_ERROR = { error: "The story threw while rendering" };

let t: TestEnv;
beforeAll(async () => {
  t = await createTestEnv();
});
afterAll(() => t.dispose());

class Replay {
  private ids: string[] = [];
  private failures = new Map<number, string>();

  constructor(
    private token: string,
    private cookie: string,
    private trace: Step<State>[],
    private branch: string,
    private images: boolean,
  ) {}

  private compareOutcome(index: number): string {
    const compare = this.trace
      .map((s) => s.op as Op | undefined)
      .find((op) => op?.type === "compare" && op.build === index);
    return compare?.type === "compare" ? compare.outcome : "same";
  }

  private render(index: number) {
    const outcome = this.compareOutcome(index);
    if (outcome === "error") return RENDER_ERROR;
    return outcome === "changed" ? CHANGED : SAME;
  }

  private async capture(op: Extract<Op, { type: "capture" }>): Promise<void> {
    if (this.images) {
      await this.runStepRecordingFailure(op.build, (build) => storeImagesBatch(t.env, build));
      expect(fake.browsers, "an images build opened a browser").toBe(0);
      return;
    }
    fake.renders.set("a--a", this.render(op.build));
    const budget = limits(t.env).browserMinutesPerDay * 60_000;
    if (op.budget === "spent") await recordBrowserTime(t.env, this.ids[op.build] as string, budget);
    await this.runStepRecordingFailure(op.build, (build) =>
      captureBatch(t.env, build, { index: 0, count: 1 }, null),
    );
    await t.env.DB.prepare("DELETE FROM usage").run();
  }

  private async runStepRecordingFailure(index: number, run: (id: string) => Promise<unknown>): Promise<void> {
    try {
      await run(this.ids[index] as string);
    } catch (err) {
      this.failures.set(index, err instanceof Error ? err.message : String(err));
    }
  }

  private async declaration(index: number) {
    if (this.images) {
      const png = this.render(index) as Uint8Array;
      const [file] = await describeFiles({ a: png });
      return { files: [file!], body: { images: [{ name: "a", hash: file!.hash, size: file!.size }] } };
    }
    const distinctPerBuild = { v: String(index) };
    const files = await describeFiles(storybook({ "a--a": {} }, distinctPerBuild));
    return { files, body: { files: files.map(({ path, hash, size }) => ({ path, hash, size })) } };
  }

  async apply(op: Op): Promise<void> {
    const id = this.ids[op.build] as string;
    switch (op.type) {
      case "create": {
        const { files, body } = await this.declaration(op.build);
        const res = await call(t, "/api/ci/builds", {
          method: "POST",
          token: this.token,
          body: { branch: this.branch, commit: "0123456789abcdef0123456789abcdef01234567", ...body },
        });
        const created = (await res.json()) as { id: string; missing: string[] };
        for (const file of files.filter((f) => created.missing.includes(f.hash))) {
          await call(t, `/api/ci/builds/${created.id}/files/${file.hash}`, {
            method: "PUT",
            token: this.token,
            raw: file.bytes,
          });
        }
        this.ids[op.build] = created.id;
        return;
      }
      case "finalize": {
        Object.assign(t.env.CAPTURE_WORKFLOW, {
          get: async (workflowId: string) => {
            if (op.terminate === "fails") throw new Error("The workflow could not be terminated");
            return { terminate: async () => void t.terminatedWorkflows.push(workflowId) };
          },
        });
        const res = await call(t, `/api/ci/builds/${id}/finalize`, { method: "POST", token: this.token });
        expect(res.status).toBe(200);
        for (const stopped of t.terminatedWorkflows) this.failures.delete(this.ids.indexOf(stopped));
        return;
      }
      case "plan":
        return this.runStepRecordingFailure(op.build, (build) =>
          this.images ? planImages(t.env, build) : planSnapshots(t.env, build),
        );
      case "capture":
        return this.capture(op);
      case "baseline":
        return this.runStepRecordingFailure(op.build, (build) => chooseBaseline(t.env, build));
      case "compare":
        return this.runStepRecordingFailure(op.build, (build) => compareBatch(t.env, build));
      case "finish":
        return this.runStepRecordingFailure(op.build, (build) => finishBuild(t.env, build));
      case "fail":
        expect(this.failures.has(op.build), "the model fails a build that the code did not").toBe(true);
        await failBuild(t.env, id, this.failures.get(op.build) as string);
        this.failures.delete(op.build);
        return;
      case "review": {
        const res = await call(t, `/api/builds/${id}/review`, {
          method: "POST",
          cookie: this.cookie,
          // Ids let a review replace an existing verdict.
          body: { review: op.verdict, snapshotIds: await this.snapshotIds(id) },
        });
        expect(res.status).toBe(200);
        return;
      }
    }
  }

  private cancelledBeforeFailStep(id: string): boolean {
    return this.failures.has(this.ids.indexOf(id));
  }

  private async snapshotIds(id: string): Promise<number[]> {
    const { results } = await t.env.DB.prepare("SELECT id FROM snapshots WHERE build_id = ?")
      .bind(id)
      .all<{ id: number }>();
    return results.map((r) => r.id);
  }

  async observe(): Promise<Json[]> {
    return Promise.all(
      this.ids.map(async (id) => {
        const build = await t.env.DB.prepare("SELECT * FROM builds WHERE id = ?").bind(id).first<BuildRow>();
        const snapshot = await t.env.DB.prepare("SELECT * FROM snapshots WHERE build_id = ? LIMIT 1")
          .bind(id)
          .first<SnapshotRow>();
        return {
          status: build?.status,
          baseline: build?.baseline_build_id ? this.ids.indexOf(build.baseline_build_id) : null,
          review: snapshot?.review ?? null,
          workflows: t.startedWorkflows.filter((workflowId) => workflowId === id).length,
          stopped: t.terminatedWorkflows.includes(id),
          failing: this.cancelledBeforeFailStep(id),
          captureLink: build?.capture_key != null,
        };
      }),
    );
  }
}

function predicted(state: State): Json[] {
  return state.builds
    .filter((b) => b.status !== "none")
    .map((b: Build) => ({
      status: b.status,
      baseline: b.baseline,
      review: b.review,
      workflows: b.workflows,
      stopped: b.workflow === "stopped",
      failing: b.workflow === "fail",
      captureLink: b.status === "capturing",
    }));
}

export interface World {
  branch: string;
  defaultBranch: boolean;
  images: boolean;
}

/** One test file per world, so that the worlds replay in parallel. */
export function replayWorld(name: string, world: World): void {
  describe(`the state map of builds on ${name} matches the real system`, () => replay(world));
}

function replay({ branch, defaultBranch, images }: World): void {
  const model = buildLifecycle({ granularity: "operation", retriedSteps: false, defaultBranch, images });
  const exploration = explore(model);
  const traces = coveringTraces(model, exploration);

  it("has something to replay", () => {
    expect(exploration.violation).toBeNull();
    expect(exploration.edges.length).toBeGreaterThan(100);
    expect(traces.length).toBeGreaterThan(10);
  });

  it(
    `behaves as the model says on all ${exploration.edges.length} transitions`,
    async () => {
      for (const [n, trace] of traces.entries()) {
        await t.reset();
        fake.reset();
        const cookie = await login(t);
        const capture = images ? "images" : "storybook";
        const replay = new Replay(
          await createProject(t, cookie, "demo", { capture }),
          cookie,
          trace,
          branch,
          images,
        );
        const done: string[] = [];
        for (const step of trace) {
          await replay.apply(step.op as Op);
          done.push(`${step.actor}: ${step.action}`);
          const after = `trace ${n} after\n  ${done.join("\n  ")}`;
          expect(await replay.observe(), after).toEqual(predicted(step.next));
          expect(await integrityProblems(t.env), after).toEqual([]);
        }
      }
    },
    realWorkerReplayTimeoutMs,
  );
}
