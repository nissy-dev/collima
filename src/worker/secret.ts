import type { Env } from "./env";
import { randomHex } from "./util";

let cached: { db: D1Database; key: string } | undefined;

/**
 * The key that signs sessions and the links to hosted Storybooks. The deployment generates it on
 * first use and keeps it in D1, so there is no secret to configure. Deleting the row signs
 * everyone out and invalidates every Storybook link once the running Workers have been replaced.
 */
export async function signingKey(env: Env): Promise<string> {
  if (cached?.db === env.DB) return cached.key;
  const select = env.DB.prepare("SELECT value FROM settings WHERE key = 'signing_key'");
  let row = await select.first<{ value: string }>();
  if (!row) {
    // Two requests may get here at once: whichever insert lands first wins, and both read it back.
    await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('signing_key', ?)")
      .bind(randomHex(32))
      .run();
    row = await select.first<{ value: string }>();
  }
  if (!row) throw new Error("Could not create the signing key");
  cached = { db: env.DB, key: row.value };
  return row.value;
}

/** Drop the copy kept in memory, so that the next call reads the database again. */
export function forgetSigningKey(): void {
  cached = undefined;
}
