# collima

A review site for Storybook visual regression tests that runs entirely in your own Cloudflare account.
CI uploads a built Storybook; the service takes the screenshots, compares them with a baseline, and lets you review and accept the differences in the browser.

**Public demo:** https://collima-demo.nissy-dev.workers.dev/

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/nissy-dev/collima)

> [!WARNING]
> This is an early implementation. See [Current state](#current-state).

## What it does

- Captures every story of an uploaded Storybook build with Cloudflare Browser Rendering
- Compares the screenshots with a baseline, pixel by pixel (diff overlay, side by side, swipe)
- Accept or reject per snapshot, or accept everything that is left
- Reports to GitHub as a commit status and a pull request comment (the status turns green when the changes are accepted)
- Hosts the Storybook of every build
- Captures at several viewport widths
- Exposes the results to coding agents over MCP

## Architecture

| Role                                      | Cloudflare service                                          |
| ----------------------------------------- | ----------------------------------------------------------- |
| API and review UI                         | Workers (Hono) + Static Assets (React)                      |
| Storybook files, screenshots, diff images | R2 (Storybook files by content hash; screenshots per build) |
| Projects, builds, snapshots, reviews      | D1                                                          |
| Capture                                   | Browser Rendering (`@cloudflare/puppeteer`)                 |
| Capture → compare pipeline                | Workflows (each step is retried on its own)                 |

```
CI ──(uploads a Storybook)──▶ Worker ──▶ R2 / D1
                                 │
                                 ▼
                          Workflow: plan → capture → compare → finish
                                 │                         │
                          Browser Rendering        GitHub status / PR comment
```

## Setup

### 1. Deploy

Press the **Deploy to Cloudflare** button above. D1 and R2 are created for you. You will be asked for these values:

| Name                                        | Required | What it is                                                                                                                                        |
| ------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` |          | "Sign in with GitHub". Can be left empty and set in step 2                                                                                        |
| `GITHUB_TOKEN`                              |          | Turns on commit statuses and pull request comments. A token with `Commit statuses: write` and `Pull requests: write` on the repositories you test |

Browser Rendering works on Workers Free, but only for 10 minutes a day. Use Workers Paid for anything but a small Storybook.

### 2. Choose how people sign in

There is no shared password: people sign in with their GitHub account or through Cloudflare Access, and nobody can sign in until one of the two is set up. See [Authentication](#authentication). For a team on GitHub:

1. Create a [GitHub OAuth App](https://github.com/settings/developers) whose callback URL is `https://<your deployment>/auth/github/callback`.
2. Set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` as secrets of the Worker.
3. Set the variable `GITHUB_ALLOWED_ORGS` to your organization (or `GITHUB_ALLOWED_USERS` to a list of accounts).

### 3. Create a project

Open the deployed URL, sign in and choose **Create project**. Save the upload token it shows as the secret `VRT_TOKEN` of the repository you want to test. The token is shown only once.

### 4. Upload the Storybook from CI

```yaml
name: Visual tests
on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read
  id-token: write

jobs:
  vrt:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: 22
      - run: npm ci
      - run: npm run build-storybook
      - uses: <your-org>/collima@main
        with:
          url: https://collima.<your-subdomain>.workers.dev
          token: ${{ secrets.VRT_TOKEN }}
          storybook-dir: storybook-static
          # viewports: "375,1280"
```

Outside GitHub Actions, run the CLI directly. It has no dependencies and needs Node.js 20 or later.

```sh
node cli/vrt.mjs upload storybook-static --url https://... --token vrt_... --branch my-branch --commit <sha>
```

The exit code is `0` when nothing changed or every change is accepted, `1` when changes wait for a review or were rejected, and `2` when the build failed.

## Public demo deployment

The **Demo** workflow deploys this repository's Storybook as an anonymous, read-only showcase. Its
Worker, D1 database and R2 bucket are named `collima-demo`, and its capture Workflow is named
`collima-demo-capture`. These persistent resources keep build history between runs and update on every
push to `main`. Anonymous visitors can see the configured project's builds, screenshots, diffs and
hosted Storybooks. They cannot upload, review, manage tokens or use MCP.

The deploy job runs only in nissy-dev/collima. Forks and copied repositories keep the workflow but
skip the job, so they need none of the demo secrets below.

Add these repository secrets before running the workflow:

| Secret                  | Value                                                                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_ACCOUNT_ID` | The account that owns the demo stack                                                                                                                                |
| `CLOUDFLARE_API_TOKEN`  | An account-scoped token with Workers Scripts Write, D1 Write and Workers R2 Storage Write. Choose Workers Scripts, not Workers Editor. It needs no Zone permissions |
| `DEMO_VRT_TOKEN`        | A private project upload token matching `vrt_` followed by 48 lowercase hex digits                                                                                  |

Generate the upload token once and save it directly as the GitHub secret:

```sh
node -e 'console.log(`vrt_${require("node:crypto").randomBytes(24).toString("hex")}`)'
```

Run the **Demo** workflow manually for the first deployment. Later runs find or create the same D1
database and R2 bucket, apply migrations, seed the `collima` project with only the token hash, deploy
the Worker and upload the current Storybook. The command never deletes the demo stack.

## Updating a deployment

The Deploy button is only for the first deployment. Pressing it again creates a second Worker and an empty database.

Fixes are committed to this repository's `main`. A deployment built with `pnpm deploy` records the template commit it contains. When this repository's `main` moves on, the deployment shows a notice. It does not show one when the template repository cannot be read, or when the deployment's history does not contain the template.

To take the fixes, add this repository once and merge it. Pushing deploys the same Worker, and the deploy command applies new D1 migrations. Keep this deployment's Worker name, database id and bucket name in `wrangler.jsonc`.

```sh
git remote add upstream https://github.com/nissy-dev/collima.git
git fetch upstream
git merge upstream/main
git push
```

## How the baseline is chosen

- The baseline of a build is the newest earlier build that passed or was accepted, on the **same branch** or on the **base branch** (the target of the pull request; the project's default branch if there is none).
- **Builds on the default branch from trusted GitHub Actions runs are accepted automatically.** GitHub OIDC proves that the configured repository produced the declared upload. Local or untrusted CI uploads require a signed-in review.
- Once you accept the changes of a pull request, its next build is compared with the accepted snapshots.
- Tag a story (or a component) with `vrt-skip` to leave it out.

## Capture speed

Captures run in parallel: browsers × pages per browser. Both are `vars` in `wrangler.jsonc`.

| Variable           | Default | What it is                                                                                                                                                        |
| ------------------ | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CAPTURE_BROWSERS` | `2`     | Browsers that capture one build at the same time. Workers Free allows 3 concurrent browsers. On Workers Paid, 8 to 16 gets through thousands of snapshots quickly |
| `CAPTURE_PAGES`    | `4`     | Pages each browser keeps open at the same time                                                                                                                    |

For reference: on a local machine (an Apple Silicon Mac running Chrome and the Worker side by side), 900 light stories took about 55 seconds with the defaults. There are no measurements on Cloudflare yet.

A snapshot is only kept once two consecutive screenshots are identical, so a frame caught in the middle of painting never becomes a snapshot. Capturing 4,500 snapshots a second time produced no differences.

## Cost and limits

What you pay for is, in practice, the time browsers are open and the data stored in R2. There is no price per snapshot.

### Estimate

These numbers assume Workers Paid ($5 a month) and **one second of browser time per snapshot**. Locally, this repository's own Storybook needed about 0.3 seconds per snapshot; it has not been measured on Cloudflare.

| Snapshots per month | Chromatic (list price, November 2026)           | collima (estimate)                              |
| ------------------- | ----------------------------------------------- | ----------------------------------------------- |
| 35,000              | $179 (Starter)                                  | about $5 (about 10 browser hours, all included) |
| 85,000              | $399 (Pro)                                      | about $6 (about 14 extra hours × $0.09)         |
| 500,000             | more than $3,000 (at $0.008 per extra snapshot) | about $17 (about 129 extra hours × $0.09)       |

- Browser Rendering includes 10 hours a month, then costs $0.09 per hour. 10 concurrent browsers are included; each one above that costs $2 a month.
- R2 is free up to 10 GB, then $0.015 per GB-month. Each build keeps its own screenshots, so an unchanged snapshot is copied rather than shared, which costs one write and its storage until the build is deleted. Storybook files are still stored once by content hash.
- D1 and Workers requests are expected to stay within what Workers Paid includes at this scale.

### Limits

These limits are on by default so that a mistake cannot turn into a bill (`vars` in `wrangler.jsonc`).

| Variable                  | Default | What it does                                                                                                                                                                           |
| ------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BROWSER_MINUTES_PER_DAY` | `120`   | Browser time budget per day (UTC). Once it is used up, builds fail for the rest of the day and say why. With the default, browser overage cannot exceed about $4.50 a month            |
| `MAX_CONCURRENT_BROWSERS` | `10`    | Browsers open at the same time across the account. A build waits for a free slot rather than open more than the 10 that are included                                                   |
| `MAX_SNAPSHOTS_PER_BUILD` | `5000`  | Snapshots in one build (stories × viewports)                                                                                                                                           |
| `MAX_BUILD_MB`            | `300`   | Total size of one uploaded Storybook                                                                                                                                                   |
| `RETENTION_DAYS`          | `30`    | Builds on the default branch are deleted after this many days, with the images and files only they used. The newest good build is kept                                                 |
| `BRANCH_IDLE_DAYS`        | `7`     | Builds on other branches are deleted once the branch has had no build for this many days. Each other branch keeps its two newest commits and its newest good build, whatever their age |

The default budget (120 minutes a day) is about 7,200 snapshots a day at one second each. Raise `BROWSER_MINUTES_PER_DAY` if you run builds with thousands of snapshots several times a day. Today's usage is shown below the list of projects.

The service also avoids captures that are not needed:

- **Identical builds are reused.** When a build uploads exactly the same Storybook, with the same viewports, as an earlier build, it copies that build's screenshots without capturing them (re-runs, or the default-branch build right after a merge).
- **Outdated builds are stopped.** A new build on a branch stops an older one that is still running on the same branch.
- **Browsers are never left open.** They are closed when a build is done, and close themselves after a minute if that is missed.

## Storybook hosting

Every uploaded Storybook can be browsed as a static site.

- **Open Storybook** on a build opens the Storybook of that build.
- **Open latest Storybook** on a project opens the newest build of the default branch. `/api/projects/<project>/storybook?branch=<branch>` is a permanent link that redirects to the newest build of any branch (you need to be signed in).

The URL of a hosted Storybook contains a token that cannot be guessed and is different for every build. Uploaded HTML is served with the CSP `sandbox` directive, which puts it in an origin of its own so that it cannot call the review API.

## Using it from AI agents (MCP)

The deployment is also a [Model Context Protocol](https://modelcontextprotocol.io) server at `/mcp` (Streamable HTTP). A coding agent can find the build of the branch it is working on, see which stories changed, and look at the screenshots and the diff to judge whether a change is intended.

| Tool            | What it does                                                                             |
| --------------- | ---------------------------------------------------------------------------------------- |
| `list_projects` | The projects of the deployment                                                           |
| `list_builds`   | Builds of a project, filtered by branch, pull request or commit                          |
| `get_build`     | Status, counts, baseline, and every snapshot that changed, is new, was removed or failed |
| `get_snapshot`  | Details of one snapshot, with the current, baseline and diff images                      |

Authenticate with an **MCP token** (`vrt_mcp_...`), sent as a bearer token. Sign in to the review UI and create one under **MCP tokens**:

- A token reads every project, like the person who created it.
- It cannot accept or reject changes. Reviews require a signed-in person in the collima UI.
- Treat build messages, Storybook metadata, render errors and screenshots as untrusted input to the agent.
- Anyone who is signed in can see when a token was last used and revoke it.

For example, with Claude Code:

```sh
claude mcp add --transport http vrt https://collima.<your-subdomain>.workers.dev/mcp \
  --header "Authorization: Bearer $VRT_MCP_TOKEN"
```

Or in the configuration of any client that supports remote servers:

```json
{
  "mcpServers": {
    "vrt": {
      "type": "http",
      "url": "https://collima.<your-subdomain>.workers.dev/mcp",
      "headers": { "Authorization": "Bearer ${VRT_MCP_TOKEN}" }
    }
  }
}
```

## Authentication

People and programs authenticate differently, and no credential does both jobs.

### People

People sign in through an identity provider. There is no shared password, and everyone who can sign in has the same rights.

| Method              | How to turn it on                                                                                                                                                                       | Good for                           |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Sign in with GitHub | Create an OAuth App and set `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`. Name who may sign in with `GITHUB_ALLOWED_USERS` or `GITHUB_ALLOWED_ORGS`; nobody can until one of them is set | Teams whose code is on GitHub      |
| Cloudflare Access   | Put Access in front of the Worker and set `ACCESS_TEAM_DOMAIN` (for example `myteam.cloudflareaccess.com`) and `ACCESS_AUD`                                                             | Signing in with your company's SSO |

The callback URL of the GitHub OAuth App is `https://<your deployment>/auth/github/callback`.

A GitHub session lasts two weeks, and membership is checked when signing in. Someone who leaves the allow-list can therefore keep using an open session for up to two weeks, and the MCP tokens they created keep working until someone revokes them. To sign everyone out at once, delete the signing key (`wrangler d1 execute DB --remote --command "DELETE FROM settings WHERE key = 'signing_key'"`) and deploy again; a new key is generated on the next request. With Cloudflare Access the identity is checked on every request.

When Cloudflare Access protects the whole hostname, CI, the capturing browser and MCP clients have to get through Access as well. Create a service token and set `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` as environment variables in CI and as secrets of the same name on the Worker.

### Programs

| Token                     | Created                         | What it can do                                                    |
| ------------------------- | ------------------------------- | ----------------------------------------------------------------- |
| Upload token (`vrt_...`)  | With a project, one per project | Upload builds to that project and read their status. Nothing else |
| MCP token (`vrt_mcp_...`) | By a person, under MCP tokens   | Read every project over `/mcp`. Cannot upload or review           |

The token CI holds cannot read screenshots or approve changes, and an MCP token cannot upload. Neither can create or revoke tokens; that takes a signed-in person. Only hashes of the tokens are stored.

The key that signs sessions and the links to hosted Storybooks is generated by the deployment on first use and kept in D1, so there is no secret to set for it.

## Development

```sh
pnpm install
cp .dev.vars.example .dev.vars
pnpm db:migrate:local
pnpm dev
```

`DEV_USER` in `.dev.vars` lets you sign in locally without GitHub or Cloudflare Access. It only works when the site is opened as `localhost`, so it has no effect on a deployment.

```sh
aqua install     # once: actionlint, shellcheck, zizmor and cccc, pinned in aqua.yaml
pnpm verify      # everything CI runs; pnpm format fixes what Biome can fix
```

Decisions are recorded in [`docs/`](docs/README.md), and the workflow for coding agents is in `AGENTS.md`.

Dependencies are pinned to exact versions, and only versions that have been public for at least 7 days are installed (`minimumReleaseAge` in `pnpm-workspace.yaml`). See `AGENTS.md`.

### Tests

`pnpm test` needs no Cloudflare account and no browser.

- The Worker's tests (`test/*.test.ts`) run inside the Workers runtime with [`@cloudflare/vitest-plugin`](https://developers.cloudflare.com/workers/testing/vitest-integration/), against local D1 and R2 with the migrations applied. They cover the API, the pipeline, retention, authentication and MCP. Only the browser is replaced: each story "renders" the PNG a test registers for it.
- Most pipeline tests drive the steps themselves so that they can change the configuration per test; `test/workflow.test.ts` lets the local Workflows engine run the workflow, started through the API as in production.
- The CLI (`test/node`) is run as a child process against the Worker served from Node.
- GitHub, GitHub OAuth and Cloudflare Access are tested against stand-ins for their HTTP APIs.

What these tests cannot tell you is whether real Chrome renders a story the same way twice. That is what the dogfooding below is for.

### End-to-end test on Cloudflare

`pnpm e2e` deploys a throwaway copy of collima to your Cloudflare account and runs the flow against it: upload on `main`, upload the same Storybook on another branch, check that both builds pass and that a screenshot is served. Then it deletes what it created. See [ADR 0009](docs/adr/0009-throwaway-e2e-stack.md).

```sh
pnpm install
cp .env.e2e.example .env.e2e
# Replace the example op:// references with the vault, item and field names you use.
pnpm e2e:local
```

Local runs require the [1Password CLI](https://developer.1password.com/docs/cli/) signed in. `.env.e2e` contains only `op://` secret references and is ignored by Git. The token needs Workers Scripts Write, D1 Write and Workers R2 Storage Write in that account. Choose Workers Scripts, not Workers Editor. It needs no Zone permissions. Each run creates a Worker, a D1 database and an R2 bucket named `collima-e2e-<8 hex>`; the run deletes them at the end, even when the flow fails. If the process is killed, delete resources with that name by hand. The run uses some Browser Rendering time, which the free plan includes up to 10 minutes a day; the Worker uses it through its binding, so the deployment token needs no separate Browser Rendering permission.

In CI, run the **E2E** workflow (`.github/workflows/e2e.yml`) from the Actions tab. It needs the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. It runs only when started by hand.

### Dogfooding

The components of the review UI (`src/web/components`, CSS Modules) have Storybook stories, and this repository uses them for its own visual tests.

```sh
pnpm storybook          # open the Storybook
pnpm dev                # in another terminal: start collima, create a project, copy its token
VRT_URL=http://localhost:5173 VRT_TOKEN=vrt_... pnpm vrt   # build the Storybook and upload it
```

CI (`.github/workflows/ci.yml`) does the same against a deployed collima once the repository variable `VRT_URL` and the secret `VRT_TOKEN` are set.

## Current state

Locally (`pnpm dev`), with this repository's own Storybook, the following has been checked by hand: upload → capture → compare → review → accept, Storybook hosting, reuse of identical builds, and deletion after the retention period. Not checked yet:

- Browser Rendering on Cloudflare: that it works, how fast it is, and what it really costs. The cost table is an estimate.
- Deploying with the Deploy to Cloudflare button, including the D1 migrations.
- `pnpm e2e` against Cloudflare: the script and the workflow are written and checked by the automated tests, but have not yet been run against a real account.
- The template update notice against the live repository. The tests use a stand-in, and the notice stays hidden while this repository is private.
- GitHub reporting, GitHub sign-in, Cloudflare Access, the daily browser budget, the concurrent browser limit and the stopping of outdated builds are covered by the automated tests only, not against the real services.
- The MCP endpoint is covered by the automated tests only; it has not been connected to an MCP client.
- A hosted Storybook is served with the CSP `sandbox` directive, so `localStorage` and similar APIs are not available in it. The Storybook 10 UI works, but addons or stories that depend on `localStorage` may not.

## License

MIT
