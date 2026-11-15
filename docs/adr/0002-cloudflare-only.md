# 0002. Run entirely in the user's Cloudflare account

- Status: Accepted
- Date: 2026-11-15

## Context

Storybooks and screenshots of unreleased UI are confidential. Teams want visual tests without
sending them to a third-party service, and without running servers.

## Decision

One Worker deployed with the Deploy to Cloudflare button: Hono for the API, Static Assets for the
React UI, R2 for files (deduplicated by content hash), D1 for metadata, Browser Rendering for
capture and Workflows for the capture and compare pipeline. Nothing else is required.

## Alternatives

- **A hosted SaaS**: the data leaves the user's account.
- **Containers or a VM with Playwright**: servers to run and patch, and a bill while idle.

## Consequences

Costs scale with use and are bounded by the limits in `src/worker/limits.ts`. The service is bound to
Cloudflare's runtime limits (request size, CPU time, D1 statement limits), which shape the upload
protocol and the pipeline. Browser Rendering on Cloudflare has not been tried yet.

## Enforced by

- `wrangler.jsonc` — the only bindings are D1, R2, Browser Rendering and Workflows
- `vitest.config.ts` — the Worker's tests run in the Workers runtime with those bindings
- `test/units.test.ts` — the limits and their defaults
