# 0018. Isolate several public demo projects, scoped by configuration

- Status: Accepted
- Date: 2026-11-28

## Context

ADR 0010 isolated the public demo behind `/api/demo/*`, backed only by the project named in
`DEMO_PROJECT_ID`, with every lookup in `src/worker/demo.ts` deriving its scope from `Env` and never
from the route. Design 0011 shows two projects in the demo: the Storybook and a Vitest browser mode
suite whose screenshots the demo deploy uploads to an `images` project (design 0010). Everything else
ADR 0010 decided holds: separate public handlers, a read-only web mode, a persistent fixed-name stack
deployed by a Node command from GitHub Actions.

## Decision

`DEMO_PROJECT_ID` is a comma-separated list. `demoAvailability(env)` parses it into the valid ids;
`src/worker/demo.ts` stays the only module that reads demo data, and each of its functions either
takes no project (`listDemoProjects`, builds and images found by id and matched against the whole
list in SQL) or takes an id from the route and returns nothing unless the id is in the list
(`readDemoProject`, `latestDemoBuildId`). The list is bound into each query as JSON
(`project_id IN (SELECT value FROM json_each(?))`), so a build of a project outside it is never
selected.

The demo web app gets the list from `GET /api/me` and serves `/` as a read-only project list, then
the existing read-only project and build pages; `projectPath` and `storybookPath` take the project id
in demo mode too.

The demo deploy seeds the `images` project `collima-vitest` with the hash of a token it generates on
each run, runs `pnpm demo:screenshots` (Vitest browser mode with Playwright, configured in
`vitest.screenshots.config.ts`, outside the default test projects) for `main` and for `demo-diff`,
and uploads each folder with `vrt upload-images`.

## Alternatives

- **A second demo deployment for the Vitest project**: a second D1, R2 and Worker to keep in step,
  and two URLs to explain.
- **Keep one demo project and make it an images project**: the Storybook capture, the part most
  visitors come for, would disappear from the demo.
- **Take the project id from the route and check it in each handler**: a handler that forgot the
  check would expose any project; keeping the check inside `demo.ts` keeps one place to review.
- **Screenshots from Playwright driving the Storybook, without Vitest**: no new dependency, but it
  would not show what a Vitest user's setup looks like, which is the point of the sample.

## Consequences

- The demo routes change shape (`GET /api/demo` lists projects, the latest Storybook moves under the
  project). The web client ships with the Worker, so nothing else calls them.
- `@vitest/browser-playwright` becomes a dev dependency, pinned to the version that matches `vitest`.
  The demo deploy job installs Chromium for Playwright.
- The images project's token changes on every deploy; a run that overlaps another would fail its
  uploads, which the workflow's concurrency group already prevents.

## Enforced by

- `src/worker/demo.ts` and `test/api.test.ts` — demo lookups are scoped to the configured list, and
  ids or builds outside it answer 404
- `spec/features.ts` and `test/features.test.ts` — only the dedicated read routes are public
- `test/node/demo.test.mjs` — the deploy config lists both projects, seeds a fresh token hash, and
  uploads the Vitest screenshots on both branches
- `.github/workflows/demo.yml` — deployment credentials remain GitHub secrets and jobs are serialized
