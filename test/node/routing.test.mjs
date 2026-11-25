import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FEATURES } from "../../spec/features";

const config = readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8");
const runWorkerFirst = JSON.parse(/"run_worker_first":\s*(\[[^\]]*\])/.exec(config)?.[1] ?? "[]");

const reachesWorker = (path) =>
  runWorkerFirst.some((pattern) =>
    pattern.endsWith("/*") ? path.startsWith(pattern.slice(0, -1)) : path === pattern,
  );

describe("static assets", () => {
  it.each(FEATURES.map((feature) => [feature.route]))(
    "%s goes to the Worker, not to the single-page app",
    (route) => {
      expect(reachesWorker(route.split(" ")[1])).toBe(true);
    },
  );
});
