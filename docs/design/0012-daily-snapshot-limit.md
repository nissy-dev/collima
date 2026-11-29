# 0012. Bound the snapshots CI can add in a day, and what the CLI reads

- Status: Implemented
- Date: 2026-11-29

## Problem

A security review before the repository became public (`docs/threat-model.md`, T8) found that the
limits of design 0008 bound each build and the number of builds, but not their product. A build may
hold `MAX_SNAPSHOTS_PER_BUILD` (5000) snapshot rows, each with an id, a title and a name of up to
1000 characters that CI chose, about 15 MB of D1 for one build. `MAX_BUILDS_PER_DAY` (500) allows
that 500 times a day, and a build that reuses an `index.json` stored earlier uploads nothing, so
`UPLOAD_MB_PER_DAY` does not count it. The rows are written before the browser budget is checked and
stay until retention deletes the build. Whoever holds one upload token could therefore fill the
database, which D1 limits in size, within a day; every project then stops until someone deletes
rows by hand. The same review found that the CLI followed a symbolic link in the uploaded directory
to any file of the machine it runs on.

## Features

None. No route changes. A build that would pass the new limit is accepted by
`POST /api/ci/builds/:id/finalize` as before and fails in its plan step, like a build above
`MAX_SNAPSHOTS_PER_BUILD`.

## States

None. The build goes `capturing` to `failed` with a reason, a step the model already has.

## Not doing

- A counter in the `usage` table, like the other daily limits. The limit counts the snapshot rows of
  the builds created today instead: rows of removed stories, which are added after the plan step,
  are then counted without a second place to reserve them, and a plan step that Workflows runs again
  cannot count twice.
- An exact limit. It is checked when a build is planned, so builds planned at the same moment, and
  the removed stories of a build already planned, can pass it by at most `MAX_SNAPSHOTS_PER_BUILD`
  rows for each build in progress.
- Refusing the build at declaration with HTTP 429. A Storybook's snapshots are known only once its
  `index.json` is read, which the plan step does.
- Shorter ids, titles and names. Real Storybooks have long titles, and the row count bounds the
  total either way.
- Limits per project, for the reason in design 0008.
- Failing the upload when the CLI meets a link it does not follow. It warns and goes on, as it
  already did for a link to nothing.

## Security

The limit applies to the holder of an upload token, through the two functions that add a build's
snapshot rows (`planSnapshots`, `planImages`). It bounds how fast D1 grows, not its size: at the
default, a day adds at most about 50,000 rows, about 0.2 GB when every name is as long as allowed
(more with characters outside ASCII), where it was 7 GB before. Filling the database now takes weeks
of builds that fail visibly, in which the token can be replaced.

The CLI runs with the upload token, and behind Cloudflare Access with a service token, often on a
directory a pull request built. It now follows a symbolic link only when the link's real path is
inside the real path of the directory given to it. A link to the process's environment under /proc, to an env
file next to the directory or to another folder of the runner is skipped with a warning naming it, so such a file is never uploaded
to where the pull request's own stories could read it.

## Limits and cost

- `MAX_SNAPSHOTS_PER_DAY` (default 50,000, in `src/worker/limits.ts`): snapshot rows of the builds
  created in one UTC day, across projects. The default fits 50 builds of 1,000 snapshots.
- The check reads the day's builds through the new index `builds_created` and counts their snapshot
  rows through the existing index on `snapshots (build_id, status)`: at most about the limit in rows
  read for each build planned.

## Verification

- `test/pipeline.test.ts` — a build fails with the reason once today's builds hold the limit,
  removed stories included, and adds no row; yesterday's builds do not count; a plan step that runs
  again is not refused because of its own rows
- `test/images.test.ts` — the same limit fails a build of screenshots from CI
- `test/units.test.ts` — the default
- `test/node/cli.test.mjs` — links inside the directory are followed; a link to a file or a folder
  outside it is skipped with a warning and not uploaded
- `migrations/0013_builds_created.sql` — the index the daily count reads
