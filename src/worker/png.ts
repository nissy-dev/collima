export interface Rgba {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface PngHeader {
  width: number;
  height: number;
  colorType: ColorType;
}

type ColorType = 0 | 2 | 4 | 6;

const SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const CHANNELS: Record<ColorType, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };
/** Above the largest screenshot capture produces (3840 x 10000), so a bad header cannot exhaust memory. */
export const MAX_PNG_PIXELS = 3840 * 10_000;

const isColorType = (value: number | undefined): value is ColorType =>
  value === 0 || value === 2 || value === 4 || value === 6;

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const source = new Response(bytes.slice()).body;
  if (!source) throw new Error("Could not read the PNG data");
  return new Uint8Array(await new Response(source.pipeThrough(stream)).arrayBuffer());
}

function parseHeader(data: Uint8Array): PngHeader {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < 13) throw new Error("The PNG header is truncated");
  const width = view.getUint32(0);
  const height = view.getUint32(4);
  const [depth, colorType, , , interlace] = data.subarray(8, 13);
  if (depth !== 8 || !isColorType(colorType)) {
    throw new Error(`Unsupported PNG: bit depth ${depth}, color type ${colorType}`);
  }
  if (interlace !== 0) throw new Error("Interlaced PNGs are not supported");
  if (width === 0 || height === 0 || width * height > MAX_PNG_PIXELS) {
    throw new Error(`Unsupported PNG size: ${width} x ${height}`);
  }
  return { width, height, colorType };
}

function readChunks(png: Uint8Array): { header: PngHeader; compressed: Uint8Array } {
  if (png.length < SIGNATURE.length || SIGNATURE.some((byte, i) => png[i] !== byte)) {
    throw new Error("Not a PNG");
  }
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let header: PngHeader | null = null;
  const data: Uint8Array[] = [];
  for (let at = SIGNATURE.length; at + 8 <= png.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === "IEND") break;
    if (type === "IHDR") header = parseHeader(body);
    if (type === "IDAT") data.push(body);
    at += 12 + length;
  }
  if (!header) throw new Error("The PNG has no header");
  return { header, compressed: concat(data) };
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

const PREDICTORS: ((a: number, b: number, c: number) => number)[] = [
  () => 0,
  (a) => a,
  (_a, b) => b,
  (a, b) => (a + b) >> 1,
  paeth,
];

type Predictor = (typeof PREDICTORS)[number];

function unfilterRow(
  filtered: Uint8Array,
  above: Uint8Array,
  out: Uint8Array,
  channels: number,
  predict: Predictor,
) {
  for (let x = 0; x < out.length; x++) {
    const left = x >= channels ? (out[x - channels] ?? 0) : 0;
    const corner = x >= channels ? (above[x - channels] ?? 0) : 0;
    out[x] = ((filtered[x] ?? 0) + predict(left, above[x] ?? 0, corner)) & 0xff;
  }
}

function unfilter(raw: Uint8Array, { width, height, colorType }: PngHeader): Uint8Array {
  const channels = CHANNELS[colorType];
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) throw new Error("The PNG data is truncated");
  const out = new Uint8Array(stride * height);
  let above = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    const predict = PREDICTORS[raw[start] ?? -1];
    if (!predict) throw new Error(`Unknown PNG filter on row ${y}`);
    const row = out.subarray(y * stride, (y + 1) * stride);
    unfilterRow(raw.subarray(start + 1, start + 1 + stride), above, row, channels, predict);
    above = row;
  }
  return out;
}

function toRgba(pixels: Uint8Array, { width, height, colorType }: PngHeader): Uint8Array {
  if (colorType === 6) return pixels;
  const channels = CHANNELS[colorType];
  const grey = colorType === 0 || colorType === 4;
  const out = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; j < out.length; i += channels, j += 4) {
    out[j] = pixels[i] ?? 0;
    out[j + 1] = pixels[grey ? i : i + 1] ?? 0;
    out[j + 2] = pixels[grey ? i : i + 2] ?? 0;
    out[j + 3] = colorType === 4 ? (pixels[i + 1] ?? 0) : 255;
  }
  return out;
}

/** The header of a PNG that `decodePng` can read; throws with the reason when it cannot. */
export function inspectPng(png: Uint8Array): PngHeader {
  return readChunks(png).header;
}

const scanlineBytes = ({ width, height, colorType }: PngHeader) => (width * CHANNELS[colorType] + 1) * height;

/**
 * Calls `use` with each piece of the inflated data and the offset it starts at. PNG data comes from CI,
 * so a small file could otherwise inflate to more memory than a Worker has.
 */
async function inflateAtMost(
  compressed: Uint8Array,
  maxBytes: number,
  use: (piece: Uint8Array, offset: number) => void,
): Promise<number> {
  const source = new Response(compressed.slice()).body;
  if (!source) throw new Error("Could not read the PNG data");
  const reader = source.pipeThrough(new DecompressionStream("deflate")).getReader();
  // The stream rejects with the runtime's own words when the data ends early or is not deflate.
  const next = () =>
    reader.read().catch(() => {
      throw new Error("The PNG data is truncated");
    });
  let total = 0;
  for (let read = await next(); !read.done; read = await next()) {
    if (total + read.value.byteLength > maxBytes) {
      await reader.cancel();
      throw new Error("The PNG holds more data than its header allows");
    }
    use(read.value, total);
    total += read.value.byteLength;
  }
  return total;
}

/**
 * Refuses what `decodePng` refuses, without holding the pixels: an upload is checked while it is
 * answered, where decoding a tall image would use more memory than a Worker has.
 */
export async function checkPng(png: Uint8Array): Promise<PngHeader> {
  const { header, compressed } = readChunks(png);
  const rowBytes = header.width * CHANNELS[header.colorType] + 1;
  const total = await inflateAtMost(compressed, scanlineBytes(header), (piece, offset) => {
    const firstRowStart = (rowBytes - (offset % rowBytes)) % rowBytes;
    for (let at = firstRowStart; at < piece.length; at += rowBytes) {
      if (!PREDICTORS[piece[at] ?? -1]) {
        throw new Error(`Unknown PNG filter on row ${(offset + at) / rowBytes}`);
      }
    }
  });
  if (total < scanlineBytes(header)) throw new Error("The PNG data is truncated");
  return header;
}

/** Reads the 8-bit, non-interlaced PNGs a browser writes, as RGBA. */
export async function decodePng(png: Uint8Array): Promise<Rgba> {
  const { header, compressed } = readChunks(png);
  const parts: Uint8Array[] = [];
  await inflateAtMost(compressed, scanlineBytes(header), (piece) => parts.push(piece));
  const raw = concat(parts);
  return { width: header.width, height: header.height, data: toRgba(unfilter(raw, header), header) };
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(
    Uint8Array.from(type, (ch) => ch.charCodeAt(0)),
    4,
  );
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** `scanlines` holds each row prefixed by its filter byte, as stored in IDAT. */
export async function writePng(
  { width, height, colorType }: PngHeader,
  scanlines: Uint8Array,
): Promise<Uint8Array> {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, colorType, 0, 0, 0], 8);
  return concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", await pipe(scanlines, new CompressionStream("deflate"))),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

export async function encodePng({ width, height, data }: Rgba): Promise<Uint8Array> {
  const stride = width * 4;
  const scanlines = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    scanlines.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return writePng({ width, height, colorType: 6 }, scanlines);
}
