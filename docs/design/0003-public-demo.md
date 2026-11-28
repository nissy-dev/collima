# 0003. Publish one project as a read-only demo

- Status: Superseded by 0011
- Date: 2026-11-18

## Problem

Someone evaluating collima needs to see a real visual-test result before configuring authentication,
tokens and a project in their own account. The current site sends every anonymous visitor to sign in,
so a deployment cannot serve as a public product demo without granting access to its private projects
and review controls.

## Features

`spec/features.ts` adds public routes that return one configured demo project, one of that project's
builds, its images and its latest Storybook. `GET /api/me` reports whether the deployment has a public
demo. The existing signed-in project, build, image, review and token routes keep their current access.

## States

None. Anonymous visitors only read completed or in-progress state produced by the existing upload and
capture workflow.

## Not doing

The demo does not expose other projects, accept uploads without the project's upload token, allow
reviews, expose MCP, or add a demo identity that can call signed-in routes. It does not make every
collima deployment public: the operator must configure a demo project explicitly.

## Security

Anyone may call `GET /api/demo`, `GET /api/demo/builds/:id`,
`GET /api/demo/img/:buildId/:snapshotId/:kind` and `GET /api/demo/storybook`. Every build, snapshot
and image lookup must also match the configured project, so knowing another resource ID does not
expose it. Storybook content remains behind its generated view capability and the existing CSP
sandbox. The upload token remains a GitHub secret and is stored only as a hash in D1. Anonymous
callers cannot create projects, replace tokens, upload, review or use MCP.

## Limits and cost

Anonymous reads cause Worker, D1 and R2 reads but cannot open browsers, start workflows or store data.
Only CI holding the existing project upload token can trigger capture, and the limits in
`src/worker/limits.ts` continue to bound browser time, concurrent browsers, snapshots and build size.
The demo deployment uses the existing retention limits.

## Verification

- `test/api.test.ts` — anonymous access is read-only and cannot cross the configured project boundary
- `test/features.test.ts` — every demo route and its public access are recorded
- `src/web/api.test.ts` — the web client selects demo endpoints without enabling write operations
- `test/node/e2e.test.mjs` — demo deployment configuration exposes only the selected project
