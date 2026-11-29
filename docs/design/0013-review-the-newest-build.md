# 0013. Only the newest build of a branch is reviewed

- Status: Implemented
- Date: 2026-11-29

## Problem

A reviewer who opens a project sees every build that waits for a review, also the ones a later
commit on the same branch replaced. A branch with five commits shows five builds as **Needs review**
although only the last one shows what the branch looks like now, and nothing tells them apart. A
verdict on one of the older builds is on screenshots that no longer exist on the branch, and an
accepted older build becomes the baseline of the branch's next build.

## Features

No route is added. These change:

- `POST /api/builds/:id/review` answers 409 and names the newer build when CI finalized a later build
  of the same branch. Accepting, rejecting and undoing are all refused.
- `GET /api/builds/:id` and `GET /api/demo/builds/:id` return `newerBuild` (`id`, `number`), or
  `null` for the newest build of its branch.
- `GET /api/projects/:id` and `GET /api/demo/projects/:id` return `outdated: true` on a build that is
  `pending` and has a newer build, and the filter `status=pending` leaves those builds out.
- The MCP tools `list_builds` and `get_build` return the same two values.

A build replaces another when it has the same project and branch, a higher number and is no longer
`uploading`, with pull requests kept apart the way a finalize keeps them apart when it fails the
older builds in progress (`src/worker/newer-build.ts`).

## States

`spec/build-lifecycle.ts`: a reviewer's steps on a build exist only while no later build has left
`uploading`. The invariant "a build keeps its verdict once CI finalized a newer build" holds in every
interleaving; the option `reviewLatestOnly: false` models the earlier code and breaks it. A build's
status does not change when it is replaced: `pending` stays `pending`, so GitHub statuses, baselines
and retention read what they read before.

## Not doing

- A new build status. Whether a build is replaced follows from the other builds, so it is computed
  when asked and cannot disagree with them.
- Carrying verdicts over to the next build. A snapshot that did not change since an accepted build is
  already `unchanged` against that baseline.
- Replacing a build by a build of the same pull request on another branch, such as a merge queue's:
  that build shows the merged result, not the branch.
- Making an older build reviewable again when the newest one failed. CI runs again on the branch.
- Hiding replaced builds from the list. They stay, marked **Outdated**.

## Security

The change only refuses requests that were allowed. The check uses the build's own `project_id`, so
the newer build a response names is always of the same project, and of a demo project on the demo
routes. A verdict is written by one statement that also checks that no newer build exists, so a
review that arrives while CI finalizes a newer build cannot land after it (T11 in
`docs/threat-model.md`).

## Limits and cost

None. The list reads one more indexed lookup per listed build (`builds_project_branch`).

## Verification

- `spec/build-lifecycle.test.ts` — the invariant holds, and fails without the rule
- `test/state-map.test.ts` — the Worker accepts every review the model allows
- `test/pipeline.test.ts` — a review of a replaced build is refused with the newer build's number and
  writes nothing, also when it skips the route's check; builds on another branch and unfinished
  uploads replace nothing
- `test/build-list.test.ts` — which builds are outdated, and the filter
- `test/mcp.test.ts` — what the MCP tools return
