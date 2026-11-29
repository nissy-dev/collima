# Create a project and upload from CI

A project holds the screenshots of one Storybook, which collima captures, or the screenshots that one
test suite takes in CI, such as Vitest browser mode (`toMatchScreenshot`) or Playwright
(`toHaveScreenshot`). Each project has its own upload token, which CI uses to send builds.

## Create a project

1. Open your deployment and sign in.
2. Under **Projects**, fill in the form (or choose **New project** when there are projects already):
   - **Project ID**: lowercase letters, digits and hyphens, for example `design-system`. It appears in
     URLs and cannot be changed.
   - **GitHub repository** (optional): `owner/name`. Commit statuses and pull request comments go to
     this repository.
   - **Default branch**: the branch whose builds become the baseline, usually `main`. Its builds are
     accepted automatically, except builds of a pull request.
   - **Screenshots from**: **Storybook** when CI uploads a built Storybook and collima captures every
     story, or **CI** when your tests write PNG files and CI uploads them. It cannot be changed later:
     screenshots from Browser Rendering and from your CI runner differ in fonts and anti-aliasing, so
     one baseline cannot hold both. To use both, create two projects.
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

| Input                  | Default            | What it is                                                                                |
| ---------------------- | ------------------ | ----------------------------------------------------------------------------------------- |
| `url`                  |                    | URL of your deployment                                                                    |
| `token`                |                    | The project's upload token                                                                |
| `storybook-dir`        | `storybook-static` | Directory of the built Storybook                                                          |
| `images-dir`           |                    | Directory of PNG screenshots, for a project that takes them in CI. Replaces the Storybook |
| `viewports`            | `1280`             | Comma-separated widths in px. Every story is captured once per width                      |
| `exit-zero-on-changes` | `true`             | Do not fail the job when changes wait for a review. The commit status still reports them  |
| `branch`               | detected           | Branch being tested, for events the CLI cannot read it from                               |
| `commit`               | detected           | Commit being tested                                                                       |
| `pr`                   | detected           | Pull request number                                                                       |
| `base-branch`          | detected           | Branch to take baselines from                                                             |

Builds of the push to the default branch are accepted automatically and become the baseline; see
[how the baseline is chosen](reviewing.md#how-the-baseline-is-chosen).

A symbolic link in the directory is followed only to a file or folder inside the directory. A link to
anything else is skipped with a warning, so that a directory built from a pull request cannot make
the upload send other files of the runner. Copy such files into the directory instead (`cp -L`).

The CLI reads the branch, commit and pull request of `push`, `pull_request`, `pull_request_target`,
`merge_group`, `workflow_dispatch` and `schedule` events, and of a `workflow_run` triggered by one of them.
A merge queue build takes its pull request from the queue branch, so it is compared with the changes
accepted on that pull request.

On any other event, or on a `workflow_run` of a pull request from a fork (GitHub does not say which pull
request it was), pass `--branch`, `--commit` and `--pr` (the action's `branch`, `commit` and `pr`
inputs): those events run on the default branch, and uploading them as it would make the pull request the
baseline.

## Upload screenshots taken in CI

For a project created with **Screenshots from: CI**, run the tests that write your screenshots, then
pass their folder to the action as `images-dir`:

```yaml
- run: npx vitest run
- uses: <your-org>/collima@main
  with:
    url: https://collima.<your-subdomain>.workers.dev
    token: ${{ secrets.VRT_TOKEN }}
    images-dir: screenshots
```

- Every `.png` under the folder is uploaded; other files are skipped. A screenshot is named by its path
  without `.png`: `checkout/payment-form.png` is the snapshot `payment-form` under `checkout`, and is
  compared with the snapshot of the same name in the baseline.
- Only images the project does not have yet are sent, so an unchanged screenshot costs no upload.
- Screenshots must be 8-bit PNGs (RGB, RGBA or grey, not palette or interlaced), at most
  `MAX_IMAGE_MB` each, which is what Vitest and Playwright write. Others are refused with the reason.
- `viewports` does not apply: your tests choose the size, which the review page shows.
- Pin the runner image and the browser version your tests use. collima compares pixels and cannot tell a
  font that changed with the runner from a change to your UI.
- Your tests should not fail on a screenshot that differs from the one in git, or should not compare at
  all, so that collima's review decides.

## Upload from anywhere else

Outside GitHub Actions, run the CLI directly. It has no dependencies and needs Node.js 20 or later.

```sh
node cli/vrt.mjs upload storybook-static --url https://... --token vrt_... --branch my-branch --commit <sha>
node cli/vrt.mjs upload-images screenshots --url https://... --token vrt_... --branch my-branch --commit <sha>
```

Without `--branch`, the CLI takes the branch that git has checked out. CI services that check out a
commit rather than a branch (GitLab CI and Jenkins by default) have none, so pass `--branch` there, and
`--pr` for a merge or pull request.

Run `node cli/vrt.mjs --help` for every option. Behind Cloudflare Access, set `CF_ACCESS_CLIENT_ID`
and `CF_ACCESS_CLIENT_SECRET` (a service token).

The exit code is `0` when nothing changed or every change is accepted, `1` when changes wait for a
review or were rejected, and `2` when the build failed. A build that a newer build of the same branch
stopped exits like one with changes to review (`1`, or `0` with `--exit-zero-on-changes`): the newer
build reports the result, but it may be of an older commit run again.

## Leave stories out

Tag a story (or a component) with `vrt-skip` to leave it out of the visual tests.

Next, [review the changes](reviewing.md).
