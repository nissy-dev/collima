# Instructions for coding agents

Read `README.md` first: it describes what the service does, how it is built and how to run it.
Decisions are recorded in `docs/` (design docs and ADRs, see `docs/README.md`).

## Workflow

Start every non-trivial change with the `collima-develop` skill (`.agents/skills/`, also visible as
`.claude/skills` and `.cursor/skills`). It runs the phases in order: decide the spec
(`collima-decide-spec`), decide the architecture (`collima-decide-architecture`), implement
(`collima-implement`), verify (`collima-verify`, `collima-model-check`), and review
(`collima-security-review`, `collima-review`).

Prefer a check to a sentence: when a rule can be enforced by a type, a lint, a test, a model in
`spec/` or a row in `spec/features.ts`, enforce it there instead of writing it down here.

## Dependencies

- **Pin every dependency to an exact version** in `package.json` (`"hono": "4.13.16"`, never `^` or `~`).
- **Only add or update to a version that has been public for at least 7 days.** When you add or update a
  dependency, take the newest release that is at least 7 days old, not the newest release. Check the
  publication dates with `pnpm view <package> time --json`.
- `pnpm-workspace.yaml` enforces this with `minimumReleaseAge: 10080`. Do not lower it and do not add
  entries to `minimumReleaseAgeExclude` to get a newer version in. If a release that is too new is
  really needed (for example a security fix), stop and ask.
- **Pin GitHub Actions to a full commit SHA**, with the version in a comment
  (`uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1`). The same 7-day rule
  applies to the release you pin.
- Keep the Cloudflare packages compatible with each other: `@cloudflare/vite-plugin` and
  `@cloudflare/vitest-plugin` each require a specific range of `wrangler`.

## Before you call a change done

Run this and fix what it reports at the cause. Do not loosen a check to get it green:

```sh
aqua install   # once: actionlint, shellcheck, zizmor and cccc at pinned versions
pnpm verify    # Biome, workflow lint, complexity, types, tests, build, audit
```

Then **do a security review of the change** before reporting it as finished, with the
`collima-security-review` skill: it starts from the threat model in `docs/threat-model.md` and walks
the OWASP Top 10 and API Security Top 10. This service stores credentials, serves HTML uploaded by
CI on its own hostname and drives a browser, so check at least:

- **Authentication and authorization.** Every new route or MCP tool checks who is calling. People
  sign in only through GitHub or Cloudflare Access; there is no shared password. A project's upload
  token only uploads to its own project: it cannot read, review or use MCP. An MCP token only works
  on `/mcp`, and reviews only if it was created with that right. Tokens are managed by signed-in
  people, never with a token.
- **Secrets.** Tokens are stored as hashes, compared in constant time (`safeEqual`), and never logged
  or returned by the API after creation.
- **Uploaded content.** Storybook files are untrusted. They are served only under `/_sb/` with the
  CSP `sandbox` directive, and paths and hashes from the client are validated before use.
- **Input.** Values from requests reach SQL only as bound parameters, and reach R2 keys only after
  validation.
- **Spending.** Nothing a caller can send makes the service open browsers, store data or run
  workflows without the limits in `src/worker/limits.ts` applying.
- **Dependencies.** New dependencies follow the rules above.

Say in your report what you checked and what you found, including anything you could not check.

## Conventions

- Documentation, comments and UI text are in English.
- Write no comment by default. A comment only states a constraint the code cannot show (a platform
  or protocol rule, a security reason). Before writing one, try a better name, a named constant, a
  type, or a test. Never leave temporary comments ("TODO", "FIXME", "for now", "temporary",
  "workaround") or commented-out code, and do not add type-checker suppressions
  (`@ts-ignore`, `@ts-nocheck`, or `@ts-expect-error` without a reason). No tool checks this; the
  reviewer does.
- Functions stay at cognitive and cyclomatic complexity 15 or less (`cccc.toml`).
- CSS is written as CSS Modules next to the component; `src/web/global.css` only holds design tokens
  and element defaults.
- Add tests with the change. Tests of the Worker run inside the Workers runtime (`test/*.test.ts`);
  only tests that need Node, such as the CLI's, live in `test/node`.
