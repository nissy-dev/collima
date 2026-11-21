# 0011. Bound browser sessions capture untrusted stories in retryable batches

- Status: Accepted
- Date: 2026-11-21

## Context

Uploaded Storybooks execute arbitrary JavaScript in Browser Run. The page sandbox prevents them from
using the review site's origin, but Browser Run permits unrestricted HTTP and HTTPS requests unless a
session has guardrails. Browser sessions can also close because Chromium crashes, the connection
fails or Cloudflare evicts a session. Retrying a whole Workflow step ten times with a fixed delay
turns those expected failures into long builds and hides the Browser Run close reason.

## Decision

Every new capture session has Browser Run guardrails that allow only the hostname of the build origin.
A session is reused only by batches of that same build. Storybooks must upload every asset they need;
external scripts, images, fonts and APIs are not available while capturing.

Browser acquisition reads `puppeteer.limits()` before launch. It enforces the deployment's lower
concurrency limit and waits for Browser Run's reported acquisition delay instead of guessing with a
short exponential backoff. Local development may launch when the limits API is unavailable.

Each page lane uses its own browser context. Capture lanes settle with cleanup before a failed browser
attempt ends, so one rejected page cannot make the pipeline close a browser while sibling lanes still
use it. Browser and page cleanup runs through `finally`. Unexpected session closure remains a retry of
the idempotent capture step, but the Workflow makes three attempts with a short delay because browser
acquisition handles rate-limit waiting itself. The final error includes the story, viewport and a
close reason from `puppeteer.history()` when Browser Run reports one.

## Alternatives

- **Allow common CDNs or project-configured hosts**: this still lets untrusted JavaScript send data to
  third parties and makes captures depend on the network. Projects can upload those assets instead.
- **Launch one browser per story**: this gives process isolation but pays cold-start and acquisition
  limits for every snapshot.
- **Keep ten Workflow retries**: this masks deterministic Chromium crashes for several minutes and
  repeatedly consumes browser time.
- **Move browser ownership to a Durable Object**: this adds coordination state that the existing
  idempotent Workflow batches do not need.

## Consequences

Captures cannot load external assets. Four page lanes still share one Chromium process, but their
cookies, storage and cache are isolated. A failed browser is retried fewer times and fails faster when
the problem is deterministic. Browser Run's history can lag, so some final errors still have no close
reason; the session id remains available in the dashboard history.

## Enforced by

- `test/capture.test.ts` — guarded launch, reported acquisition waits, contexts and close reasons
- `test/pipeline.test.ts` — sibling lanes settle and close before a browser failure escapes
- `test/workflow.test.ts` — capture steps use the bounded retry policy
- `test/state-map.test.ts` — capture batches remain replayable against the build lifecycle model
- `test/node/e2e.test.mjs` — a real throwaway deployment captures the repository Storybook
