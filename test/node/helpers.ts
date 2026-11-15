import { getPlatformProxy, unstable_splitSqlQuery } from "wrangler";
import initSql from "../../migrations/0001_init.sql?raw";
import costSql from "../../migrations/0002_cost_controls.sql?raw";
import uploadSql from "../../migrations/0003_upload_accounting.sql?raw";
import tokensSql from "../../migrations/0004_tokens.sql?raw";
import type { Env } from "../../src/worker/env";
import { makeTestEnv, type TestEnv } from "../harness";

export * from "../harness";

/**
 * The Worker served from Node, on local D1 and R2. Only for tests that have to run in Node;
 * everything else runs inside the Workers runtime (see ../helpers.ts).
 */
export async function createTestEnv(): Promise<TestEnv> {
  const proxy = await getPlatformProxy<Pick<Env, "DB" | "BUCKET">>({
    configPath: "test/node/wrangler.jsonc",
    persist: false,
  });
  for (const sql of [initSql, costSql, uploadSql, tokensSql]) {
    for (const statement of unstable_splitSqlQuery(sql)) await proxy.env.DB.prepare(statement).run();
  }
  return makeTestEnv(proxy.env, { dispose: () => proxy.dispose() });
}
