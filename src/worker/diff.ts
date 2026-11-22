import pixelmatch from "pixelmatch";
import { decodePng, encodePng, type Rgba } from "./png";

/** Chromatic's default diffThreshold. */
export const DIFF_THRESHOLD = 0.063;
// Rare in UI screenshots, so the overlay stays readable.
const DIFF_MAGENTA: [number, number, number] = [224, 26, 168];

function padTopLeft(img: Rgba, width: number, height: number): Uint8Array {
  if (img.width === width && img.height === height) return img.data;
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < img.height; y++) {
    const row = img.data.subarray(y * img.width * 4, (y + 1) * img.width * 4);
    out.set(row, y * width * 4);
  }
  return out;
}

export interface DiffResult {
  diffPixels: number;
  diffPng: Uint8Array | null;
  width: number;
  height: number;
}

export async function diffPng(baselineBytes: Uint8Array, currentBytes: Uint8Array): Promise<DiffResult> {
  // One at a time: a tall screenshot's decode buffers are a large share of the Worker's 128 MB.
  const a = await decodePng(baselineBytes);
  const b = await decodePng(currentBytes);
  const width = Math.max(a.width, b.width);
  const height = Math.max(a.height, b.height);
  const out = new Uint8Array(width * height * 4);
  const diffPixels = pixelmatch(
    padTopLeft(a, width, height),
    padTopLeft(b, width, height),
    out,
    width,
    height,
    {
      threshold: DIFF_THRESHOLD,
      diffMask: true,
      diffColor: DIFF_MAGENTA,
      aaColor: DIFF_MAGENTA,
    },
  );
  if (diffPixels === 0) return { diffPixels, diffPng: null, width, height };
  return { diffPixels, diffPng: await encodePng({ width, height, data: out }), width, height };
}
