# 0003. People sign in through an identity provider; programs get scoped tokens

- Status: Accepted
- Date: 2026-11-15

## Context

The site holds screenshots of unreleased UI and lets people accept changes that turn a commit
status green. CI and coding agents call it too, and a CI secret leaks more easily than a person's
session.

## Decision

People sign in only through GitHub OAuth (limited to named users or organizations) or Cloudflare
Access. There is no shared password. Programs use tokens that do one job each: an upload token
uploads to its own project only, and an MCP token works only for read-only operations on `/mcp`.
ADR 0012 changes MCP tokens from their former optional review capability to read-only. Only signed-in
people create or revoke tokens. Tokens are stored as SHA-256 hashes and compared in constant time.

## Alternatives

- **A shared password**: cannot be revoked per person and says nothing about who accepted a change.
- **One API token for everything**: a leaked CI secret could approve its own changes.

## Consequences

Nobody can sign in until GitHub OAuth or Access is configured. A GitHub session outlives removal
from the allow-list by up to two weeks.

## Enforced by

- `spec/features.ts` and `test/features.test.ts` — every route is listed with who may call it, and
  turns away everyone else
- `test/auth.test.ts` — GitHub and Access sign-in, allow-lists and sessions
- `test/units.test.ts` — constant-time comparison
