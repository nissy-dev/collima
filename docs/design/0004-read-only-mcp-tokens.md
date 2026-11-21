# 0004. Keep MCP tokens read-only

- Status: Implemented
- Date: 2026-11-21

## Problem

Coding agents can read attacker-controlled CI metadata and Storybook content through MCP. If the same MCP token can review changes, injected instructions in that data or in rendered images can cause an agent to accept a change and make it the baseline without an independent human review.

## Features

The `POST /mcp` row in `spec/features.ts` remains available to MCP tokens, but it now permits only reading builds and screenshots. It no longer performs the review model step.

## States

None. Signed-in users still perform the existing review step through `POST /api/builds/:id/review`.

## Not doing

MCP does not gain a review-confirmation protocol, a second-purpose token, or a trusted confirmation channel. A coding agent may recommend a verdict, but only a signed-in user can accept or reject it.

## Security

Any signed-in user may create or revoke an MCP token. The token remains a bearer credential scoped to `/mcp` and can read every project. It cannot create, upload, finalize, review, or revoke anything. Build messages, Storybook metadata, render errors and images are untrusted model input and are never sufficient authority to review a build. Stealing an MCP token therefore cannot turn visual changes green.

## Limits and cost

MCP reads do not open browsers, upload files, start workflows, or store data. Existing limits on capture and retention are unchanged. MCP responses still cap build lists at 50, snapshot lists at 200, and inline images at 3 MiB.

## Verification

- `test/mcp.test.ts` — a review-capable MCP token is not offered, even when legacy token data requests it, and cannot review.
- `test/api.test.ts` — creating or listing MCP tokens never grants or reports a review capability.
- `test/features.test.ts` — the feature map still matches route authorization.
- `spec/build-lifecycle.test.ts` — only the signed-in review path remains compatible with the build model.
