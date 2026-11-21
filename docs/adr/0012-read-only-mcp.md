# 0012. MCP tokens can read results but cannot review them

- Status: Accepted
- Date: 2026-11-21

## Context

ADR 0003 permits an MCP token to review when it is created with that right. MCP tool results contain CI-supplied text, Storybook metadata, render errors and screenshots. These are untrusted inputs to a coding agent. A prompt or visual instruction embedded in them can be mistaken for the user's request and invoke a review tool as the token owner. The resulting verdict changes the baseline and may turn a commit status green.

## Decision

MCP tokens are read-only. They may read build and snapshot results but cannot invoke a review tool, including tokens created before this decision with `can_review = 1`. Visual reviews require a signed-in user through the browser session. MCP tool responses explicitly describe uploaded values and images as untrusted data, but this warning is defence in depth rather than review authority.

## Alternatives

- **Keep opt-in review capability**: the leak is optional but remains exploitable whenever an agent token has review permission.
- **Ask the model to ignore instructions in tool results**: useful guidance, but probabilistic and bypassable by text or image prompt injection.
- **Require an extra MCP confirmation argument**: an agent compromised by the same tool result can fabricate the argument and confirm its own action.
- **Issue one-time confirmations through the UI**: creates a stronger trusted channel, but adds a larger state and storage protocol without changing the fact that agents can recommend and humans can use the existing review page.

## Consequences

Coding agents can diagnose visual regressions and explain proposed changes, but accepting or rejecting them requires the signed-in review UI. Existing review-enabled MCP tokens remain valid for reading and lose the ability to review. The `api_tokens.can_review` column remains for database compatibility but is ignored for authorization and no longer exposed or set for new tokens.

## Enforced by

- `test/mcp.test.ts` — no MCP token, including a legacy review-enabled row, can list or call a review tool
- `test/api.test.ts` — token creation ignores review requests and token listings contain no review capability
- `spec/features.ts` — `POST /mcp` performs no review step
- `test/features.test.ts` — route authorization stays MCP-token-only
