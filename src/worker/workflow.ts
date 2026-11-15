import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { browserDriver } from "./capture";
import type { CaptureParams, Env } from "./env";
import { limits } from "./limits";
import {
  CAPTURE_BATCH,
  captureBatch,
  chooseBaseline,
  compareBatch,
  failBuild,
  finishBuild,
  planSnapshots,
  reportStarted,
} from "./pipeline";

/**
 * Durable pipeline for one build: plan -> capture (batched) -> compare (batched) -> finish.
 * Every step is idempotent, so a retried step picks up where the failed attempt stopped.
 */
export class CaptureWorkflow extends WorkflowEntrypoint<Env, CaptureParams> {
  async run(event: WorkflowEvent<CaptureParams>, step: WorkflowStep) {
    await runCapture(this.env, event.payload.buildId, step);
  }
}

/** The pipeline itself, separate from the entrypoint class so that it can be driven directly. */
export async function runCapture(env: Env, buildId: string, step: WorkflowStep): Promise<void> {
  // One browser session per shard; kept so the browsers can be closed whatever happens.
  const sessions: (string | null)[] = [];
  const closeBrowsers = () => Promise.all(sessions.map((id) => browserDriver.closeBrowser(env, id)));
  try {
    const queued = await step.do("plan", async () => {
      const count = await planSnapshots(env, buildId);
      await reportStarted(env, buildId);
      return count;
    });

    // Shards split the snapshots between browsers and run side by side.
    // `queued` is 0 when an identical earlier build supplied every screenshot.
    const { browsers } = limits(env);
    const count = Math.min(browsers, Math.ceil(queued / CAPTURE_BATCH));
    const captureShard = async (index: number) => {
      sessions[index] = null;
      for (let i = 0; ; i++) {
        const batch: { remaining: number; sessionId: string | null } = await step.do(
          `capture ${index + 1}/${count} #${i}`,
          // Retries cover transient failures, the new-browser rate limit of Workers Free
          // (1 per 20s), and waiting for a free slot under MAX_CONCURRENT_BROWSERS.
          { retries: { limit: 10, delay: "30 seconds", backoff: "constant" }, timeout: "10 minutes" },
          () => captureBatch(env, buildId, { index, count }, sessions[index] ?? null),
        );
        sessions[index] = batch.sessionId;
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
