import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { browserDriver } from "./capture";
import type { CaptureKind, CaptureParams, Env } from "./env";
import { planImages, storeImagesBatch } from "./images";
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

export const CAPTURE_STEP_OPTIONS = {
  retries: { limit: 3, delay: "1 second", backoff: "constant" },
  timeout: "10 minutes",
} as const;

/** Steps are idempotent, so a retry resumes after the last step that finished. */
export class CaptureWorkflow extends WorkflowEntrypoint<Env, CaptureParams> {
  async run(event: WorkflowEvent<CaptureParams>, step: WorkflowStep) {
    await runCapture(this.env, event.payload.buildId, step);
  }
}

type SessionIds = (string | null)[];

async function captureStorybook(env: Env, buildId: string, step: WorkflowStep, sessionIds: SessionIds) {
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
        CAPTURE_STEP_OPTIONS,
        () => captureBatch(env, buildId, { index, count }, sessionIds[index] ?? null),
      );
      sessionIds[index] = batch.sessionId;
      if (batch.remaining === 0) break;
    }
  };
  await Promise.all(Array.from({ length: count }, (_, index) => captureShard(index)));
  await step.do("close browsers", async () => {
    await closeAll(env, sessionIds);
  });
}

async function storeImages(env: Env, buildId: string, step: WorkflowStep) {
  await step.do("plan", async () => {
    const count = await planImages(env, buildId);
    await reportStarted(env, buildId);
    return count;
  });
  for (let i = 0; ; i++) {
    const remaining = await step.do(`store #${i}`, CAPTURE_STEP_OPTIONS, () =>
      storeImagesBatch(env, buildId),
    );
    if (remaining === 0) break;
  }
}

const closeAll = (env: Env, sessionIds: SessionIds) =>
  Promise.all(sessionIds.map((id) => browserDriver.closeBrowser(env, id)));

/** Read outside a step: a project's capture kind never changes, so a replay reads the same. */
async function captureKindOf(env: Env, buildId: string): Promise<CaptureKind> {
  const row = await env.DB.prepare(
    "SELECT p.capture FROM builds b JOIN projects p ON p.id = b.project_id WHERE b.id = ?",
  )
    .bind(buildId)
    .first<{ capture: CaptureKind }>();
  if (!row) throw new NonRetryableError(`Build ${buildId} not found`);
  return row.capture;
}

/** The Workflows engine hands a step's error back with its class name in front of the message. */
function reasonOf(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/^NonRetryableError: /, "");
}

export async function runCapture(env: Env, buildId: string, step: WorkflowStep): Promise<void> {
  const sessionIds: SessionIds = [];
  try {
    if ((await captureKindOf(env, buildId)) === "images") await storeImages(env, buildId, step);
    else await captureStorybook(env, buildId, step, sessionIds);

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
    const message = reasonOf(err);
    await step.do("fail", async () => {
      await closeAll(env, sessionIds);
      await failBuild(env, buildId, message);
    });
  }
}
