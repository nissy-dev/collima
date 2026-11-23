# 0015. Trust the upload token and accept default-branch builds by branch

- Status: Accepted
- Date: 2026-11-23

## Context

ADR 0013 required a GitHub Actions OIDC assertion before a build could be accepted automatically or
reported to GitHub, and refused an upload whose assertion did not qualify. The assertion is only
available on GitHub Actions, only qualifies when the project names the right repository and the event
is one of a few kinds, and for pull requests needs a GitHub API call that fails on private repositories
without a token. The result refused valid uploads, kept non-GitHub CI from ever creating a baseline,
and broke the end-to-end test. Chromatic, Percy and Argos authenticate CI with a project token and
decide automatic approval by branch.

## Decision

The upload token is the CI credential. A build on the project's default branch that is not tied to a
pull request is accepted automatically when it finishes; every finished build is reported to GitHub.
The server ignores a `provenance` field, the CLI stops requesting OIDC tokens and the `trusted_ci`
column is dropped.

## Alternatives

- **Keep OIDC and accept non-qualifying assertions as untrusted**: fixes the refused uploads, but keeps
  the extra setup, the GitHub API dependency and a baseline path that only GitHub Actions can use.
- **Auto-accept only when the CLI asks for it (Chromatic's `--auto-accept-changes`)**: one more setting
  for every user; the default branch is already configured per project.
- **Auto-accept every default-branch build, including pull requests from that branch**: a pull request
  build is a proposal, not the branch's state; Argos excludes it too.

## Consequences

Setup needs no `id-token` permission and works the same on any CI. A leaked upload token can now move
the baseline and post commit statuses, which is the same exposure the other services accept; the guide
asks to store the token as a secret and replace it on a leak. ADR 0013 and design 0005 are superseded.

The branch name alone does not say what a build is: a pull request from a fork's `main` has the default
branch's name. Such a build neither stops nor is stopped by the default branch's pushes, is a baseline
only for its own pull request, and retention treats it like any branch's pull request: it goes once the
pull request has had no build for the idle period, and keeps its newest good build while it is active.
Pull requests on other branches keep the branch rules, so a stacked pull request still compares with the
pull request below it. The CLI reads the branch of a `workflow_run` from the run that triggered
it and refuses to guess on events that run on the default branch whatever they build, such as
`issue_comment`.

## Enforced by

- `test/pipeline.test.ts` — the default-branch and pull request rule for automatic acceptance
- `test/github.test.ts` — results are reported without a review
- `test/node/cli.test.mjs` — the CLI sends no OIDC assertion, and names no branch for events that run on the
  default branch
- `test/pipeline.test.ts` — a pull request whose branch has the default branch's name neither stops
  the push build nor becomes a baseline; a stacked pull request compares with the one below it; pull
  requests from forks with the same branch name stay apart
- `test/retention.test.ts` — such a pull request build goes once idle and never counts as the default
  branch's newest good build
- `spec/baselines.test.ts` — retention never deletes what a build in progress, or the next build of a live
  pull request, compares with
- `migrations/0007_drop_ci_provenance.sql` — no trust fact is stored
