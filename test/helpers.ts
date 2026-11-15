import { applyD1Migrations, createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Env } from "../src/worker/env";
import { makeTestEnv, type TestEnv, type TestEnvOptions } from "./harness";

export * from "./harness";

/** The bindings of wrangler.jsonc inside the Workers runtime, with the D1 migrations applied. */
export async function createTestEnv(options: TestEnvOptions = {}): Promise<TestEnv> {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  return makeTestEnv(env as unknown as Pick<Env, "DB" | "BUCKET"> & Record<string, unknown>, {
    createContext: createExecutionContext,
    ...options,
  });
}
