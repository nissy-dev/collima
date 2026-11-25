# 0004. Serve uploaded Storybooks sandboxed behind capability links

- Status: Superseded by 0016
- Date: 2026-11-15

## Context

CI uploads a built Storybook, which is arbitrary HTML and JavaScript. Reviewers and the capturing
browser need to load it, and serving it from the review site's hostname would let its scripts call
the review API with a reviewer's session.

## Decision

Uploaded files are served only under `/_sb/<build>/<token>/`, where the token is an HMAC of the
build id under the deployment's signing key, and always with the CSP `sandbox` directive without `allow-same-origin`, which gives the
page an opaque origin. The link the capturing browser uses is sandboxed the same way, because a
story can read its own URL and send it anywhere.

## Alternatives

- **A separate hostname for uploads**: needs a second domain and DNS that the Deploy button cannot
  create.
- **Signed-in access to Storybooks**: the capturing browser has no session, and a sandboxed page
  cannot send the cookie anyway.

## Consequences

`localStorage` and similar APIs do not work in hosted Storybooks, so addons or stories that rely on
them may break. Anyone with a link can view that build's Storybook.

## Enforced by

- `test/api.test.ts` — both links are served with the sandbox directive and without
  `allow-same-origin`, and a wrong token gets nothing
- `test/features.test.ts` — the Storybook route serves nothing without the link
