# 0011. Publish several demo projects, including screenshots from Vitest

- Status: Implemented
- Date: 2026-11-28

## Problem

The public demo shows one project, a Storybook that collima captures (design 0003). Since design
0010 a project can instead review screenshots its own tests take in CI, but someone evaluating
collima cannot see that without deploying it. The demo should show both kinds side by side, with a
real Vitest browser mode suite producing the screenshots, and the same pending visual difference the
Storybook project shows.

## Features

`DEMO_PROJECT_ID` takes a comma-separated list of project ids. Rows in `spec/features.ts`, all
`public`:

- `GET /api/demo` now lists the demo projects (id, name, capture kind, build count, last status) in
  the order `DEMO_PROJECT_ID` lists them, instead of returning the builds of the only one.
- New `GET /api/demo/projects/:id`: the builds of one demo project, one page at a time.
- `GET /api/demo/builds/:id` and `GET /api/demo/img/:buildId/:snapshotId/:kind`: unchanged, scoped to
  every listed project.
- `GET /api/demo/storybook` becomes `GET /api/demo/projects/:id/storybook`: the latest Storybook of
  one demo project; 404 for an images project.
- `GET /api/demo/builds/:id/storybook`: unchanged, scoped to every listed project.

`GET /api/me` reports `demo: { enabled: true, projectIds: [...] }`. The demo's home page lists the
projects, as the signed-in projects page does, without the form or tokens; a project page and a build
page stay read-only.

This repository gains a Vitest browser mode suite (`pnpm demo:screenshots`) that renders a few of the
UI's components with the fixtures the Storybook uses and writes one PNG per component. The demo
deployment creates a second project, `collima-vitest`, of kind `images`, and uploads those PNGs
twice: on `main`, and on `demo-diff` built with `VITE_DEMO_DIFF=true`, as it does for the Storybook.

## States

None. Demo routes only read; the images project's builds go through the lifecycle of design 0010.

## Not doing

- A demo project chosen per request: only ids listed in `DEMO_PROJECT_ID` are readable.
- Running the screenshot suite in `pnpm verify` or CI. It needs a Chromium for Playwright and exists
  to feed the demo; the components it renders are already covered by the Storybook's own visual test.
- Keeping `GET /api/demo/storybook`. The demo's web client is deployed with the Worker, so no client
  calls the old route after a deploy.
- A GitHub secret for the second project's upload token: the deployment makes a new random token on
  every run and stores only its hash, so a token lives only for one deploy job.

## Security

- **Who can call what.** Anyone may call the demo routes, which only read. Every lookup takes its
  project scope from `DEMO_PROJECT_ID`: a project id in the path is used only after it is found in
  that list, and builds, snapshots and images are matched against the list in the same query. An id
  outside the list, or any id when the list is empty, answers 404. Nothing changes for signed-in
  routes, upload tokens or MCP.
- **Secrets.** The images project's token is generated in the deploy job with `randomBytes`, passed
  to the CLI through the environment, and stored as a SHA-256 hash; it is never printed. Each deploy
  replaces the hash, so a token from an earlier run stops working.
- **Untrusted input.** The list is configuration, not request data; each id is checked against the
  project id pattern and invalid entries are ignored.

## Limits and cost

Demo reads cannot open browsers, store data or start workflows. The demo deployment uploads one more
build pair per deploy, a few small PNGs bounded by the limits of design 0010; it opens no browser for
them. The screenshot suite runs only in the demo deploy job, on the GitHub runner.

## Verification

- `test/api.test.ts` — anonymous access lists only the configured projects, reads builds, images and
  Storybooks of each, and refuses ids and builds outside the list.
- `test/features.test.ts` — every demo route and its public access are recorded.
- `src/web/api.test.ts` — the web client builds the demo paths with the project id.
- `test/node/demo.test.mjs` — the deploy config lists both projects, seeds the images project with a
  fresh token hash, and uploads the Vitest screenshots on `main` and `demo-diff`.
