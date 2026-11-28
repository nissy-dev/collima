# 0010. Isolate the public demo and deploy it as a reproducible persistent stack

- Status: Superseded by 0018
- Date: 2026-11-18

## Context

ADR 0003 requires signed-in people for project reads and all reviews, while ADR 0004 treats uploaded
Storybook files as untrusted capability-linked content. A public demo must not weaken either boundary.
It also needs a persistent D1 database and R2 bucket so builds survive GitHub Actions runs, unlike the
throwaway stack in ADR 0009.

## Decision

Add a separate `/api/demo/*` read surface backed only by the project named in `DEMO_PROJECT_ID`.
`src/worker/demo.ts` owns every D1 and R2 lookup for that surface; its functions derive the project
scope from `Env` rather than accepting a project ID from a route.

A Node deployment command owns the persistent stack lifecycle. It finds or creates one fixed-name D1
database and R2 bucket, applies migrations, inserts or updates the demo project with the hash of
`DEMO_VRT_TOKEN`, and deploys a fixed-name Worker with a fixed, demo-specific capture Workflow before
uploading this repository's Storybook through the normal CLI. GitHub Actions calls that command on
`main` and by manual dispatch, but the deploy job is restricted to the upstream repository and skips
in forks or copied repositories. It never deletes the stack, and secrets stay in environment variables
rather than generated configuration.

The web app uses the demo API only when `GET /api/me` reports the demo as enabled and there is no
signed-in identity. Demo pages receive an explicit read-only mode that removes token replacement and
review actions; signed-in pages keep their existing endpoints and controls.

## Alternatives

- **Make existing project and image GET routes public in demo mode**: a missing project check on any
  handler would expose other projects, and the feature map could not distinguish public and private
  behavior on the same route.
- **Create a fake signed-in demo user**: that identity could call write routes unless every one gained
  another mode check, directly weakening ADR 0003.
- **Bake fixture JSON and images into the web build**: it would not exercise the deployed capture,
  comparison, R2 or Storybook-hosting behavior the demo is meant to show.
- **Create a throwaway stack on each demo deploy**: URLs and history would change on every run, and
  abandoned resources would accumulate when a run failed.

## Consequences

Public and authenticated reads have separate route handlers, with some response-shaping duplication.
The fixed names mean one account has one canonical demo stack and concurrent deploys must be
serialized. The deployment token can edit Workers, D1 and R2 in that account, while
the upload token can affect only the seeded demo project. Initial setup requires those two GitHub
secrets plus the account ID.

## Enforced by

- `src/worker/demo.ts` and `test/api.test.ts` — all public lookups derive their project scope from the environment
- `spec/features.ts` and `test/features.test.ts` — only the dedicated read routes are public
- `test/node/demo.test.mjs` — persistent config generation and parameterized project seeding
- `.github/workflows/demo.yml` — deployment credentials remain GitHub secrets and jobs are serialized
