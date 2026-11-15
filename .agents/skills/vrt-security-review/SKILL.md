---

name: vrt-security-review
description: Security review of a vrt-service change - authentication and authorization of every route and MCP tool, token handling, untrusted Storybook content, SQL and R2 key input, spending limits and dependencies - with each finding proven by a test or a command. Use on every change before it is reported done.
---

# Security review

The service stores credentials, serves HTML uploaded by CI on its own hostname, and drives a
browser. Review the diff (`git diff` against the base branch, including untracked files) against
each item below. A finding counts only if a test, a request or a command shows it; write that test
when it is missing.

## Checklist

1. **Who can call it.** For every new or changed route and MCP tool, the row in `spec/features.ts`
   names exactly the callers that need it, and `test/features.test.ts` passes. People sign in only
   through GitHub or Cloudflare Access. An upload token reaches only `/api/ci/*` of its own project
   (check the `project_id` condition in every query). An MCP token works only on `/mcp` and reviews
   only with `can_review`. Tokens are created and revoked only with a session.
2. **Secrets.** Tokens are stored as hashes, compared with `safeEqual`, never logged and never
   returned after creation:
   `rg -n "console\.(log|warn|error)" src/worker` and read each one in the diff.
3. **Untrusted Storybooks.** Uploaded files are served only under `/_sb/` with the CSP `sandbox`
   directive and without `allow-same-origin`. Paths and hashes from the client are validated
   (`HASH_RE`, the manifest) before use.
4. **Input.** Values reach SQL only as bound parameters:
   `rg -n 'prepare\(`' src/worker`and check that no`${...}`in a query holds request data. R2 keys
   come only from`keys.*`in`src/worker/storage.ts` with validated parts.
5. **Spending.** Nothing a caller sends opens browsers, stores data or starts workflows without a
   limit from `src/worker/limits.ts`: snapshots per build, build size, concurrent browsers,
   browser minutes per day, retention.
6. **Cross-site requests.** Writes under `/api` from another origin are refused; new cookie-based
   endpoints sit under that check.
7. **Dependencies and CI.** New packages are exact versions at least 7 days old
   (`pnpm view <pkg> time --json`); `pnpm audit --audit-level high` passes; new GitHub Actions are
   pinned to a commit SHA; `pnpm lint:actions` (zizmor) reports nothing.

## Report

For each item: what you checked, how (test, request or command), and what you found. Say what you
could not check. Fix high-impact findings before reporting; list the rest with their risk.
