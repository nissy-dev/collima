import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const rules = readFileSync(new URL("../../public/_headers", import.meta.url), "utf8");

function headersFor(pattern) {
  const lines = rules.split("\n");
  const start = lines.indexOf(pattern);
  if (start === -1) return {};
  const block = [];
  for (const line of lines.slice(start + 1)) {
    if (!/^\s+\S/.test(line)) break;
    block.push(line.trim());
  }
  return Object.fromEntries(
    block.map((line) => line.split(/:\s*/, 2).map((part, i) => (i ? part : part.toLowerCase()))),
  );
}

describe("static asset headers", () => {
  it("forbids other sites from framing the review UI", () => {
    expect(headersFor("/*")).toEqual({
      "x-frame-options": "DENY",
      "content-security-policy": "frame-ancestors 'none'",
    });
  });
});
