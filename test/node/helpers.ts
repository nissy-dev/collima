import { getPlatformProxy, unstable_splitSqlQuery } from "wrangler";
import type { Env } from "../../src/worker/env";
import { makeTestEnv, type TestEnv } from "../harness";

// In file name order, the order wrangler applies them in.
const MIGRATIONS = Object.entries(
  import.meta.glob<string>("../../migrations/*.sql", { query: "?raw", import: "default", eager: true }),
)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([, sql]) => sql);

export * from "../harness";

// Node only. Worker tests use the runtime bindings from test/helpers.ts.
export async function createTestEnv(): Promise<TestEnv> {
  const proxy = await getPlatformProxy<Pick<Env, "DB" | "BUCKET">>({
    configPath: "test/node/wrangler.jsonc",
    persist: false,
  });
  for (const sql of MIGRATIONS) {
    for (const statement of unstable_splitSqlQuery(sql)) await proxy.env.DB.prepare(statement).run();
  }
  return makeTestEnv(proxy.env, { dispose: () => proxy.dispose() });
}
