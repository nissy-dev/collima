# 0001. Store each build's images under the build

- Status: Implemented
- Date: 2026-11-16

## Problem

A reviewer opens a build and sees a screenshot that is missing, or a build that was reviewed
shows "the image is no longer stored". Today capture skips the R2 upload when another build already
holds the same image hash, and retention deletes an image when no other build refers to it. The
two run at different times with no shared transaction. Retention can delete an image between the
moment capture checks for it and the moment capture writes the snapshot row that depends on it.

A model of the shared-image design (a throwaway state machine, not kept in the repository) showed
that the current order (delete the R2 object, then the rows) breaks at every grace period. Deleting
the rows first and then the object still breaks when the check and the delete are separate steps.
Only an atomic check-and-delete with a grace period longer than the capture window is safe, and D1
and R2 cannot give an atomic check-and-delete together. See
`docs/adr/0007-per-build-image-storage.md` for the alternatives.

Storing each build's own images also makes branch builds the largest share of storage. Pull-request
builds pile up on a branch while it is being worked on and are not needed once it is merged or
abandoned. This design also shortens how long those builds are kept.

## Features

- Changed: "Look at a screenshot or a diff" in `spec/features.ts`. The route moves from
  `GET /img/:projectId/:hash` to `GET /img/:buildId/:snapshotId/:kind`, where `kind` is `current`,
  `baseline` or `diff`. The caller is still checked for a signed-in user, as today.
- Changed: the MCP read tool that inlines images (`src/worker/mcp.ts`) reads the same keys.
- No new rows. Capture, comparison and retention keep their rows.

## States

The change has no shared objects, so the race above has no state to be in. The invariants below
are the ones the tests in `test/` check; the state-map model in `spec/` does not cover images.

Invariants:

- No build's object is deleted by retention while a build that is still comparing reads it as its
  baseline, as long as the baseline margin is at least the longest comparison.
- Retention deletes a build's row before its objects, in a statement that checks the rules again, so a
  build that started using it after the run picked it stays. A failure in between leaves only objects
  that no row refers to.
- Capture and comparison retries write the same keys with the same bytes, so a retry cannot leave a
  second object or a different one.
- A build in `capturing` or `comparing` is never deleted by retention.

Changed steps:

- Capture: writes `current.png` under the build. It no longer looks up existing hashes.
- Reuse of an identical build: copies `current.png` from the earlier build's snapshot into this
  build's snapshot, in chunks, before the snapshot counts as captured.
- Comparison: a changed snapshot writes `baseline.png` (the bytes it read from the baseline build)
  and `diff.png` under its own build. A removed snapshot writes `baseline.png` the same way.
- Baseline selection: only builds that retention will still keep for the next day are candidates. An
  upload that never finished does not keep its branch active, since retention deletes it after a day.

### Retention

Retention runs every hour, deleting up to 25 builds a run, and decides per build. Once a day would fall behind a
project with more than 25 expired builds a day. Nothing calls GitHub: the decision uses only
builds this service has stored.

- **Default branch** (`projects.default_branch`): a build is deleted when it is older than
  `RETENTION_DAYS` (30). The newest passed or accepted build on the default branch is kept, as today.
- **Any other branch**:
  - Keep every build created in the last `BRANCH_KEEP_DAYS` (7), so links that GitHub shows on the
    earlier commits of a pull request under review keep working and its pushes can be compared.
  - Past that, keep the builds of the **two most recent commits** on the branch. "Most recent" is by
    the latest build created for each commit SHA. Older commits on the branch are deleted.
  - Keep the newest passed or accepted build of the branch, because it is a baseline for the
    branch's next build.
  - When no build of the branch has been created for `BRANCH_IDLE_DAYS`, the whole branch is
    deleted, except the builds that the rules above keep for a build still running. This is what
    removes the builds of merged and abandoned branches without asking GitHub. The default is 7
    days. A deployment changes it the same way as `RETENTION_DAYS`: a var in `wrangler.jsonc`,
    read in `src/worker/limits.ts`, clamped between 1 and 3650 days.
- **Always kept**: a build in `capturing` or `comparing`, and a build that such a build reads as its
  baseline or as the source of a reuse copy, and the build that a build still uploading or capturing
  would compare with. It is kept until that build finishes.

The two-commit rule bounds the size of a live branch. The idle rule bounds the branches that are
no longer used, so a dead branch cannot keep its last two commits forever.

## Not doing

- Asking GitHub whether a pull request was merged. It needs a credential to read GitHub on the
  daily run, which is the trade-off this design avoids.
- Deleting only the diff overlay. Changed snapshots are the small share of the bytes; the saving
  comes from deleting the branch build's own screenshots.
- Deduplicating identical images inside or across builds. The cost is in the section below.
- Migrating images already in R2 under `images/<projectId>/<hash>.png`. The service is not deployed
  yet, so no data needs to move. Those keys are unused after the change.
- A new limit on image bytes per build. Nothing caps them today, and this design does not change
  that; a follow-up can add one in `src/worker/limits.ts`.
- Fixing the browser-side cost of reuse. Reuse still avoids browser time; only the copy is new.

## Security

- Keys are built only from values the Worker has validated: the build id and snapshot id are
  looked up in D1 before use, and `kind` is one of three literals. No client-supplied path reaches R2.
- The image route keeps its current check (a signed-in user). A build id that does not exist returns
  404. Nothing is widened: today any signed-in user can read an image by project and hash, and this
  design keeps that rule. Restricting images to members of a project is a separate decision.
- Images stay private: they are served with `cache-control: private` as today, and stored
  Storybook content is not written to R2 under a public path.
- Spending: capture is bounded by the existing browser limits in `src/worker/limits.ts`. Copies on
  reuse and on removed snapshots are R2 reads and writes, bounded by `MAX_SNAPSHOTS_PER_BUILD`.
  The removed-snapshot copies run in workflow steps of 100 rows each, so one step stays far below
  the Workers subrequest limit however many stories the baseline had.
- The retention run uses no new credential. It reads only D1 and R2.

## Limits and cost

Estimates use the R2 prices checked on 2026-11-16 (Standard storage $0.015 per GB-month with 10 GB
free; Class A writes $4.50 per million with 1 million free; Class B reads $0.36 per million with
10 million free; deletes free; no egress fee). Stored bytes are the snapshots of builds still
inside their window, because each build holds its own images.

- A live branch holds its builds of the last `BRANCH_KEEP_DAYS` (7 by default), and of older ones at
  most two commits' builds plus its newest good build. Lowering it stores less on branches pushed many
  times a week. A branch that has been idle for `BRANCH_IDLE_DAYS` (7 by default) holds nothing.
  Raising it keeps idle branches longer and stores more.
- Default branch: 30 days, as before.
- Upper bounds, with every build kept for the full 30 days: at 85,000 snapshots a month and 200 KB
  each, about 17 GB, about $0.11 a month after the free tier. At 500,000 snapshots of 1 MB each,
  about 500 GB, about $7.35 a month. The branch rules keep less than these bounds, by an amount that
  depends on how many builds are on branches. That amount is not measured yet.

Writes stay one per captured snapshot, plus one per changed or removed snapshot for the baseline
copy. At 85,000 snapshots a month that is inside the free Class A allowance. Deletes are free.

The limits that bound this are `MAX_SNAPSHOTS_PER_BUILD`, the daily browser budget, and
`RETENTION_DAYS`, `BRANCH_IDLE_DAYS`, `BRANCH_KEEP_DAYS` and the two-commit rule in `src/worker/limits.ts` and
`src/worker/retention.ts`. The README's cost section needs the same update in the same change.

## Verification

- `test/features.test.ts` — the new image route is listed in `spec/features.ts` and no other route is missing
- `test/units.test.ts` — the key layout, including that `kind` is one of three values, and that `BRANCH_IDLE_DAYS` and `BRANCH_KEEP_DAYS` default to 7 and follow an override
- `test/retention.test.ts` — the default branch keeps 30 days and its newest good build; another branch keeps its builds of the last `BRANCH_KEEP_DAYS`, then its two newest commits and its newest good build; an idle branch is deleted; raising `BRANCH_IDLE_DAYS` keeps that branch; a build an in-progress build reads is kept, and so is the build it would compare with
- `spec/baselines.test.ts` — over every order of builds, reviews, days and retention runs on pushes, pull requests from a fork's main, forks sharing a branch name, stacked pull requests and the merge queue, retention never changes what a waiting build, or a new build of a live branch, compares with
- `test/baselines-replay.test.ts` — the baseline choice and retention in the Worker match that model
- `test/pipeline.test.ts` — two builds with the same image get two objects, and a reused build copies the bytes
- `test/races.test.ts` — retried capture and comparison steps keep one object per snapshot
- `test/mcp.test.ts` — the MCP image tool reads the new keys
- `README.md` — the cost section matches the estimates above
