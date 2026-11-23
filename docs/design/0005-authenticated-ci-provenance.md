# 0005. Require trusted CI provenance for automatic decisions

- Status: Superseded by 0007
- Date: 2026-11-21

## Problem

An upload token authenticates a project but does not prove that the branch, commit, pull request or Storybook came from that repository's CI. A leaked token can therefore claim the default branch or any commit, receive automatic baseline acceptance, and cause a privileged GitHub status to be posted as success.

## Features

The existing `POST /api/ci/builds` row remains upload-token-only. It may attach a GitHub Actions OIDC assertion whose audience binds the deployment origin and the complete upload metadata and file manifest. The stored result records whether that assertion matched the project's repository. Only trusted non-pull-request builds may automatically accept changes on the default branch or publish in-progress, passed, or failed results to GitHub. A signed-in person may still review and settle an untrusted build.

## States

No workflow state or review state is added. A persisted `trusted_ci` fact on a build gates two existing transitions: default-branch automatic acceptance and pre-review GitHub reporting. A build remains reviewable and must follow the existing lifecycle invariants regardless of provenance.

## Not doing

Upload tokens remain usable outside GitHub Actions. Collima does not verify that arbitrary local CI or another identity provider ran a particular commit. Such uploads may be viewed and reviewed, but cannot automatically establish baselines or produce GitHub statuses before human review. GitHub repositories do not become generic OIDC providers for other services.

## Security

A caller needs the project's upload token to create any build. To gain trusted status, the caller must also present a valid GitHub Actions OIDC JWT issued for the project's configured repository. The JWT audience binds the deployment origin, branch, commit, pull request, base branch, viewports, and sorted file manifest. An upload token leak alone therefore cannot forge trusted commit provenance, auto-accept a baseline, or publish an unreviewed success status. Invalid supplied assertions are rejected; absence means an untrusted but otherwise valid upload.

## Limits and cost

OIDC verification uses one JWKS lookup with caching and no browser or storage workflow beyond the existing upload. Browser, build-byte, file-count, snapshot and retention limits remain unchanged. OIDC audience strings and upload manifests are bounded by the existing request validation and file limits.

## Verification

- test/provenance.test.ts, removed by design 0007 — verifies GitHub issuer, repository and audience bindings and rejects mismatches
- `test/pipeline.test.ts` — untrusted default-branch uploads need review while trusted uploads retain automatic acceptance
- `test/github.test.ts` — unreviewed untrusted results are never reported, while human-reviewed or trusted results are
- `test/node/cli.test.mjs` — the CLI requests an OIDC token only in GitHub Actions and binds it to the exact outgoing upload
- `test/api.test.ts` — invalid supplied provenance is rejected without a build or uploaded manifest
- `test/state-map.test.ts` — review and baseline invariants remain valid
