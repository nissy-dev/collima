# collima

**Visual regression testing for Storybook that costs a few dollars a month, runs in your own Cloudflare
account, and works with your coding agents over MCP.**

CI uploads your built Storybook. collima screenshots every story in a real browser, compares each one
with the baseline, and shows what changed so that you can accept or reject it, and reports the result
on the pull request.

- **Pay for browser time, not per snapshot.** About $5 a month for 35,000 snapshots and about $17 for
  500,000, on Workers Paid ([estimate](docs/guide/cost-and-limits.md)). Daily budgets keep a mistake
  from turning into a bill.
- **Built for AI agents.** The deployment is an MCP server: Claude Code and other agents can find the
  build of their branch, see which stories changed and look at the screenshots and diffs themselves
  ([MCP](docs/guide/mcp.md)).
- **Yours to run.** Deploy with one button. Screenshots, Storybooks and reviews stay in your own R2
  and D1, with no third-party service in between.

https://github.com/user-attachments/assets/c4ee111a-e0d4-4a2a-bf8c-5480d4986cc8

**Public demo:** https://collima-demo.nissy-dev.workers.dev/

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/nissy-dev/collima)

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

## Getting started

1. **Deploy** with the button above, and choose how people sign in. See [Set up a deployment](docs/guide/setup.md).
2. **Create a project** in the deployed site and save its upload token as the secret `VRT_TOKEN`. See [Create a project and upload from CI](docs/guide/projects.md).
3. **Upload from CI** with the collima action after building your Storybook:

   ```yaml
   - run: npm run build-storybook
   - uses: <your-org>/collima@main
     with:
       url: https://collima.<your-subdomain>.workers.dev
       token: ${{ secrets.VRT_TOKEN }}
   ```

4. **Review** the changes in the browser and accept or reject them. See [Review changes](docs/guide/reviewing.md).

## Documentation

The [user guide](docs/guide/README.md) covers everything a team needs to run collima:

- [Set up a deployment](docs/guide/setup.md), including how to take updates
- [Create a project and upload from CI](docs/guide/projects.md)
- [Review changes](docs/guide/reviewing.md), how the baseline is chosen, and Storybook hosting
- [Use it from AI agents (MCP)](docs/guide/mcp.md)
- [Authentication](docs/guide/authentication.md)
- [Cost and limits](docs/guide/cost-and-limits.md), including capture speed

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

CI (`.github/workflows/ci.yml`) does the same on pull requests from this repository, against the public demo with the secret `DEMO_VRT_TOKEN`. On `main`, the **Demo** workflow uploads the Storybook after it deploys.

`pnpm video` records the walkthrough video at the top of this README against a fresh local deployment: it
creates a project, uploads this Storybook on `main` as the baseline, uploads a changed one as a pull request and
reviews it. It needs `DEV_USER` in `.dev.vars`, Chromium for Playwright
(`pnpm exec playwright install chromium`) and `ffmpeg`. Run `pnpm video --help` for the options.

## License

MIT
