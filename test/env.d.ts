import type { D1Migration } from "cloudflare:test";

declare global {
  namespace Cloudflare {
    interface Env {
      /** Provided by vitest.config.ts. */
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
