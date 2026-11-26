# 0008. Bound what CI can store in a day

- Status: Implemented
- Date: 2026-11-26

## Problem

A security review (`docs/threat-model.md`, T8) found that storage had no bound beyond one build:
`MAX_BUILD_MB` capped a build at 300 MB, but nothing capped the number of builds, so whoever holds an
upload token could declare build after build, each with new files, and fill R2 and D1 without limit.
Story ids, titles and names from `index.json` went into D1 at any length. Retention could not keep
up either: it marks the files of builds older than `RETENTION_DAYS` before deleting stale files, and
gave up entirely when more than 200 such builds existed, so a backlog stopped file deletion for good.

## Features

None. The CI routes in `spec/features.ts` keep their rows; `POST /api/ci/builds` and
`PUT /api/ci/builds/:id/files/:hash` can now answer 429.

## States

None. A build refused at declaration is never created; a file refused at upload leaves the build
`uploading`, as a failed upload did before.

## Not doing

- Limits per project. The deployment belongs to one team, like the browser budget, so the limits are
  per deployment. A leaked token can use up the day's uploads for every project; replacing the token
  stops it.
- Showing the day's uploads in the UI next to the browser minutes.
- Bounding the browser time of a capture step that outlives its timeout; see design 0009.

## Security

The limits apply to the holder of an upload token, the only caller of the CI routes. Each is reserved
with one conditional statement, so concurrent requests cannot pass a limit together. A request sent
again with the same `uploadKey` returns the existing build without counting, so the CLI's retries do
not use up the day. A file already stored for the project does not count. When the daily limit
refuses a file, the bytes it reserved against `MAX_BUILD_MB` are given back.

## Limits and cost

- `UPLOAD_MB_PER_DAY` (default 2000): bytes of Storybook files stored per UTC day, across projects.
  With `RETENTION_DAYS` at 30, R2 holds at most about 60 GB of Storybook files, about $0.75 a month
  above the free 10 GB.
- `MAX_BUILDS_PER_DAY` (default 500): builds declared per UTC day, across projects. It bounds the D1
  rows and R2 manifests (up to 4 MB each) that builds reusing old files would add.
- Story ids, titles and names are 1 to 1000 characters, or the build fails before any snapshot row
  is written.
- Retention marks the files of at most 200 old builds per run and records it on the build
  (`files_used_at`), so a backlog shrinks with each run instead of stopping file deletion.

## Verification

- `test/api.test.ts` — "refuses new builds past MAX_BUILDS_PER_DAY, but answers a retried request"
  and "refuses files past UPLOAD_MB_PER_DAY, counted across builds".
- `test/pipeline.test.ts` — a story title above 1000 characters fails the build before snapshots are
  stored.
- `test/retention.test.ts` — stale files are deleted after a few runs with more old builds than one
  run reads.
- `test/units.test.ts` — the defaults.
