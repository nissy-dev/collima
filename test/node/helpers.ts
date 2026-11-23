import { getPlatformProxy, unstable_splitSqlQuery } from "wrangler";
import initSql from "../../migrations/0001_init.sql?raw";
import costSql from "../../migrations/0002_cost_controls.sql?raw";
import uploadSql from "../../migrations/0003_upload_accounting.sql?raw";
import tokensSql from "../../migrations/0004_tokens.sql?raw";
import imageCopiesSql from "../../migrations/0005_image_copies.sql?raw";
import ciProvenanceSql from "../../migrations/0006_ci_provenance.sql?raw";
import dropCiProvenanceSql from "../../migrations/0007_drop_ci_provenance.sql?raw";
import uploadKeySql from "../../migrations/0008_upload_key.sql?raw";
import type { Env } from "../../src/worker/env";
import { makeTestEnv, type TestEnv } from "../harness";

export * from "../harness";

// Node only. Worker tests use the runtime bindings from test/helpers.ts.
export async function createTestEnv(): Promise<TestEnv> {
  const proxy = await getPlatformProxy<Pick<Env, "DB" | "BUCKET">>({
    configPath: "test/node/wrangler.jsonc",
    persist: false,
  });
  for (const sql of [
    initSql,
    costSql,
    uploadSql,
    tokensSql,
    imageCopiesSql,
    ciProvenanceSql,
    dropCiProvenanceSql,
    uploadKeySql,
  ]) {
    for (const statement of unstable_splitSqlQuery(sql)) await proxy.env.DB.prepare(statement).run();
  }
  return makeTestEnv(proxy.env, { dispose: () => proxy.dispose() });
}
