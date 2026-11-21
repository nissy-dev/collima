---

name: collima-verify
description: Proves a collima change works - first with every deterministic check (pnpm verify: Biome, comments, actionlint/zizmor, cccc complexity, types, tests, models, build, audit), then by driving the running app locally and capturing evidence. Use before calling a change done.
---

# Verify

"It compiles" and "the tests I wrote pass" are not evidence that the feature works.

## 1. Deterministic checks

```sh
aqua install        # once: actionlint, shellcheck, zizmor, cccc at pinned versions
pnpm verify         # lint, comments, actions, complexity, types, tests, build, audit
```

Every failure is fixed at its cause. Never lower a limit, add an exclusion or skip a test to pass;
if a check is wrong, change it in its own commit and say why.

Then confirm the change is covered, not just passing:

- New route or MCP tool: its row is in `spec/features.ts`, and `test/features.test.ts` lists a
  "refuses ..." case for every caller not allowed.
- New state or step: the model changed and `test/state-map.test.ts` replays it (`collima-model-check`).
- Each path under "Verification" in the design doc exists and fails if the feature is removed. Try
  it: revert the core line, run the test, see it fail, restore.

## 2. Drive the real app

```sh
cp -n .dev.vars.example .dev.vars   # DEV_USER=dev
pnpm db:migrate:local
pnpm dev                            # http://localhost:5173
```

- Sign in: `curl -c /tmp/vrt.jar -X POST http://localhost:5173/api/auth/dev`.
- Create a project and keep its upload token:
  `curl -b /tmp/vrt.jar -H 'content-type: application/json' -d '{"id":"demo"}' http://localhost:5173/api/projects`.
- Upload this repository's Storybook:
  `VRT_URL=http://localhost:5173 VRT_TOKEN=<token> pnpm vrt`.
- Drive the feature through the same interface its users have (UI in a browser, the API with
  `curl`, `/mcp` with an MCP token), and capture evidence: the HTTP responses, a screenshot, the
  rows (`pnpm wrangler d1 execute DB --local --command "SELECT ..."`).

Browser Rendering does not run locally the same way as on Cloudflare; say so when the change
depends on it. Stop the dev server when done.

## Report

List each check with its result, the evidence from the running app, and what could not be
verified and why.
