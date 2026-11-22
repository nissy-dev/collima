import { describe, expect, it } from "vitest";
import { diffPng } from "../src/worker/diff";
import { decodePng, encodePng, writePng } from "../src/worker/png";
import { solid } from "./harness";

function rgbPng(width: number, height: number, rgb: [number, number, number]): Promise<Uint8Array> {
  const stride = width * 3 + 1;
  const scanlines = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) scanlines.set(rgb, y * stride + 1 + x * 3);
  }
  return writePng({ width, height, colorType: 2 }, scanlines);
}

describe("diffPng", () => {
  it("reports no difference for identical pixels, even when the PNG encodings differ", async () => {
    const rgba = await solid(20, 10, [255, 255, 255]);
    const rgb = await rgbPng(20, 10, [255, 255, 255]);
    expect(await diffPng(rgba, rgb)).toMatchObject({ diffPixels: 0, diffPng: null });
  });

  it("counts changed pixels and paints them on a transparent mask", async () => {
    const after = (await decodePng(await solid(20, 10, [255, 255, 255]))).data;
    for (let y = 0; y < 2; y++) {
      for (let x = 0; x < 4; x++) after.set([0, 0, 0, 255], (y * 20 + x) * 4);
    }
    const result = await diffPng(
      await solid(20, 10, [255, 255, 255]),
      await encodePng({ width: 20, height: 10, data: after }),
    );
    expect(result.diffPixels).toBe(8);
    const mask = await decodePng(result.diffPng!);
    expect([...mask.data.subarray(0, 4)]).toEqual([224, 26, 168, 255]);
    expect(mask.data[(9 * 20 + 19) * 4 + 3]).toBe(0);
  });

  it("treats a size change as a difference and sizes the mask to cover both images", async () => {
    const result = await diffPng(await solid(20, 10, [255, 255, 255]), await solid(20, 14, [255, 255, 255]));
    expect(result).toMatchObject({ width: 20, height: 14 });
    expect(result.diffPixels).toBe(20 * 4);
  });
});
