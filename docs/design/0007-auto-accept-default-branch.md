# 0007. Accept default-branch builds by branch, like other services

- Status: Implemented
- Date: 2026-11-23

## Problem

Design 0005 made automatic decisions depend on a GitHub Actions OIDC assertion. In practice it broke
uploads it was not meant to touch: with `id-token: write`, an upload to a project without a GitHub
repository, from a `merge_group` run, or for a private pull request without `GITHUB_TOKEN` was refused
with 403, although the guide calls the repository optional and recommends `id-token: write`. Uploads
from other CI and the end-to-end test could never create a baseline without a person accepting it.
Chromatic, Percy and Argos all authenticate CI with the project token alone and decide by branch.

## Features

The `POST /api/ci/builds` row goes back to "Declare the files of a Storybook build". It no longer reads
or verifies a CI assertion. A build on the project's default branch that is not tied to a pull request
has its changes accepted when it finishes, as Argos does. A pull request build is never accepted
automatically, even when its branch is the default branch. Every finished build is reported to GitHub
when the project has a repository and the deployment has `GITHUB_TOKEN`.

## States

None. The automatic acceptance in `finishBuild` keeps its place in the lifecycle; only its condition
changes from "trusted, default branch, no pull request" to "default branch, no pull request". The
`trusted_ci` column is dropped.

## Not doing

No per-project setting for auto-accepted branches and no CLI flag like Chromatic's
`--auto-accept-changes`: the default branch is already a project setting. No other proof that an upload
came from CI.

## Security

The upload token becomes the only credential for CI, as with Chromatic, Percy and Argos. Whoever holds
it can upload a build on the default branch that becomes the baseline, and can make collima post a
commit status on any commit of the project's repository. The token reaches only `/api/ci/*` of its own
project, is stored as a hash and can be replaced at once from the project page; the guide says to keep
it as a CI secret and to replace it when it leaks. Uploads that still send a `provenance` field from an
older CLI are accepted and the field is ignored.

## Limits and cost

Unchanged. Dropping the OIDC check removes a JWKS fetch and, for pull requests, a GitHub API call per
upload.

## Verification

- `test/pipeline.test.ts` — a default-branch build without a pull request is accepted automatically; a
  pull request build on the default branch is not
- `test/github.test.ts` — results are reported without a review
- `test/api.test.ts` — an upload with a `provenance` field from an older CLI is accepted
- `test/node/cli.test.mjs` — the CLI no longer requests a GitHub OIDC token
- `test/node/demo.test.mjs` — the workflows ask for no `id-token` permission
