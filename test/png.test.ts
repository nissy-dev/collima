import { describe, expect, it } from "vitest";
import { decodePng, encodePng, inspectPng, MAX_PNG_PIXELS, writePng } from "../src/worker/png";
import { sha256Hex } from "../src/worker/util";
import screenshotUrl from "./fixtures/chrome-screenshot.png?inline";

const fromDataUrl = (url: string) => Uint8Array.from(atob(url.split(",")[1] ?? ""), (ch) => ch.charCodeAt(0));

/** Offsets of IHDR fields in a PNG file: signature (8), length (4), type (4). */
const BIT_DEPTH_AT = 24;
const INTERLACE_AT = 28;

function patched(png: Uint8Array, at: number, value: number): Uint8Array {
  const copy = png.slice();
  copy[at] = value;
  return copy;
}

describe("PNG", () => {
  it("reads a screenshot written by Chrome, which uses the None, Sub, Up and Paeth filters", async () => {
    const image = await decodePng(fromDataUrl(screenshotUrl));
    expect({ width: image.width, height: image.height }).toEqual({ width: 375, height: 277 });
    expect(await sha256Hex(image.data), "the RGBA pixels fast-png 8.0.0 decoded from this file").toBe(
      "8f2f22fb35f9e709321d0f0e4b2ab7433c099caa7f38b58fa0801c8ec60fb613",
    );
  });

  it("reads back the RGBA pixels it wrote", async () => {
    const width = 7;
    const height = 5;
    const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => (i * 37) % 256);
    expect(await decodePng(await encodePng({ width, height, data }))).toEqual({ width, height, data });
  });

  it("undoes the Average filter", async () => {
    const scanlines = Uint8Array.of(3, 10, 15, 20, 3, 35, 20, 20);
    const image = await decodePng(await writePng({ width: 3, height: 2, colorType: 0 }, scanlines));
    const grey = [10, 20, 30, 40, 50, 60];
    expect([...image.data]).toEqual(grey.flatMap((v) => [v, v, v, 255]));
  });

  it.each([
    ["greyscale with alpha", 4, [0, 90, 128], [90, 90, 90, 128]],
    ["RGB", 2, [0, 1, 2, 3], [1, 2, 3, 255]],
  ] as const)("expands %s to RGBA", async (_name, colorType, scanlines, rgba) => {
    const image = await decodePng(
      await writePng({ width: 1, height: 1, colorType }, Uint8Array.from(scanlines)),
    );
    expect([...image.data]).toEqual(rgba);
  });

  it("refuses what a browser does not write, before allocating memory for it", async () => {
    const png = await encodePng({ width: 1, height: 1, data: Uint8Array.of(0, 0, 0, 255) });
    await expect(decodePng(Uint8Array.of(1, 2, 3))).rejects.toThrow("Not a PNG");
    await expect(decodePng(patched(png, BIT_DEPTH_AT, 16))).rejects.toThrow("bit depth 16");
    await expect(decodePng(patched(png, INTERLACE_AT, 1))).rejects.toThrow("Interlaced");
    const huge = await writePng(
      { width: 3841, height: MAX_PNG_PIXELS / 3840, colorType: 6 },
      new Uint8Array(0),
    );
    await expect(decodePng(huge)).rejects.toThrow("Unsupported PNG size");
  });

  it("stops inflating at the size the header allows, so a deflate bomb cannot exhaust memory", async () => {
    const bomb = await writePng({ width: 1, height: 1, colorType: 0 }, new Uint8Array(64 * 1024 * 1024));
    expect(bomb.byteLength).toBeLessThan(1024 * 1024);
    await expect(decodePng(bomb)).rejects.toThrow("more data than its header allows");
  });

  it("inspects the header of a PNG it can read, and says why it cannot read another", async () => {
    const png = await encodePng({ width: 3, height: 2, data: new Uint8Array(3 * 2 * 4) });
    expect(inspectPng(png)).toEqual({ width: 3, height: 2, colorType: 6 });
    expect(() => inspectPng(Uint8Array.of(1, 2, 3))).toThrow("Not a PNG");
    expect(() => inspectPng(patched(png, BIT_DEPTH_AT, 16))).toThrow("bit depth 16");
    expect(() => inspectPng(patched(png, INTERLACE_AT, 1))).toThrow("Interlaced");
  });

  it("refuses an unknown filter and truncated data", async () => {
    const unknownFilter = await writePng({ width: 1, height: 1, colorType: 0 }, Uint8Array.of(5, 0));
    await expect(decodePng(unknownFilter)).rejects.toThrow("Unknown PNG filter");
    const truncated = await writePng({ width: 2, height: 2, colorType: 0 }, Uint8Array.of(0, 1, 2));
    await expect(decodePng(truncated)).rejects.toThrow("truncated");
  });
});
