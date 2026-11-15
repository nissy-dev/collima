import { decode, encode } from "fast-png";
import pixelmatch from "pixelmatch";

/** Chromatic's default diffThreshold. */
export const DIFF_THRESHOLD = 0.063;
// Rare in UI screenshots, so the overlay stays readable.
const DIFF_MAGENTA: [number, number, number] = [224, 26, 168];

export interface Rgba {
  width: number;
  height: number;
  data: Uint8Array;
}

export function decodePng(bytes: Uint8Array): Rgba {
  const png = decode(bytes);
  const { width, height, channels } = png;
  if (png.depth !== 8) throw new Error(`Unsupported PNG bit depth: ${png.depth}`);
  const src = png.data as Uint8Array;
  if (channels === 4) return { width, height, data: src };
  const data = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; j < data.length; j += 4) {
    if (channels === 3) {
      data[j] = src[i++] ?? 0;
      data[j + 1] = src[i++] ?? 0;
      data[j + 2] = src[i++] ?? 0;
      data[j + 3] = 255;
    } else {
      // PNG: 1 greyscale channel, or 2 with alpha.
      const v = src[i++] ?? 0;
      data[j] = data[j + 1] = data[j + 2] = v;
      data[j + 3] = channels === 2 ? (src[i++] ?? 0) : 255;
    }
  }
  return { width, height, data };
}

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

export function diffPng(baselineBytes: Uint8Array, currentBytes: Uint8Array): DiffResult {
  const a = decodePng(baselineBytes);
  const b = decodePng(currentBytes);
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
  return { diffPixels, diffPng: encode({ width, height, data: out, channels: 4, depth: 8 }), width, height };
}
