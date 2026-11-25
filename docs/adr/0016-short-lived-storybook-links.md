# 0016. Serve uploaded Storybooks sandboxed behind short-lived links

- Status: Accepted
- Date: 2026-11-25

## Context

CI uploads a built Storybook, which is arbitrary HTML and JavaScript. Reviewers and the capturing
browser need to load it, and serving it from the review site's hostname would let its scripts call
the review API with a reviewer's session. A sandboxed page cannot send cookies, so the link itself
has to grant access.

ADR 0004 used one link per build and purpose that never expired. A link pasted somewhere or kept in
a history opened that build's Storybook until the build was deleted. The capturing browser used the
same path as people, so a deployment behind Cloudflare Access had to send a service token from the
browser, which also reached the untrusted page's requests.

## Decision

Uploaded files are served only with the CSP `sandbox` directive without `allow-same-origin`, under
two paths:

- `/_sb/<build>/<expiry>-<signature>/`, for people. The signature is an HMAC of the build and the
  expiry under the deployment's signing key. The link expires 24 to 25 hours after it is made (the
  expiry is rounded up to the hour, so links made within an hour are equal and stay cached). The UI
  links to `/api/builds/<build>/storybook`, which redirects to a new link, so a page left open
  keeps working; MCP returns a new link with each answer. Behind Access, this path stays behind Access.
- `/_capture/<build>/<signature>/`, for the capturing browser. The signature is an HMAC of the build
  and a random key stored on the build when it starts capturing. A trigger clears the key whenever
  the build leaves `capturing`, by any path, so the link works only during that capture and never
  again. Behind Access, this path is excluded from Access, and the browser sends no service token.

## Alternatives

- **A separate hostname for uploads**: needs a second domain and DNS that the Deploy button cannot
  create.
- **Signed-in access to Storybooks**: the capturing browser has no session, and a sandboxed page
  cannot send the cookie anyway.
- **Keep the capture link on `/_sb/` and send the Access service token from the browser**: the token
  goes with every request of the untrusted page, and the extra headers may make the browser send
  CORS preflights that Access refuses.
- **Check only that the build is capturing**: a build that is captured again would revive an old
  link; a key per capture does not.

## Consequences

A link to a Storybook stops working after a day; **Open Storybook** in collima always gives a new
one. A capture link that leaks, for example through a story that sends its own URL away, is
useless once the capture ends. Serving a capture file reads the build's row from D1. Deployments
behind Access must exclude `/_capture/*` from Access (see `docs/guide/authentication.md`).

## Enforced by

- `test/units.test.ts` — the view link is signed per build, expiry and signing key; the capture
  link per build and capture key
- `test/api.test.ts` — both paths are sandboxed; the capture link opens during the capture and not
  after; the key is cleared whenever a build leaves `capturing`; an expired view link is refused
- `test/state-map.test.ts` — on every transition of the build model, a build has a capture key
  exactly while it is capturing
- `test/features.test.ts` — neither path serves anything without the link
- `test/node/routing.test.mjs` — both paths reach the Worker rather than the single-page app
