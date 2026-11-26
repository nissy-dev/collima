---

name: collima-security-review
description: Security review of a collima change against the threat model (docs/threat-model.md) and the OWASP Top 10 and API Security Top 10 - access control, sessions and tokens, untrusted Storybook content, injection into SQL and R2 keys, spending, error handling and the supply chain - with every finding traced from an entry point and proven by a test or a request. Use on every change before it is reported done.
---

# Security review

Method from Anthropic's defending-code-reference-harness: aim with a threat model, let discovery be
noisy, then verify each finding in a separate pass that tries to prove it wrong. Assume the change
has a vulnerability until the review shows where it would be and why it is not.

## 1. Scope with the threat model

Read `docs/threat-model.md`. Take the diff (`git diff` against the base branch, including untracked
files) and list the entry points it touches and the assets it can reach. If the change adds an
asset, an entry point, an actor or a trust boundary, update the threat model first: every entry
point has at least one threat.

## 2. Find

For each touched entry point, look for a path where a value an actor controls crosses a trust
boundary it should not: a token reaches another project's data, changes the structure of a SQL
statement, an R2 key, a URL or HTML, runs as the app's origin, spends the account's budget, or
reaches a GitHub status or a baseline without authority. Report anything plausible with a
confidence; do not drop it yet. Check at least the following, by OWASP category:

- **Broken access control (A01, API1, API3, API5).** The row in `spec/features.ts` names exactly the
  callers that need the route, and `test/features.test.ts` passes. Every query on a caller's behalf
  carries the `project_id` it may use, including lookups by build, snapshot or token id. An upload
  token reaches only `/api/ci/*` of its own project; an MCP token only reads on `/mcp`; reviews and
  token management need a session. Responses return only the fields that caller may see. Writes
  under `/api` from another origin are refused.
- **Authentication and sessions (A07).** People sign in only through GitHub or Cloudflare Access.
  Sessions and links are HMACs under the signing key, compared with `safeEqual`, and expire.
  Cookies stay `HttpOnly`, `SameSite=Lax`, and `Secure` on HTTPS. The OAuth `state` is checked.
- **Cryptography and secrets (A04).** Tokens come from `randomHex`, are stored as SHA-256 hashes,
  and are never logged or returned after creation: `rg -n "console\.(log|warn|error)" src/worker`
  and read each one in the diff.
- **Injection (A05).** Values reach SQL only as bound parameters: `rg -n -A3 'prepare\(' src/worker`
  and check that no `${...}` in a query holds request data. R2 keys come only from `keys.*` in
  `src/worker/storage.ts` with parts validated (`HASH_RE`, the manifest). HTML the app renders goes
  through React escaping; no `dangerouslySetInnerHTML` with uploaded text.
- **Untrusted Storybooks (A05, A06).** Uploaded files are served only under `/_sb/` and
  `/_capture/` with the CSP `sandbox` directive without `allow-same-origin`. The capture browser
  stays limited to the build's hostname (ADR 0011).
- **Integrity of decisions (A08).** Only a signed-in reviewer, or a build an upload token
  declares on its project's default branch (ADR 0015), can accept snapshots or set a baseline; a
  token reaches no other project's builds, baselines or GitHub statuses. State writes are guarded against
  superseded builds; changes to the pipeline go through `collima-model-check`.
- **Resource consumption (API4, API6).** Nothing a caller sends opens browsers, stores data or
  starts workflows without a limit from `src/worker/limits.ts`: snapshots per build, build size,
  concurrent browsers, browser minutes per day, retention.
- **Server-side requests (API7, API10).** Outbound requests go only to fixed hosts (GitHub, its
  OIDC keys); no URL comes from a request. MCP responses mark uploaded text as untrusted data.
- **Exceptional conditions and logging (A09, A10).** Errors fail closed: a failed check refuses, a
  thrown step leaves the build in a state the model allows. Error responses carry no stack, query or
  secret.
- **Supply chain and configuration (A02, A03).** New packages are exact versions at least 7 days old
  (`pnpm view <pkg> time --json`); `pnpm audit --audit-level high` passes; new GitHub Actions are
  pinned to a commit SHA; `pnpm lint:actions` (zizmor) reports nothing. `wrangler.jsonc` adds no
  binding or route the threat model does not list.

## 3. Verify each finding separately

For a non-trivial change, verify with a subagent that gets only the finding and the code, not the
finder's reasoning, and is told the finding is probably wrong. Either way, a finding is real only
when all three hold:

1. **Reachable.** Quote the entry point and each call from it to the sink as `file:line`.
2. **Unprotected.** Every guard on every path (route access, `project_id`, validation, CSP, limits,
   model guards) is missing or bypassable.
3. **Shown.** A Worker test or a request against `pnpm dev` produces the harm: data of a project a token
   may not use, a write without authority, a script with the app's origin, spend past a limit. Keep that
   test; it must fail before the fix.

Drop a finding whose actor or asset is in the "Deprioritized" table of the threat model, a path
traversal that stays inside one build's own prefix, and a missing header with no exploit. Two
findings are one when one fix removes both.

**Severity**, separate from whether it is real: no sign-in needed → high; an upload token, an MCP
token, or a pull request whose Storybook runs, needed → medium; a session or several
preconditions → low. A match with a threat in the threat model raises it one step at most.

## 4. Fix and report

Fix high and medium findings before reporting, with the test from step 3. Look for the same pattern
elsewhere in `src/worker`. For each section of step 2 that the diff touches, say what you checked,
how (test, request or command), and what you found; list the rest with their severity; say what you
could not check. If the threat model changed, say which rows.
