import { decode, encode } from "fast-png";
import pixelmatch from "pixelmatch";

/** Same default sensitivity as Chromatic's `diffThreshold`. */
export const DIFF_THRESHOLD = 0.063;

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
      // greyscale (1) or greyscale + alpha (2)
      const v = src[i++] ?? 0;
      data[j] = data[j + 1] = data[j + 2] = v;
      data[j + 3] = channels === 2 ? (src[i++] ?? 0) : 255;
    }
  }
  return { width, height, data };
}

/** Copy an image onto a transparent canvas of the given size (top-left aligned). */
function pad(img: Rgba, width: number, height: number): Uint8Array {
  if (img.width === width && img.height === height) return img.data;
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < img.height; y++) {
    const row = img.data.subarray(y * img.width * 4, (y + 1) * img.width * 4);
    out.set(row, y * width * 4);
  }
  return out;
}

export interface DiffResult {
  /** Number of pixels that differ. 0 means visually identical. */
  diffPixels: number;
  /** Transparent PNG with differing pixels painted, sized to cover both images. Null when identical. */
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
  const diffPixels = pixelmatch(pad(a, width, height), pad(b, width, height), out, width, height, {
    threshold: DIFF_THRESHOLD,
    diffMask: true,
    // Magenta rarely occurs in real UIs, so the overlay stays readable on any screenshot.
    diffColor: [224, 26, 168],
    aaColor: [224, 26, 168],
  });
  if (diffPixels === 0) return { diffPixels, diffPng: null, width, height };
  return { diffPixels, diffPng: encode({ width, height, data: out, channels: 4, depth: 8 }), width, height };
}
