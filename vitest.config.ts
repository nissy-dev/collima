import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const stub = (name: string) => fileURLToPath(new URL(`./test/node/stubs/${name}.ts`, import.meta.url));

export default defineConfig({
  test: {
    projects: [
      {
        // workerd, with the wrangler.jsonc bindings and the real Workflows engine.
        plugins: [
          cloudflareTest(async () => ({
            wrangler: { configPath: "./wrangler.jsonc" },
            miniflare: {
              bindings: { TEST_MIGRATIONS: await readD1Migrations("migrations") },
            },
          })),
        ],
        test: {
          name: "workers",
          include: ["test/*.test.ts"],
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
      {
        // Node cannot load cloudflare: modules or puppeteer, so they are stubbed.
        resolve: {
          alias: {
            "cloudflare:workers": stub("cloudflare-workers"),
            "cloudflare:workflows": stub("cloudflare-workflows"),
            "@cloudflare/puppeteer": stub("puppeteer"),
          },
        },
        test: {
          name: "node",
          include: ["test/node/*.test.mjs", "src/**/*.test.ts", "spec/**/*.test.ts"],
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
