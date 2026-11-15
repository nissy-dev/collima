import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const stub = (name: string) => fileURLToPath(new URL(`./test/node/stubs/${name}.ts`, import.meta.url));

export default defineConfig({
  test: {
    projects: [
      {
        // The Worker's tests run inside the Workers runtime (workerd), with the bindings of
        // wrangler.jsonc: local D1 and R2 and the real Workflows engine. Only the browser is faked.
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
        // The CLI is a Node program: it is run as a child process against the Worker, which is
        // served from Node for that purpose (see test/node/env.ts).
        resolve: {
          alias: {
            "cloudflare:workers": stub("cloudflare-workers"),
            "cloudflare:workflows": stub("cloudflare-workflows"),
            "@cloudflare/puppeteer": stub("puppeteer"),
          },
        },
        test: {
          name: "node",
          include: ["test/node/*.test.mjs", "src/**/*.test.ts"],
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
