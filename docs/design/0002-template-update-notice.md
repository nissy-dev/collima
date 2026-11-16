# 0002. Tell a deployment when the template has a newer commit

- Status: Implemented
- Date: 2026-11-16

## Problem

Someone deploys collima from the template and keeps using that deployment. Fixes land on the
template's `main` afterwards. This repository cannot open a pull request on their repository or
deploy into their Cloudflare account, so the running site is the place that can tell them a fix
is waiting.

## Features

`spec/features.ts` changes the existing public row `GET /api/me`. The response gains
`updateAvailable`. It stays public: the same callers as today, and no new route.

## States

None.

## Not doing

- Opening a pull request on a deployment's repository, pushing to it, or deploying into its
  Cloudflare account.
- Applying the update from the notice. The owner merges the template and pushes; the push deploys.
- A notice when the deployed commit does not contain the template's history, or when the template
  commit was not recorded, or when GitHub does not return a commit id. The notice stays hidden.
- Listing the commits they would receive.

## Security

`GET /api/me` stays public. The Worker fetches one fixed GitHub URL and uses the body only when it
is a 40-character commit id. The notice text and the link are fixed in the UI. A caller learns
whether this deployment is behind the public template, and nothing about its projects, tokens or
screenshots. The fetch sends no credential.

## Limits and cost

The check stores nothing and starts no browser or workflow. A caller of `GET /api/me` causes at
most one GitHub read per isolate while the cached answer is fresh (one hour after a commit id,
five minutes after a failure). That bound is the cache in `src/worker/template-update.ts`.

## Verification

- `test/template-update.test.ts` — the notice is hidden without a recorded commit, hidden when the
  template is unchanged, shown when the template has moved, and a second request does not fetch again
- `test/node/template-revision.test.mjs` — deploy records the template commit the deployment contains
