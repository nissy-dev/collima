import { encode } from "fast-png";
import { describe, expect, it } from "vitest";
import { decodePng, diffPng } from "../src/worker/diff";

function solid(width: number, height: number, rgb: [number, number, number], channels: 3 | 4 = 4) {
  const data = new Uint8Array(width * height * channels);
  for (let i = 0; i < width * height; i++) {
    data.set(channels === 4 ? [...rgb, 255] : rgb, i * channels);
  }
  return { png: encode({ width, height, data, channels, depth: 8 }), data };
}

describe("diffPng", () => {
  it("reports no difference for identical pixels, even when the PNG encodings differ", () => {
    const rgba = solid(20, 10, [255, 255, 255], 4).png;
    const rgb = solid(20, 10, [255, 255, 255], 3).png;
    expect(diffPng(rgba, rgb)).toMatchObject({ diffPixels: 0, diffPng: null });
  });

  it("counts changed pixels and paints them on a transparent mask", () => {
    const before = solid(20, 10, [255, 255, 255]);
    const after = solid(20, 10, [255, 255, 255]);
    const blockWidth = 4;
    const blockHeight = 2;
    for (let y = 0; y < blockHeight; y++) {
      for (let x = 0; x < blockWidth; x++) after.data.set([0, 0, 0, 255], (y * 20 + x) * 4);
    }
    const afterPng = encode({ width: 20, height: 10, data: after.data, channels: 4, depth: 8 });

    const result = diffPng(before.png, afterPng);
    expect(result.diffPixels).toBe(8);
    const mask = decodePng(result.diffPng!);
    expect([...mask.data.subarray(0, 4)]).toEqual([224, 26, 168, 255]);
    expect(mask.data[(9 * 20 + 19) * 4 + 3]).toBe(0);
  });

  it("treats a size change as a difference and sizes the mask to cover both images", () => {
    const result = diffPng(solid(20, 10, [255, 255, 255]).png, solid(20, 14, [255, 255, 255]).png);
    expect(result).toMatchObject({ width: 20, height: 14 });
    expect(result.diffPixels).toBe(20 * 4);
  });
});
