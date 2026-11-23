import type { ImageKind, Snapshot } from "../api";

/** The public demo and the README video upload a second Storybook built with this, as a pull request with visual changes. */
export const DEMO_DIFF = import.meta.env.VITE_DEMO_DIFF === "true";

const svg = (body: string, width = 640, height = 120) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`,
  )}`;

const button = (fill: string, width: number) =>
  `<rect width="100%" height="100%" fill="#fff"/>` +
  `<rect x="24" y="24" width="${width}" height="44" rx="6" fill="${fill}"/>` +
  `<text x="${24 + width / 2}" y="52" fill="#fff" font-family="Helvetica, Arial" font-size="16" text-anchor="middle">Save changes</text>`;

export const SAMPLE_IMAGES: Record<string, string> = {
  baseline: svg(button("#1f5fd1", 140)),
  current: svg(button("#0b8a4a", 156)),
  diff: svg(`<rect x="24" y="24" width="156" height="44" rx="6" fill="#e01aa8"/>`),
  badge: svg(
    `<rect width="100%" height="100%" fill="#fff"/><rect x="24" y="24" width="56" height="26" rx="13" fill="#eee"/>` +
      `<text x="52" y="42" font-family="Helvetica, Arial" font-size="13" text-anchor="middle">Beta</text>`,
    640,
    74,
  ),
};

export const sampleImageUrl = (_snapshotId: number, kind: ImageKind) => SAMPLE_IMAGES[kind] ?? "";

const base: Snapshot = {
  id: 1,
  storyId: "button--primary",
  title: "Button",
  name: "Primary",
  viewport: 1280,
  status: "changed",
  image: "current",
  baseline: "baseline",
  diff: "diff",
  diffPixels: 6331,
  width: 640,
  height: 120,
  review: null,
  reviewedBy: null,
  error: null,
};

export const SAMPLE_SNAPSHOTS = {
  changed: base,
  accepted: { ...base, review: "accepted", reviewedBy: "octocat" },
  new: {
    ...base,
    id: 2,
    storyId: "badge--default",
    title: "Badge",
    name: "Default",
    status: "new",
    image: "badge",
    baseline: null,
    diff: null,
    diffPixels: null,
    height: 74,
  },
  removed: {
    ...base,
    id: 3,
    storyId: "card--default",
    title: "Card",
    name: "Default",
    status: "removed",
    image: null,
    diff: null,
    diffPixels: null,
  },
  error: {
    ...base,
    id: 4,
    storyId: "chart--loading",
    title: "Chart",
    name: "Loading",
    status: "error",
    image: null,
    baseline: null,
    diff: null,
    diffPixels: null,
    error: "Story threw: Cannot read properties of undefined (reading 'map')",
  },
} satisfies Record<string, Snapshot>;
