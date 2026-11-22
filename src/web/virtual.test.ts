import { describe, expect, it } from "vitest";
import { itemOffsets, visibleRange } from "./virtual";

describe("itemOffsets", () => {
  it("starts each item where the previous one ends", () => {
    expect(itemOffsets([40, 80, 80])).toEqual([0, 40, 120, 200]);
    expect(itemOffsets([])).toEqual([0]);
  });
});

describe("visibleRange", () => {
  const offsets = itemOffsets(Array(100).fill(10));

  it("covers the viewport and the overscan on both sides", () => {
    expect(visibleRange(offsets, 205, 50, 2)).toEqual({ start: 18, end: 28 });
  });

  it("clamps to the list when the list is above or below the viewport", () => {
    expect(visibleRange(offsets, -500, 300, 2)).toEqual({ start: 0, end: 0 });
    expect(visibleRange(offsets, -100, 300, 2)).toEqual({ start: 0, end: 22 });
    expect(visibleRange(offsets, 990, 300, 2)).toEqual({ start: 97, end: 100 });
    expect(visibleRange(offsets, 5000, 300, 2)).toEqual({ start: 100, end: 100 });
  });

  it("renders every item that touches the viewport whatever the item heights", () => {
    const mixed = itemOffsets([40, 81, 81, 40, 81]);
    for (let top = -50; top < 400; top += 7) {
      const { start, end } = visibleRange(mixed, top, 100, 0);
      for (let i = 0; i < 5; i++) {
        const [itemTop = 0, itemBottom = 0] = mixed.slice(i, i + 2);
        const touches = itemBottom > top && itemTop < top + 100;
        if (touches) expect(i >= start && i < end, `item ${i} at ${top}`).toBe(true);
      }
    }
  });
});
