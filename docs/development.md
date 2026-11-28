# Develop collima

How to run, test and dogfood collima, and how the public demo is deployed. Decisions are recorded in
[the decision records](README.md), and the workflow for coding agents is in `AGENTS.md`.

## Run it locally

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

Dependencies are pinned to exact versions, and only versions that have been public for at least 7 days are installed (`minimumReleaseAge` in `pnpm-workspace.yaml`). See `AGENTS.md`.

## Tests

`pnpm test` needs no Cloudflare account and no browser. It runs four kinds of tests, the projects of `vitest.config.ts`, which `pnpm test:<project>` runs alone and CI runs as parallel jobs:

| project  | what it checks                                                                                    | where it runs |
| -------- | ------------------------------------------------------------------------------------------------- | ------------- |
| `model`  | The state models in `spec/` keep their invariants (the design, without code)                      | Node          |
| `replay` | Every transition of those models, replayed against the Worker, gives the state the model predicts | workerd       |
| `worker` | The Worker's routes, pipeline, retention, authentication, MCP and modules                         | workerd       |
| `node`   | The web UI's logic, the CLI, the deploy and e2e scripts, and the repository's files               | Node          |

- The Worker's tests (`test/*.test.ts`) run inside the Workers runtime with [`@cloudflare/vitest-plugin`](https://developers.cloudflare.com/workers/testing/vitest-integration/), against local D1 and R2 with the migrations applied. They cover the API, the pipeline, retention, authentication and MCP. Only the browser is replaced: each story "renders" the PNG a test registers for it.
- Most pipeline tests drive the steps themselves so that they can change the configuration per test; `test/workflow.test.ts` lets the local Workflows engine run the workflow, started through the API as in production.
- The CLI (`test/node`) is run as a child process against the Worker served from Node.
- GitHub, GitHub OAuth and Cloudflare Access are tested against stand-ins for their HTTP APIs.

What these tests cannot tell you is whether real Chrome renders a story the same way twice. That is what the dogfooding below is for.

## End-to-end test on Cloudflare

`pnpm e2e` deploys a throwaway copy of collima to your Cloudflare account and runs the flow against it: upload on `main`, upload the same Storybook on another branch, check that both builds pass and that a screenshot is served. Then it deletes what it created. See [ADR 0009](adr/0009-throwaway-e2e-stack.md).

```sh
pnpm install
cp .env.e2e.example .env.e2e
# Replace the example op:// references with the vault, item and field names you use.
pnpm e2e:local
```

Local runs require the [1Password CLI](https://developer.1password.com/docs/cli/) signed in. `.env.e2e` contains only `op://` secret references and is ignored by Git. The token needs Workers Scripts Write, D1 Write and Workers R2 Storage Write in that account. Choose Workers Scripts, not Workers Editor. It needs no Zone permissions. Each run creates a Worker, a D1 database and an R2 bucket named `collima-e2e-<8 hex>`; the run deletes them at the end, even when the flow fails. If the process is killed, delete resources with that name by hand. The run uses some Browser Rendering time, which the free plan includes up to 10 minutes a day; the Worker uses it through its binding, so the deployment token needs no separate Browser Rendering permission.

In CI, run the **E2E** workflow (`.github/workflows/e2e.yml`) from the Actions tab. It needs the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. It runs only when started by hand.

## Dogfooding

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

## Public demo deployment

The **Demo** workflow deploys an anonymous, read-only showcase with two projects: `collima`, this
repository's Storybook captured by collima, and `collima-vitest`, the screenshots that a Vitest browser
mode suite takes of the UI's components (`pnpm demo:screenshots`, configured in
`vitest.screenshots.config.ts`, writing PNG files to `demo-screenshots/`). Its Worker, D1 database and R2
bucket are named `collima-demo`, and its capture Workflow is named `collima-demo-capture`. These
persistent resources keep build history between runs and update on every push to `main`. Anonymous
visitors can see the configured projects' builds, screenshots, diffs and hosted Storybooks. They cannot
upload, review, manage tokens or use MCP.

To take the Vitest screenshots locally, install Chromium for Playwright once
(`pnpm exec playwright install chromium`) and run `pnpm demo:screenshots`; add `VITE_DEMO_DIFF=true` for
the version with visual changes.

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
the Worker and upload the current Storybook. They also seed `collima-vitest` with the hash of a token
made for that run alone, take the Vitest screenshots and upload them, so it needs no secret. Each project
gets a `main` build and a `demo-diff` build with visual changes. The command never deletes the demo
stack.
