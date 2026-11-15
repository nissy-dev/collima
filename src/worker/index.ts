import { app } from "./app";
import type { Env } from "./env";
import { cleanup } from "./retention";

export { CaptureWorkflow } from "./workflow";

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(cleanup(env).then((result) => console.log("retention", JSON.stringify(result))));
  },
} satisfies ExportedHandler<Env>;
