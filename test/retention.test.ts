import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cleanup } from "../src/worker/retention";
import { keys } from "../src/worker/storage";
import { createTestEnv, type TestEnv } from "./helpers";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 5, 1, 3);
const OLD = NOW - 40 * DAY;
const RECENT = NOW - 5 * DAY;

let t: TestEnv;

beforeAll(async () => {
  t = await createTestEnv();
});
afterAll(() => t.dispose());

interface BuildSeed {
  id: string;
  number: number;
  branch: string;
  status: string;
  createdAt: number;
  /** [image, baseline, diff] hashes of one snapshot each. */
  snapshots?: [string | null, string | null, string | null][];
}

async function seed(builds: BuildSeed[]) {
  await t.env.DB.prepare(
    "INSERT INTO projects (id, name, default_branch, token_hash, created_at) VALUES ('demo', 'demo', 'main', 'h', 0)",
  ).run();
  for (const b of builds) {
    await t.env.DB.prepare(
      `INSERT INTO builds (id, project_id, number, branch, commit_sha, base_branch, status, viewports, created_at)
       VALUES (?, 'demo', ?, ?, 'abc', 'main', ?, '[1280]', ?)`,
    )
      .bind(b.id, b.number, b.branch, b.status, b.createdAt)
      .run();
    await t.env.BUCKET.put(keys.manifest(b.id), "{}");
    for (const [i, [image, baseline, diff]] of (b.snapshots ?? []).entries()) {
      await t.env.DB.prepare(
        `INSERT INTO snapshots (build_id, story_id, title, name, viewport, status, image_hash, baseline_hash, diff_hash)
         VALUES (?, ?, 't', 'n', 1280, 'unchanged', ?, ?, ?)`,
      )
        .bind(b.id, `story-${i}`, image, baseline, diff)
        .run();
      for (const hash of [image, baseline, diff]) {
        if (hash) await t.env.BUCKET.put(keys.image("demo", hash), "png");
      }
    }
  }
}

const buildIds = async () =>
  (await t.env.DB.prepare("SELECT id FROM builds ORDER BY number").all<{ id: string }>()).results.map(
    (r) => r.id,
  );
const hasImage = async (hash: string) => (await t.env.BUCKET.head(keys.image("demo", hash))) !== null;
const hasManifest = async (id: string) => (await t.env.BUCKET.head(keys.manifest(id))) !== null;

describe("cleanup", () => {
  beforeEach(async () => {
    await t.reset();
    await seed([
      {
        id: "old-main",
        number: 1,
        branch: "main",
        status: "passed",
        createdAt: OLD,
        snapshots: [
          ["only-old-main", null, null],
          ["shared", null, null],
        ],
      },
      {
        id: "baseline",
        number: 2,
        branch: "main",
        status: "accepted",
        createdAt: OLD,
        snapshots: [["shared", null, null]],
      },
      {
        id: "old-feature",
        number: 3,
        branch: "feature",
        status: "pending",
        createdAt: OLD,
        snapshots: [["only-old-feature", "shared", "only-old-diff"]],
      },
      {
        id: "recent",
        number: 4,
        branch: "feature",
        status: "passed",
        createdAt: RECENT,
        snapshots: [["recent-image", "shared", null]],
      },
      { id: "abandoned", number: 5, branch: "feature", status: "uploading", createdAt: NOW - 2 * DAY },
      { id: "uploading", number: 6, branch: "feature", status: "uploading", createdAt: NOW - 60 * 60 * 1000 },
      { id: "old-failed-main", number: 7, branch: "main", status: "failed", createdAt: OLD },
    ]);
  });

  it("deletes expired builds and abandoned uploads, but keeps each project's baseline", async () => {
    const result = await cleanup(t.env, NOW);
    expect(result).toMatchObject({ builds: 4, images: 3 });
    // "baseline" is as old as the others, yet it is what the next build is compared with.
    expect(await buildIds()).toEqual(["baseline", "recent", "uploading"]);

    const left = await t.env.DB.prepare("SELECT DISTINCT build_id FROM snapshots ORDER BY build_id").all();
    expect(left.results.map((r) => r.build_id)).toEqual(["baseline", "recent"]);
  });

  it("deletes only the images that no remaining build refers to", async () => {
    await cleanup(t.env, NOW);
    expect(await hasImage("only-old-main")).toBe(false);
    expect(await hasImage("only-old-feature")).toBe(false);
    expect(await hasImage("only-old-diff")).toBe(false);
    expect(await hasImage("shared")).toBe(true);
    expect(await hasImage("recent-image")).toBe(true);

    expect(await hasManifest("old-main")).toBe(false);
    expect(await hasManifest("abandoned")).toBe(false);
    expect(await hasManifest("baseline")).toBe(true);
    expect(await hasManifest("recent")).toBe(true);
  });

  it("keeps an image that survives only as another build's baseline or diff", async () => {
    await t.env.DB.prepare(
      `INSERT INTO snapshots (build_id, story_id, title, name, viewport, status, baseline_hash, diff_hash)
       VALUES ('recent', 'extra', 't', 'n', 1280, 'changed', 'only-old-main', 'only-old-diff')`,
    ).run();
    await cleanup(t.env, NOW);
    expect(await hasImage("only-old-main")).toBe(true);
    expect(await hasImage("only-old-diff")).toBe(true);
    expect(await hasImage("only-old-feature")).toBe(false);
  });

  it("follows RETENTION_DAYS", async () => {
    t.env.RETENTION_DAYS = "60";
    expect(await cleanup(t.env, NOW)).toMatchObject({ builds: 1, images: 0 });
    expect(await buildIds()).not.toContain("abandoned");
    expect(await buildIds()).toContain("old-feature");
  });

  it("deletes Storybook files that no build used during the retention period", async () => {
    await t.env.DB.batch([
      t.env.DB.prepare(
        "INSERT INTO files (project_id, hash, size, last_used_at) VALUES ('demo', 'stale', 1, ?)",
      ).bind(OLD),
      t.env.DB.prepare(
        "INSERT INTO files (project_id, hash, size, last_used_at) VALUES ('demo', 'fresh', 1, ?)",
      ).bind(RECENT),
    ]);
    await t.env.BUCKET.put(keys.file("demo", "stale"), "x");
    await t.env.BUCKET.put(keys.file("demo", "fresh"), "x");

    expect(await cleanup(t.env, NOW)).toMatchObject({ files: 1 });
    const { results } = await t.env.DB.prepare("SELECT hash FROM files").all();
    expect(results.map((r) => r.hash)).toEqual(["fresh"]);
    expect(await t.env.BUCKET.head(keys.file("demo", "stale"))).toBeNull();
    expect(await t.env.BUCKET.head(keys.file("demo", "fresh"))).not.toBeNull();
  });

  it("forgets usage older than 90 days", async () => {
    await t.env.DB.batch([
      t.env.DB.prepare("INSERT INTO usage (day, browser_ms) VALUES ('2026-01-15', 1000)"),
      t.env.DB.prepare("INSERT INTO usage (day, browser_ms) VALUES ('2026-05-20', 2000)"),
    ]);
    await cleanup(t.env, NOW);
    const { results } = await t.env.DB.prepare("SELECT day FROM usage").all();
    expect(results.map((r) => r.day)).toEqual(["2026-05-20"]);
  });

  it("has nothing left to do on a second run", async () => {
    await cleanup(t.env, NOW);
    expect(await cleanup(t.env, NOW)).toEqual({ builds: 0, images: 0, files: 0 });
  });
});
