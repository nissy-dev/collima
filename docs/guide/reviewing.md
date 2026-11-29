# Review changes

Every upload becomes a build. collima captures each story, compares it with the baseline, and waits
for a person to review what changed.

## Find a build

Open a project to see its builds, newest first.

- **Search** by branch, commit message, the start of a commit SHA, or a build or pull request number
  (`12` or `#12`).
- **Filter** by status, for example **Needs review**.
- **Show older builds** loads the next page.

The search and the status filter are kept in the URL, so you can share a link to them.

| Status                          | Meaning                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------- |
| Uploading, Capturing, Comparing | The build is still running                                                      |
| No changes                      | Every snapshot matches the baseline                                             |
| Needs review                    | Some snapshots changed or are new and nobody has reviewed them                  |
| Outdated                        | It needed a review, but its branch has a newer build, which is reviewed instead |
| Accepted                        | Every change was accepted                                                       |
| Rejected                        | At least one change was rejected                                                |
| Failed                          | The build could not finish or a story failed to render; the build page says why |

## Look at a build

The build page lists its snapshots by status: **To review**, **Changed**, **New**, **Removed**,
**Errors** and **Unchanged**. Within each tab, snapshots are grouped by story title; select a title to
fold or unfold its group. Search narrows the list by story title, story name or story id, and is kept
in the URL as well.

**Open Storybook** opens the Storybook of this build.

## Compare screenshots

Select a snapshot to open it. Three views show the difference with the baseline:

- **Highlight**: this build, with the pixels that differ highlighted.
- **Side by side**: the baseline and this build next to each other.
- **Swipe**: drag across the image to move between the baseline and this build.

| Key     | Action                         |
| ------- | ------------------------------ |
| ← / →   | Previous or next snapshot      |
| A       | Accept                         |
| R       | Reject                         |
| 1, 2, 3 | Highlight, Side by side, Swipe |
| Esc     | Close                          |

## Accept or reject

Accept a change when it is intended, and reject it when it is a regression. A build becomes
**Rejected** as soon as one change is rejected, and **Accepted** once every change is accepted.
**Accept all remaining** accepts every change nobody has reviewed yet. When there is more than one it
asks first: there is no action that takes them all back. A review can be changed later:
open the snapshot and choose the other action, or choose the same action again to undo it.

Only the newest build of a branch can be reviewed. Once CI uploads the next commit, the older build
links to the newer one and its reviews can no longer be changed.

When the project has a GitHub repository and the deployment has `GITHUB_TOKEN`, collima reports the
result as a commit status and a pull request comment. The status turns green once the changes are
accepted.

## How the baseline is chosen

- The baseline of a build is the newest earlier build that passed or was accepted, on the **same
  branch** or on the **base branch** (the target of the pull request; the project's default branch if
  there is none). A pull request from a branch named like the default branch (a fork's `main`) is not the
  default branch: only its own builds use it as a baseline.
- A build of a pull request also uses that pull request's builds on other branches, such as its merge
  queue build. When neither the branch nor the base branch has a good build (a pull request stacked on
  one still waiting for review), the default branch's newest good build is the baseline.
- Pull requests from different forks can share a branch name (`patch-1`). A pull request build never
  uses another pull request's build on its own branch as a baseline, and the two do not stop each other.
- **Builds on the default branch are accepted automatically**, like the merged code they come from.
  A pull request build is never accepted automatically, even when its branch is the default branch.
- Once you accept the changes of a pull request, its next build is compared with the accepted
  snapshots.

## Storybook hosting

Every uploaded Storybook can be browsed as a static site.

- **Open Storybook** on a build opens the Storybook of that build.
- **Open latest Storybook** on a project opens the newest build of the default branch.
  `/api/projects/<project>/storybook?branch=<branch>` is a permanent link that redirects to the newest
  build of any branch (you need to be signed in).

The URL of a hosted Storybook contains a token that cannot be guessed and is different for every
build. Uploaded HTML is served with the CSP `sandbox` directive, which puts it in an origin of its own
so that it cannot call the review API. For the same reason `localStorage` and similar APIs are not
available in it; addons or stories that depend on them may not work.
