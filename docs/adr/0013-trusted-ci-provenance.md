# 0013. Bind automatic decisions to GitHub Actions provenance

- Status: Superseded by 0015
- Date: 2026-11-21

## Context

An upload token is a bearer secret scoped to one project. It proves possession of that secret, not that branch, commit, pull request or uploaded files came from the repository's CI. Existing logic auto-accepts default-branch results and publishes GitHub statuses from self-reported metadata. An upload token leak can therefore approve attacker-controlled snapshots and turn a commit status green. ADR 0003's upload-token isolation remains necessary but is not sufficient provenance.

## Decision

A build has explicit `trusted_ci` provenance. GitHub Actions can provide a GitHub-signed OIDC JWT whose audience contains a SHA-256 digest over the deployment origin and exact upload declaration, including repository metadata and the sorted file manifest. Collima verifies the issuer, signature, audience and that the JWT repository equals the project's configured repository. An absent assertion creates an untrusted build; an invalid supplied assertion is rejected.

Default-branch snapshots are automatically accepted only for trusted non-pull-request builds. Fork pull requests may establish trusted provenance for that pull request, but cannot masquerade as a direct default-branch build. GitHub reports only trusted unreviewed builds or an untrusted build that has been settled by a signed-in reviewer. These rules keep upload-token use possible for local and non-GitHub CI without treating it as authority to create a baseline or status.

## Alternatives

- **Trust upload tokens as CI identity**: permits exactly the forged branch and commit attack this decision fixes.
- **Verify only that a commit and branch exist in GitHub**: proves repository state, but not that the uploaded Storybook came from that commit or that this caller ran its CI.
- **Disable all automatic baseline and GitHub behavior**: secure but removes the existing zero-review path for trusted main builds; a signed assertion preserves that capability.
- **Require human approval for every build**: secure but adds work to unchanged builds and prevents trusted CI from establishing a baseline automatically.

## Consequences

The composite action requires `id-token: write` when GitHub status reporting or default-branch auto-acceptance is desired. Projects outside GitHub Actions remain uploadable and reviewable, but their build starts as untrusted. A migration stores the trust fact so later workflow and review steps cannot reinterpret it from caller-controlled fields. GitHub Actions OIDC availability and deployment origin configuration now form part of CI setup.

## Enforced by

- test/provenance.test.ts, removed by ADR 0015 — OIDC verification and exact audience binding
- `test/pipeline.test.ts` — provenance gates default-branch automatic acceptance
- `test/github.test.ts` — provenance gates unreviewed GitHub reporting
- `test/api.test.ts` — invalid provenance fails before persisted upload state
- `migrations/0006_ci_provenance.sql` — trust is persisted independently of request data
