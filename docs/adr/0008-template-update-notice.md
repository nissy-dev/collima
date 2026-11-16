# 0008. Record the template commit at deploy and compare it when the UI is opened

- Status: Accepted
- Date: 2026-11-16

## Context

A deployment created from the template has its own Worker, database and git history. The template's
later commits are not in that deployment until someone merges them and pushes. The running Worker
can read the public template repository. It cannot see the deployment's git history except for what
the deploy recorded.

## Decision

`pnpm deploy` runs `scripts/template-revision.mjs`, which fetches `main` of
`https://github.com/nissy-dev/collima.git` and records `git merge-base` of that tip and `HEAD`.
The deploy passes it as the `TEMPLATE_REVISION` var. An empty result (the fetch failed, or the
histories have no common commit) leaves the var empty.

`GET /api/me` calls `templateUpdateAvailable` in `src/worker/template-update.ts`. When the recorded
value is a commit id, the Worker reads the current template `main` from
`https://api.github.com/repos/nissy-dev/collima/commits/main` accepting the GitHub response that is only the commit id. A different commit id sets `updateAvailable`. The UI then shows a
fixed notice. The answer is reused for one hour, or for five minutes when GitHub returns nothing
usable.

## Alternatives

- **Compare the deployment's own commit id with template `main`:** after a merge, the deployment's
  commit is a merge commit, so the ids differ even though the fix is present and the notice would
  stay forever.
- **Ask GitHub to compare the two repositories:** the deployment's commits are not in the template
  repository, so the compare does not resolve.
- **Check on the daily retention cron and store the answer in D1:** the notice would wait for the
  cron, and the cron's schedule is about deleting data.

## Consequences

The notice appears only for deployments made with `pnpm deploy` while the template repository is
reachable, and only when their history contains the template. A deployment that is behind learns
about a fix on the next request after the cache expires, not at the moment the fix is pushed. While
the template repository is private, GitHub returns no commit id and the notice stays hidden.

## Enforced by

- `test/node/template-revision.test.mjs` — the recorded commit is the template commit contained in
  `HEAD`, and is empty when the histories do not meet
- `test/template-update.test.ts` — `GET /api/me` reports `updateAvailable` from that commit and the
  cached GitHub answer
