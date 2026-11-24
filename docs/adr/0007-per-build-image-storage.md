# 0007. Store each build's images under the build

- Status: Accepted
- Date: 2026-11-16

## Context

Images are stored in R2 under their content hash, `images/<projectId>/<hash>.png`, and shared
between builds. Capture skips the upload when another build of the project already holds the hash,
and a build that repeats an earlier Storybook copies the earlier build's hashes. Retention deletes
an image when no other build refers to it.

The two steps are not atomic. D1 and R2 share no transaction, so a capture can read "the image is
already stored", retention can then delete it, and the snapshot is left pointing at nothing. A
grace period does not close the gap alone: the check and the delete also have to be atomic, and D1
and R2 cannot be made atomic together. See
`docs/design/0001-per-build-images.md`.

## Decision

Every snapshot's images live under its build, keyed by the snapshot id, not by content hash:

- `builds/<buildId>/snapshots/<snapshotId>/current.png` for the capture,
- `builds/<buildId>/snapshots/<snapshotId>/baseline.png` when the snapshot is changed or removed,
- `builds/<buildId>/snapshots/<snapshotId>/diff.png` when the snapshot is changed.

No build deletes or overwrites an object that another build owns. Retention deletes the objects
under `builds/<buildId>/` together with the build's rows, so it needs no reference check. The
hashes stay in the `snapshots` table, because they decide whether a snapshot changed.

Retention keeps builds by their branch, using only the builds stored in D1. The default branch
keeps `RETENTION_DAYS`. Any other branch keeps its builds of the last `BRANCH_KEEP_DAYS`, the builds
of its two most recent commits and its newest good build, and is deleted entirely once it has had no
build for `BRANCH_IDLE_DAYS`. Both default to 7 and are deployment vars with the same bounds as
`RETENTION_DAYS`. A build that a build in progress still reads is kept until that build finishes.

The one remaining cross-build read is the baseline image that a comparison reads from the baseline
build. Baseline selection skips builds that retention will delete within one day, so a comparison,
which finishes well within that day, never reads an object retention has removed.

## Alternatives

- **Reference counts in a Durable Object**: one lock per image hash that capture and retention both
  take. It adds a Durable Object and a lock protocol to hold the invariant, and R2 deletes still run
  outside it.
- **Keep shared images and accept the race**: a reviewed build could lose a screenshot it shows.
- **Keep shared images with a grace period**: a grace period alone leaves a window (a model of this
  was written and then removed with the shared design). It needs atomic check-and-delete, which D1
  and R2 cannot give.
- **Copy the baseline image into every build at selection time**: bounds the cross-build read
  without a margin, but copies every image of every build. The margin costs nothing at runtime.
- **Ask GitHub whether a pull request was merged, and delete its builds then**: the most direct
  signal for a merged branch, but the daily run would need a GitHub credential that this service
  does not otherwise use to read. The idle rule reaches the same result without it, a little later.

## Consequences

- Retention becomes simpler: delete a prefix, then the rows. The orphan query goes away.
- Storage grows with the snapshots of builds still inside their window. Branch builds leave after
  their branch is idle for `BRANCH_IDLE_DAYS`, and older commits on a live branch leave when two
  newer commits exist and `BRANCH_KEEP_DAYS` has passed. The estimate and its upper bounds are in
  `docs/design/0001-per-build-images.md`.
- A branch that stays idle for `BRANCH_IDLE_DAYS` loses its accepted baseline. When it is pushed
  again, its first build is compared with the default branch instead of its own accepted snapshots.
  This is a visible change for reviewers and is accepted. A deployment that wants the old baseline
  kept longer raises the var.
- Identical builds copy their images from the earlier build instead of sharing them. The copies are
  R2 reads and writes, not browser time.
- Image URLs change from `/img/:projectId/:hash` to a URL keyed by build and snapshot. Routes and
  the feature map change with it.
- Baseline selection depends on the retention period. The margin is derived from the retention
  period in `src/worker/limits.ts`, so changing one changes the other.

## Enforced by

- `test/features.test.ts` — every served route is listed in `spec/features.ts`, and the other way round
- `test/units.test.ts` — the key layout of `src/worker/storage.ts`
- `test/retention.test.ts` — expired builds lose their own objects and no other build's objects
- `test/races.test.ts` — capture and comparison retries keep the build's objects consistent
