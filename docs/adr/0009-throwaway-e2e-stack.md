# 0009. Test the deployed Worker end to end on a throwaway stack that the test deletes

- Status: Accepted
- Date: 2026-11-17

## Context

The unit tests run the Worker in workerd with fake bindings, and nothing runs the flow the way a
deployment does: `wrangler deploy` of the built config, D1 migrations on a new database, R2, the
Workflow, Browser Rendering, and the real `cli/vrt.mjs` uploading to the deployed URL. A regression in
any of those reaches a user first. Browser Rendering only exists on Cloudflare, so a local run of
`wrangler dev` cannot stand in for it.

The end-to-end test has to sign in to the deployed site. A new deployment has no sign-in method
configured (GitHub and Cloudflare Access are off), and a test must not add a sign-in path to the product.

## Decision

`pnpm e2e` (`scripts/e2e/run.mjs`) creates a stack named `collima-e2e-<8 hex>`: a D1 database, an R2
bucket, a Worker and a Workflow named `collima-e2e-<8 hex>-capture`. It builds the app and the
Storybook, applies the migrations and deploys the built config with the names replaced
(`scripts/e2e/config.mjs`). It writes a random signing key into that database's `settings` table,
signs a `vrt_session` cookie with it (`scripts/e2e/session.mjs`), and then:

1. creates a project through `POST /api/projects`,
2. uploads the Storybook with `cli/vrt.mjs` on `main`, then on another branch with the same content,
   and requires exit code 0 both times,
3. checks that both builds passed, and that a screenshot returns a PNG.

The teardown runs in a `finally`: it deletes the Worker, the database and the bucket (emptying the
bucket page by page first). It deletes only names that match `collima-e2e-<8 hex>`. Teardown errors
are printed with the names that remain.

Locally, `pnpm e2e:local` uses the 1Password CLI to inject `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` from the `op://` references in the ignored `.env.e2e` file. The committed
`.env.e2e.example` contains no credentials. In CI, `.github/workflows/e2e.yml` runs `pnpm e2e` on
`workflow_dispatch` with those values from repository secrets.

## Alternatives

- **Enable a test sign-in on the deployment:** rejected. It would add a login path to the product that
  only the test uses, and the test would still need a way to set up the deployment.
- **Sign in through GitHub in the test:** rejected. It needs an OAuth app and a browser login per run,
  and the flow would depend on GitHub's page.
- **Run the Worker locally with `wrangler dev`:** rejected. Browser Rendering runs only on Cloudflare,
  so the capture step would not be tested.
- **A shared staging deployment:** rejected. Its state accumulates between runs, so a failure depends on
  earlier runs, and it costs the same while idle.

## Consequences

Each run creates and deletes real Cloudflare resources and uses Browser Rendering time. The free plan
includes 10 minutes a day, and the run captures two builds of a few stories. The token needs to edit
Workers, D1 and R2 in the account, and the run writes to a database it created. Browser Rendering is
used by the deployed Worker's binding and requires no separate API token permission.

Local runs require the 1Password CLI and an `.env.e2e` file containing valid secret references.

If the process is killed before the teardown runs, resources named `collima-e2e-*` can remain. They
are safe to delete by hand, and their names show which run made them. Workflow instances of a deleted
Worker are not removed by this script.

The forged cookie is accepted only by a deployment that has this run's key, which exists only in the
throwaway database. The test does not prove the GitHub or Access sign-in flows; those keep their own
unit tests.

## Enforced by

- `test/node/e2e.test.mjs` — the names, the config transform (no schedule, no sign-in, this run's
  database, bucket and Workflow), local 1Password invocation, the cookie signature as the Worker
  checks it, the Cloudflare client's requests and error text (no token), and the teardown order
- `test/e2e-session.test.ts` — the Worker accepts a cookie signed with its signing key and refuses another key
- `.github/workflows/e2e.yml` — `pnpm lint:actions` (actionlint and zizmor) checks the workflow
- `pnpm e2e` — the full run against Cloudflare; it needs credentials and is not run by `pnpm verify`
