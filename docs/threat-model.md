# Threat model

What collima must protect, from whom, and where an attacker can reach it. A security review
(`.agents/skills/collima-security-review/SKILL.md`) starts here: a finding has to start at an entry
point below and end at an asset below. The model lists threats, not bugs: fixing one line of code
never removes a row. Change it when a change adds an asset, an entry point or an actor.

The structure follows the threat model of Anthropic's
[defending-code-reference-harness](https://github.com/anthropics/defending-code-reference-harness)
and the categories of the [OWASP Top 10:2025](https://owasp.org/Top10/2025/) and the
[OWASP API Security Top 10:2023](https://owasp.org/API-Security/editions/2023/en/0x11-t10/).

## System context

Collima is a visual regression testing service that each team deploys in its own Cloudflare account
(Workers, D1, R2, Workflows, Browser Run). CI uploads a built Storybook with a project's upload
token; a Workflow opens each story in a headless browser, stores screenshots and diffs, and settles
the build. A project created for screenshots from CI instead uploads PNG files its own tests took,
which the Workflow stores and compares without a browser (design 0010). Signed-in people review the
diffs, and the result is reported to GitHub. Agents read
results over MCP with a read-only token. The uploaded Storybook is code written by anyone who can
open a pull request, and it runs on the service's own hostname and in the service's browser.

## Assets

| asset                                 | description                                                                                        | sensitivity |
| ------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------- |
| Sessions                              | Signed-in people's cookies; whoever holds one can review and manage tokens                         | critical    |
| Signing key and secrets               | The signing key in D1 `settings` (sessions and Storybook links), the GitHub OAuth secret and token | critical    |
| Tokens                                | Upload and MCP tokens, stored as SHA-256 hashes                                                    | high        |
| Review verdicts and the GitHub status | What decides whether a pull request may merge                                                      | high        |
| Baselines                             | The accepted screenshots every later build is compared with                                        | high        |
| Storybooks and screenshots            | Uploaded code and images of unreleased UI, readable by the project's people only                   | medium      |
| The account's budget                  | Browser minutes, concurrent browsers, D1 and R2 storage, Workflow runs                             | medium      |

## Entry points and trust boundaries

| entry_point                       | description                                                 | trust_boundary                               | reachable_assets                                |
| --------------------------------- | ----------------------------------------------------------- | -------------------------------------------- | ----------------------------------------------- |
| `/auth/*`, `POST /api/auth/*`     | GitHub OAuth, the dev sign-in, sign-out                     | anyone → session                             | Sessions                                        |
| `/api/*` with a cookie            | Projects, builds, reviews, tokens (`spec/features.ts`)      | session → every project of the deployment    | Tokens, verdicts, baselines, Storybooks         |
| `/api/ci/*` with an upload token  | Declare, upload and finalize a Storybook or PNG screenshots | upload token → its own project               | Baselines, budget                               |
| `POST /mcp` with an MCP token     | Read builds and screenshots                                 | MCP token → read-only results                | Storybooks and screenshots                      |
| `/api/demo/*`                     | The public read-only demo projects                          | anyone → the listed demo projects only       | Demo builds                                     |
| `/_sb/:build/:sig/*`              | Storybook for people, expiring HMAC link                    | link holder → one build's files              | Storybooks; the app origin if the sandbox fails |
| `/_capture/:build/:sig/*`         | Storybook for the capture browser, valid during one capture | link holder → one capturing build            | Storybooks                                      |
| Story code in the capture browser | Uploaded JavaScript run by Browser Run                      | untrusted code → the service's browser       | Budget, other builds, the network               |
| MCP responses read by an agent    | Story and image names, titles and images written by CI      | uploaded data → an agent's instructions      | Whatever that agent may do                      |
| PNG files decoded by the Worker   | Screenshots CI uploads to a project of screenshots from CI  | untrusted bytes → the Worker's memory, CPU   | Budget                                          |
| The GitHub API                    | Commit statuses and pull request comments                   | collima → GitHub with `GITHUB_TOKEN`         | Verdicts, readers of the pull request           |
| The upload CLI in CI              | Reads the directory it uploads, built by a pull request     | pull request → the job holding the token     | Tokens                                          |
| Dependencies and CI               | npm packages, GitHub Actions, the deploy workflow           | supply chain → the Worker's code and secrets | Everything                                      |

## Threats

| id  | threat                                                                          | actor                             | surface                               | asset                          | impact   | likelihood | status              | controls                                                                                                                                                                                              | OWASP           |
| --- | ------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------- | ------------------------------ | -------- | ---------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| T1  | A token reads or changes another project, or a caller without a session reviews | remote_auth                       | `/api/*`, `/api/ci/*`, `/mcp`         | Verdicts, Storybooks, tokens   | high     | low        | mitigated           | `access` per route in `spec/features.ts`, `test/features.test.ts`, `project_id` in every query                                                                                                        | A01, API1, API5 |
| T2  | Uploaded Storybook script runs with the app's origin and takes over a session   | remote_auth (pull request author) | `/_sb/`, `/_capture/`                 | Sessions                       | critical | low        | mitigated           | CSP `sandbox` without `allow-same-origin`, ADR 0004 and 0016                                                                                                                                          | A05, A06        |
| T3  | A leaked Storybook link gives lasting access to a build                         | remote_unauth                     | `/_sb/`, `/_capture/`                 | Storybooks                     | medium   | low        | mitigated           | Links expire in a day; capture links die with the capture (ADR 0016)                                                                                                                                  | A01, A07        |
| T4  | An upload token sets a baseline or a passing GitHub status                      | remote_auth (CI)                  | `/api/ci/*`                           | Verdicts, baselines            | high     | medium     | risk_accepted       | The upload token is the CI credential (ADR 0015): a build declared on the default branch is accepted, and any commit it names gets a status. Only a token holder can; replace a leaked token          | A01, A08        |
| T5  | Request values change a SQL statement or an R2 key                              | remote_auth                       | All routes                            | Everything in D1 and R2        | high     | low        | mitigated           | Bound parameters only; `HASH_RE` and `keys.*` in `src/worker/storage.ts`                                                                                                                              | A05             |
| T6  | A stolen token or session is used without the owner noticing                    | remote_unauth                     | Tokens, cookies                       | Sessions, tokens               | high     | low        | partially_mitigated | Hashed tokens, `safeEqual`, `HttpOnly` cookies, scoped tokens (ADR 0003)                                                                                                                              | A04, A07, A09   |
| T7  | Another site makes a signed-in person's browser write                           | remote_unauth                     | Cookie-based `/api/*` writes          | Verdicts, tokens               | high     | low        | mitigated           | Cross-origin writes under `/api` refused                                                                                                                                                              | A01             |
| T8  | A caller makes the account spend without limit                                  | remote_auth (CI), Story code      | `/api/ci/*`, the capture browser      | Budget                         | medium   | medium     | partially_mitigated | `src/worker/limits.ts` (daily uploads, builds, snapshots: design 0008/0012), browser guardrails (ADR 0011), retention; capture steps end before their timeout and record time per story (design 0009) | API4, API6      |
| T9  | Story code in the capture browser reaches other hosts or other builds           | Story code                        | Capture browser                       | Storybooks, the network        | medium   | low        | mitigated           | Browser Run allows only the build's hostname; a session serves one build (ADR 0011)                                                                                                                   | API7            |
| T10 | Uploaded text read over MCP steers an agent                                     | remote_auth (pull request author) | `/mcp` responses                      | Whatever the agent may do      | medium   | medium     | partially_mitigated | MCP is read-only; responses mark uploaded values as untrusted (ADR 0012)                                                                                                                              | API10           |
| T11 | Races or failures leave a build, a baseline or a verdict wrong                  | remote_auth, concurrency          | Finalize, Workflow, review, retention | Verdicts, baselines            | medium   | low        | mitigated           | Guarded writes; `spec/build-lifecycle.ts`, `test/state-map.test.ts`, `test/integrity.ts`                                                                                                              | A06, A10        |
| T12 | A compromised dependency or Action reaches the secrets                          | supply_chain                      | npm, GitHub Actions                   | Everything                     | critical | low        | partially_mitigated | Exact versions at least 7 days old, SHA-pinned Actions, zizmor, `pnpm audit`                                                                                                                          | A03, A08        |
| T13 | Errors or logs reveal tokens, sessions or internals                             | remote_unauth                     | Error responses, Worker logs          | Tokens, secrets                | high     | low        | mitigated           | No token logged or returned after creation                                                                                                                                                            | A09, A10        |
| T14 | A crafted PNG from CI exhausts the Worker or multiplies what a build stores     | remote_auth (CI)                  | `/api/ci/*`, store and compare steps  | Budget                         | medium   | low        | partially_mitigated | Data read piece by piece and `MAX_IMAGE_MB` checked at upload, inflating bounded by the header, `MAX_PNG_PIXELS`, stored bytes counted once per name against `MAX_BUILD_MB` at finalize (design 0010) | API4, API6      |
| T15 | Uploaded text is rendered in the pull request comment collima writes            | remote_auth (pull request author) | The GitHub API                        | Whoever reads the pull request | low      | medium     | mitigated           | Only a failed build's reason quotes uploaded text (a story id); the comment shows it in a code span, and commit statuses are plain text (`test/github.test.ts`)                                       | A05             |
| T16 | A commenter on the pull request has collima write its result into their comment | remote_unauth (any GitHub user)   | The GitHub API                        | Whoever reads the pull request | low      | medium     | mitigated           | Collima updates only the comment whose id it stored when posting it, and never finds a comment by its text (ADR 0019, `test/github.test.ts`)                                                          | A01, A08        |
| T17 | A link in the uploaded directory makes the CLI upload files of the CI runner    | remote_auth (pull request author) | The upload CLI in CI                  | Tokens                         | high     | low        | mitigated           | The CLI follows a symbolic link only to what is inside the directory it uploads, and names what it skips (design 0012, `test/node/cli.test.mjs`)                                                      | A01             |

## Deprioritized

| threat                                              | reason                                                                                                                                             |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Someone with write access to the Cloudflare account | They own the deployment; collima runs in their account (ADR 0002)                                                                                  |
| A signed-in person of a project acting against it   | Every signed-in person is a trusted reviewer; there are no roles                                                                                   |
| Volumetric denial of service                        | Cloudflare's network handles it; only spending a caller can trigger (T8) counts                                                                    |
| Guessing a token or a link signature                | Tokens are 192 random bits; signatures are HMACs under the signing key. Build ids (64 bits) are not secrets: every route checks the caller as well |
| Missing hardening headers with no exploit           | Reported only with a request that shows harm                                                                                                       |
| What the reviewed Storybook shows to a person       | It is the project's own code, sandboxed (T2)                                                                                                       |

## Open questions

- T14: an image within `MAX_PNG_PIXELS` (3840 x 10000) decodes to about 150 MB of RGBA, above a
  Worker's 128 MB, so comparing two of them can run out of memory. The compare step then fails after
  its retries and the build fails; nothing else is spent. A Storybook story can render that size too.
  Whether a lower pixel limit or a streamed diff is worth it has not been decided.

- Behind Cloudflare Access, whether `/_capture/` is excluded from Access as ADR 0016 says has not
  been checked on a real deployment.
- There is no audit log of reviews and token changes beyond the row's `reviewed_by`, so T6 has no
  detection.
