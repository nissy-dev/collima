import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const stub = (name: string) => fileURLToPath(new URL(`./test/node/stubs/${name}.ts`, import.meta.url));

const REPLAYS = ["test/state-map*.test.ts", "test/baselines-replay.test.ts"];
const TIMEOUTS = { testTimeout: 30_000, hookTimeout: 60_000 };

/** workerd, with the wrangler.jsonc bindings and the real Workflows engine. */
const inWorkerd = () =>
  cloudflareTest(async () => ({
    wrangler: { configPath: "./wrangler.jsonc" },
    miniflare: {
      bindings: { TEST_MIGRATIONS: await readD1Migrations("migrations") },
    },
  }));

/** Node cannot load cloudflare: modules or puppeteer, so they are stubbed. */
const NODE_STUBS = {
  alias: {
    "cloudflare:workers": stub("cloudflare-workers"),
    "cloudflare:workflows": stub("cloudflare-workflows"),
    "@cloudflare/puppeteer": stub("puppeteer"),
  },
};

/** Each project is one kind of test, with its own script (`pnpm test:<name>`) and CI job. */
export default defineConfig({
  test: {
    projects: [
      {
        // The models in spec/ and their checker: the design, without the Worker.
        resolve: NODE_STUBS,
        test: { name: "model", include: ["spec/**/*.test.ts"], ...TIMEOUTS },
      },
      {
        // Every transition of a model replayed against the Worker.
        plugins: [inWorkerd()],
        test: { name: "replay", include: REPLAYS, ...TIMEOUTS },
      },
      {
        // The Worker's routes, pipeline and modules.
        plugins: [inWorkerd()],
        test: { name: "worker", include: ["test/*.test.ts"], exclude: REPLAYS, ...TIMEOUTS },
      },
      {
        // The web UI's logic, the CLI, the scripts and the repository's files.
        resolve: NODE_STUBS,
        test: { name: "node", include: ["test/node/*.test.mjs", "src/**/*.test.ts"], ...TIMEOUTS },
      },
    ],
  },
});
