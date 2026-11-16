import { describe, expect, it } from "vitest";
import { stateMapDocument, statusTransitions } from "./diagram";

describe("state map document", () => {
  it("shows a replaced build failing and nothing leading out of failed", () => {
    const transitions = statusTransitions();
    expect(transitions).toContainEqual({
      from: "capturing",
      to: "failed",
      by: "CI: finalize a newer build",
    });
    expect(transitions.filter((x) => x.from === "failed")).toEqual([]);
  });

  it("is up to date in docs/state-map.md", async () => {
    await expect(stateMapDocument()).toMatchFileSnapshot("../docs/state-map.md");
  });
});
