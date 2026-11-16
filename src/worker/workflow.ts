import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { browserDriver } from "./capture";
import type { CaptureParams, Env } from "./env";
import { limits } from "./limits";
import {
  CAPTURE_BATCH,
  captureBatch,
  chooseBaseline,
  compareBatch,
  copyRemovedBatch,
  failBuild,
  finishBuild,
  markRemoved,
  planSnapshots,
  reportStarted,
} from "./pipeline";

/** Steps are idempotent, so a retry resumes after the last step that finished. */
export class CaptureWorkflow extends WorkflowEntrypoint<Env, CaptureParams> {
  async run(event: WorkflowEvent<CaptureParams>, step: WorkflowStep) {
    await runCapture(this.env, event.payload.buildId, step);
  }
}

export async function runCapture(env: Env, buildId: string, step: WorkflowStep): Promise<void> {
  const sessionIds: (string | null)[] = [];
  const closeBrowsers = () => Promise.all(sessionIds.map((id) => browserDriver.closeBrowser(env, id)));
  try {
    const queued = await step.do("plan", async () => {
      const count = await planSnapshots(env, buildId);
      await reportStarted(env, buildId);
      return count;
    });

    const { browsers } = limits(env);
    const count = Math.min(browsers, Math.ceil(queued / CAPTURE_BATCH));
    const captureShard = async (index: number) => {
      sessionIds[index] = null;
      for (let i = 0; ; i++) {
        const batch: { remaining: number; sessionId: string | null } = await step.do(
          `capture ${index + 1}/${count} #${i}`,
          // Workers Free starts one browser per 20s; retries also wait for a free browser.
          { retries: { limit: 10, delay: "30 seconds", backoff: "constant" }, timeout: "10 minutes" },
          () => captureBatch(env, buildId, { index, count }, sessionIds[index] ?? null),
        );
        sessionIds[index] = batch.sessionId;
        if (batch.remaining === 0) break;
      }
    };
    await Promise.all(Array.from({ length: count }, (_, index) => captureShard(index)));
    await step.do("close browsers", async () => {
      await closeBrowsers();
    });

    await step.do("choose baseline", () => chooseBaseline(env, buildId));
    for (let i = 0; ; i++) {
      const remaining = await step.do(`compare ${i}`, () => compareBatch(env, buildId));
      if (remaining === 0) break;
    }

    await step.do("mark removed", () => markRemoved(env, buildId));
    for (let i = 0; ; i++) {
      const copied = await step.do(`copy removed ${i}`, () => copyRemovedBatch(env, buildId));
      if (copied === 0) break;
    }

    await step.do("finish", async () => {
      await finishBuild(env, buildId);
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await step.do("fail", async () => {
      await closeBrowsers();
      await failBuild(env, buildId, message);
    });
  }
}
