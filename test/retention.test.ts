import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cleanup } from "../src/worker/retention";
import { keys } from "../src/worker/storage";
import { createTestEnv, type TestEnv } from "./helpers";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 5, 1, 3);
const ago = (days: number) => NOW - days * DAY;

let t: TestEnv;

beforeAll(async () => {
  t = await createTestEnv();
});
afterAll(() => t.dispose());

interface BuildSeed {
  id: string;
  number: number;
  branch: string;
  commit: string;
  status: string;
  createdAt: number;
  baselineBuildId?: string;
  pr?: number;
}

async function seed(builds: BuildSeed[], { withProject = true } = {}) {
  if (withProject) {
    await t.env.DB.prepare(
      "INSERT INTO projects (id, name, default_branch, token_hash, created_at) VALUES ('demo', 'demo', 'main', 'h', 0)",
    ).run();
  }
  for (const b of builds) {
    await t.env.DB.prepare(
      `INSERT INTO builds (id, project_id, number, branch, commit_sha, base_branch, status, viewports, created_at,
                           baseline_build_id, pr_number)
       VALUES (?, 'demo', ?, ?, ?, 'main', ?, '[1280]', ?, ?, ?)`,
    )
      .bind(
        b.id,
        b.number,
        b.branch,
        b.commit,
        b.status,
        b.createdAt,
        b.baselineBuildId ?? null,
        b.pr ?? null,
      )
      .run();
    await t.env.BUCKET.put(keys.manifest(b.id), "{}");
    const row = await t.env.DB.prepare(
      `INSERT INTO snapshots (build_id, story_id, title, name, viewport, status, image_hash)
       VALUES (?, 'story', 't', 'n', 1280, 'unchanged', 'h') RETURNING id`,
    )
      .bind(b.id)
      .first<{ id: number }>();
    await t.env.BUCKET.put(keys.snapshotImage(b.id, row!.id, "current"), "png");
  }
}

const SCENARIO: BuildSeed[] = [
  // Default branch: the newest good build stays, an older good build goes once it is past 30 days.
  { id: "m1", number: 1, branch: "main", commit: "m-a", status: "passed", createdAt: ago(40) },
  { id: "m2", number: 2, branch: "main", commit: "m-b", status: "accepted", createdAt: ago(40) },
  { id: "m3", number: 3, branch: "main", commit: "m-c", status: "pending", createdAt: ago(5) },
  // A live branch: its newest good build stays; the two newest commits stay; an older commit goes.
  { id: "f0", number: 4, branch: "feature", commit: "f-0", status: "passed", createdAt: ago(25) },
  { id: "f1", number: 5, branch: "feature", commit: "f-1", status: "pending", createdAt: ago(20) },
  { id: "f2", number: 6, branch: "feature", commit: "f-2", status: "pending", createdAt: ago(3) },
  { id: "f3", number: 7, branch: "feature", commit: "f-3", status: "pending", createdAt: ago(1) },
  // An idle branch (nothing for 7 days) goes entirely.
  { id: "g1", number: 8, branch: "old-feature", commit: "g-1", status: "pending", createdAt: ago(10) },
  { id: "g2", number: 9, branch: "old-feature", commit: "g-2", status: "passed", createdAt: ago(9) },
  { id: "b1", number: 10, branch: "busy", commit: "b-1", status: "passed", createdAt: ago(6) },
  // An older commit is kept while a build in progress uses it as its baseline.
  { id: "h1", number: 11, branch: "hold", commit: "h-1", status: "pending", createdAt: ago(20) },
  { id: "h2", number: 12, branch: "hold", commit: "h-2", status: "pending", createdAt: ago(1) },
  {
    id: "run",
    number: 13,
    branch: "hold",
    commit: "h-4",
    status: "comparing",
    createdAt: NOW - 60 * 60 * 1000,
    baselineBuildId: "h1",
  },
  // Uploads that never finished: a day old goes, an hour old stays.
  { id: "u1", number: 14, branch: "uploads", commit: "u-1", status: "uploading", createdAt: ago(2) },
  {
    id: "u2",
    number: 15,
    branch: "uploads",
    commit: "u-2",
    status: "uploading",
    createdAt: NOW - 60 * 60 * 1000,
  },
  // Pull requests from a branch named like the default branch (a fork's main) go once idle, and never
  // count as the default branch's newest good build.
  { id: "p1", number: 16, branch: "main", commit: "p-1", status: "accepted", createdAt: ago(10), pr: 5 },
  { id: "p2", number: 17, branch: "main", commit: "p-2", status: "passed", createdAt: ago(2), pr: 6 },
];

const buildIds = async () =>
  (await t.env.DB.prepare("SELECT id FROM builds ORDER BY number").all<{ id: string }>()).results.map(
    (r) => r.id,
  );

async function objectsOf(buildId: string): Promise<string[]> {
  const listed = await t.env.BUCKET.list({ prefix: keys.buildPrefix(buildId) });
  return listed.objects.map((o) => o.key);
}

describe("cleanup", () => {
  beforeEach(async () => {
    await t.reset();
    const stored = await t.env.BUCKET.list();
    await t.env.BUCKET.delete(stored.objects.map((o) => o.key));
    await seed(SCENARIO);
  });

  it("keeps each default branch's newest good build and each live branch's two newest commits", async () => {
    const result = await cleanup(t.env, NOW);
    expect(result).toMatchObject({ builds: 6 });
    expect(await buildIds()).toEqual(["m2", "m3", "f0", "f2", "f3", "b1", "h1", "h2", "run", "u2", "p2"]);
  });

  it("deletes an idle branch, and an upload abandoned for a day", async () => {
    await cleanup(t.env, NOW);
    expect(await buildIds()).not.toContain("g1");
    expect(await buildIds()).not.toContain("g2");
    expect(await buildIds()).not.toContain("u1");
  });

  it("deletes the objects of a deleted build with the build, and keeps the others", async () => {
    expect(await objectsOf("m1")).toHaveLength(2);
    await cleanup(t.env, NOW);
    expect(await objectsOf("m1")).toEqual([]);
    expect(await objectsOf("g2")).toEqual([]);
    expect(await objectsOf("m2")).toHaveLength(2);
    expect(await objectsOf("f0")).toHaveLength(2);
  });

  it("keeps a build that a build in progress reads as its baseline", async () => {
    await cleanup(t.env, NOW);
    expect(await buildIds()).toContain("h1");
    expect(await objectsOf("h1")).toHaveLength(2);
  });

  it("keeps a build that a copy in progress reads from", async () => {
    await t.env.DB.prepare(
      "UPDATE snapshots SET copy_from = (SELECT id FROM snapshots WHERE build_id = 'f1') WHERE build_id = 'run'",
    ).run();
    await cleanup(t.env, NOW);
    expect(await buildIds()).toContain("f1");
  });

  it("follows RETENTION_DAYS for the default branch", async () => {
    const result = await cleanup({ ...t.env, RETENTION_DAYS: "60" } as typeof t.env, NOW);
    expect(result).toMatchObject({ builds: 5 });
    expect(await buildIds()).toContain("m1");
  });

  it("keeps deleting while a new project's first upload has no default-branch build below it", async () => {
    await t.env.DB.batch([
      t.env.DB.prepare(
        "INSERT INTO projects (id, name, default_branch, token_hash, created_at) VALUES ('fresh', 'fresh', 'main', 'h2', 0)",
      ),
      t.env.DB.prepare(
        `INSERT INTO builds (id, project_id, number, branch, commit_sha, base_branch, status, viewports, created_at)
         VALUES ('first', 'fresh', 1, 'main', 'x-1', 'main', 'uploading', '[1280]', ?)`,
      ).bind(NOW - 60 * 60 * 1000),
    ]);
    expect(await cleanup(t.env, NOW)).toMatchObject({ builds: 6 });
  });

  it("keeps the newest good build of each pull request on a branch name that forks share", async () => {
    await seed(
      [
        { id: "k5", number: 20, commit: "k-5", status: "accepted", createdAt: ago(5), pr: 5 },
        { id: "k6a", number: 21, commit: "k-6a", status: "passed", createdAt: ago(3), pr: 6 },
        { id: "k6b", number: 22, commit: "k-6b", status: "passed", createdAt: ago(2), pr: 6 },
        { id: "k6c", number: 23, commit: "k-6c", status: "passed", createdAt: ago(1), pr: 6 },
      ].map((b) => ({ ...b, branch: "patch-1" })),
      { withProject: false },
    );
    await cleanup(t.env, NOW);
    expect(await buildIds()).toEqual(expect.arrayContaining(["k5", "k6b", "k6c"]));
  });

  it("deletes the builds of pull requests merged long ago from a branch still in use", async () => {
    await seed(
      [
        { id: "d100", number: 30, commit: "d-100", status: "accepted", createdAt: ago(60), pr: 100 },
        { id: "d101", number: 31, commit: "d-101", status: "passed", createdAt: ago(40), pr: 101 },
        { id: "dpush", number: 32, commit: "d-push", status: "passed", createdAt: ago(0) },
      ].map((b) => ({ ...b, branch: "develop" })),
      { withProject: false },
    );
    await cleanup(t.env, NOW);
    const left = await buildIds();
    expect(left).toContain("dpush");
    expect(left).not.toContain("d100");
    expect(left).not.toContain("d101");
  });

  it("keeps the build an upload in progress compares with, though two newer commits came after it", async () => {
    const HOUR = 60 * 60 * 1000;
    await seed(
      [
        { id: "q0", number: 40, commit: "q-0", status: "accepted", createdAt: ago(3) },
        { id: "q1", number: 41, commit: "q-1", status: "uploading", createdAt: NOW - 4 * HOUR },
        { id: "q2", number: 42, commit: "q-2", status: "passed", createdAt: NOW - 3 * HOUR },
      ].map((b) => ({ ...b, branch: "queue", pr: 9 })),
      { withProject: false },
    );
    await cleanup({ ...t.env, BRANCH_KEEP_DAYS: "2" } as typeof t.env, NOW);
    expect(await buildIds()).toEqual(expect.arrayContaining(["q0", "q1", "q2"]));
  });

  it("keeps a build that finished after the run picked it", async () => {
    await seed(
      [
        { id: "late", number: 50, commit: "l-1", status: "uploading", createdAt: ago(2) },
        { id: "finished", number: 51, commit: "l-2", status: "uploading", createdAt: ago(2) + 1 },
      ].map((b) => ({ ...b, branch: "main" })),
      { withProject: false },
    );
    const finishWhileDeleting = new Proxy(t.env.BUCKET, {
      get(bucket, key) {
        if (key !== "list") return Reflect.get(bucket, key).bind(bucket);
        return async (options: R2ListOptions) => {
          if (options.prefix === keys.buildPrefix("late")) {
            await t.env.DB.prepare("UPDATE builds SET status = 'passed' WHERE id = 'finished'").run();
          }
          return bucket.list(options);
        };
      },
    });
    await cleanup({ ...t.env, BUCKET: finishWhileDeleting }, NOW);
    expect(await buildIds()).not.toContain("late");
    expect(await buildIds()).toContain("finished");
    expect(await objectsOf("finished")).toHaveLength(2);
  });

  it("keeps every build of a live branch for BRANCH_KEEP_DAYS, then its two newest commits", async () => {
    await seed(
      [
        { id: "r0", number: 60, commit: "r-0", status: "pending", createdAt: ago(3) },
        { id: "r1", number: 61, commit: "r-1", status: "pending", createdAt: ago(2) },
        { id: "r2", number: 62, commit: "r-2", status: "pending", createdAt: ago(1) },
      ].map((b) => ({ ...b, branch: "recent", pr: 11 })),
      { withProject: false },
    );
    await cleanup(t.env, NOW);
    expect(await buildIds()).toEqual(expect.arrayContaining(["r0", "r1", "r2"]));

    await cleanup({ ...t.env, BRANCH_KEEP_DAYS: "2" } as typeof t.env, NOW);
    expect(await buildIds()).not.toContain("r0");
    expect(await buildIds()).toEqual(expect.arrayContaining(["r1", "r2"]));
  });

  it("follows BRANCH_IDLE_DAYS", async () => {
    const result = await cleanup({ ...t.env, BRANCH_IDLE_DAYS: "14" } as typeof t.env, NOW);
    expect(result).toMatchObject({ builds: 3 });
    expect(await buildIds()).toContain("g1");
  });

  it("deletes Storybook files that no build used during the retention period", async () => {
    const OLD = ago(40);
    const RECENT = ago(5);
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

  it("deletes stale files after a few runs when more old builds are kept than one run reads", async () => {
    const OLD = ago(40);
    const projects = Array.from({ length: 210 }, (_, i) => `p${i}`);
    await t.env.DB.batch(
      projects.flatMap((p) => [
        t.env.DB.prepare(
          "INSERT INTO projects (id, name, default_branch, token_hash, created_at) VALUES (?, ?, 'main', ?, 0)",
        ).bind(p, p, `h-${p}`),
        t.env.DB.prepare(
          `INSERT INTO builds (id, project_id, number, branch, commit_sha, base_branch, status, viewports, created_at)
           VALUES (?, ?, 1, 'main', 'c', 'main', 'passed', '[1280]', ?)`,
        ).bind(`b-${p}`, p, OLD),
        t.env.DB.prepare(
          "INSERT INTO files (project_id, hash, size, last_used_at) VALUES (?, 'used', 1, ?), (?, 'stale', 1, ?)",
        ).bind(p, OLD, p, OLD),
      ]),
    );
    for (const p of projects) {
      await t.env.BUCKET.put(keys.manifest(`b-${p}`), JSON.stringify({ "index.json": "used" }));
    }

    for (let run = 0; run < 3; run++) await cleanup(t.env, NOW);

    const left = await t.env.DB.prepare(
      "SELECT hash, COUNT(*) AS n FROM files GROUP BY hash ORDER BY hash",
    ).all();
    expect(left.results).toEqual([{ hash: "used", n: projects.length }]);
  });
});
