import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("retention schedule", () => {
  it("runs every hour, so a busy project's expired builds do not pile up 25 a day at most", async () => {
    const config = await readFile("wrangler.jsonc", "utf8");
    const crons = JSON.parse(config.match(/"crons":\s*(\[[^\]]*\])/)[1]);
    expect(crons).toHaveLength(1);
    const [minute, hour] = crons[0].split(" ");
    expect(minute).toMatch(/^\d+$/);
    expect(hour).toBe("*");
  });
});
