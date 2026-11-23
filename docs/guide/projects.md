# Create a project and upload from CI

A project holds the screenshots of one Storybook. Each project has its own upload token, which CI uses
to send builds.

## Create a project

1. Open your deployment and sign in.
2. Under **Projects**, fill in the form (or choose **New project** when there are projects already):
   - **Project ID**: lowercase letters, digits and hyphens, for example `design-system`. It appears in
     URLs and cannot be changed.
   - **GitHub repository** (optional): `owner/name`. Commit statuses and pull request comments go to
     this repository.
   - **Default branch**: the branch whose builds become the baseline, usually `main`. Its builds are
     accepted automatically, except builds of a pull request.
3. Choose **Create project**. The page shows the upload token and the workflow steps to add.

The upload token is shown only once. Save it as the secret `VRT_TOKEN` of the repository you want to
test. Whoever has it can upload builds, including default-branch builds that become the baseline, so
keep it out of logs and code. If it is lost or leaked, open the project and choose **Replace upload token**: the old token
stops working at once, so update the secret before the next CI run.

## Upload the Storybook from GitHub Actions

Add a job that builds your Storybook and uploads it with the collima action. Use your own copy of the
repository (the one you deployed from) in `uses:`.

```yaml
name: Visual tests
on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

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

| Input                  | Default            | What it is                                                                               |
| ---------------------- | ------------------ | ---------------------------------------------------------------------------------------- |
| `url`                  |                    | URL of your deployment                                                                   |
| `token`                |                    | The project's upload token                                                               |
| `storybook-dir`        | `storybook-static` | Directory of the built Storybook                                                         |
| `viewports`            | `1280`             | Comma-separated widths in px. Every story is captured once per width                     |
| `exit-zero-on-changes` | `true`             | Do not fail the job when changes wait for a review. The commit status still reports them |

Builds of the push to the default branch are accepted automatically and become the baseline; see
[how the baseline is chosen](reviewing.md#how-the-baseline-is-chosen).

## Upload from anywhere else

Outside GitHub Actions, run the CLI directly. It has no dependencies and needs Node.js 20 or later.

```sh
node cli/vrt.mjs upload storybook-static --url https://... --token vrt_... --branch my-branch --commit <sha>
```

Run `node cli/vrt.mjs --help` for every option. Behind Cloudflare Access, set `CF_ACCESS_CLIENT_ID`
and `CF_ACCESS_CLIENT_SECRET` (a service token).

The exit code is `0` when nothing changed or every change is accepted, `1` when changes wait for a
review or were rejected, and `2` when the build failed.

## Leave stories out

Tag a story (or a component) with `vrt-skip` to leave it out of the visual tests.

Next, [review the changes](reviewing.md).
