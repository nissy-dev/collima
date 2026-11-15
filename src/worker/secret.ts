import type { Env } from "./env";
import { randomHex } from "./util";

let cached: { db: D1Database; key: string } | undefined;

/** Cached per isolate; deleting the row applies only after Workers are replaced. */
export async function signingKey(env: Env): Promise<string> {
  if (cached?.db === env.DB) return cached.key;
  const select = env.DB.prepare("SELECT value FROM settings WHERE key = 'signing_key'");
  let row = await select.first<{ value: string }>();
  if (!row) {
    // Concurrent inserts: the first one wins, then both read that row.
    await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('signing_key', ?)")
      .bind(randomHex(32))
      .run();
    row = await select.first<{ value: string }>();
  }
  if (!row) throw new Error("Could not create the signing key");
  cached = { db: env.DB, key: row.value };
  return row.value;
}

export function forgetSigningKey(): void {
  cached = undefined;
}
