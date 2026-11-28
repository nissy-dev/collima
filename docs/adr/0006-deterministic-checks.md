# 0006. Prefer deterministic checks to review and comments

- Status: Accepted
- Date: 2026-11-15

## Context

A rule written in a document or a code comment is followed only when someone reads it. A comment
that excuses code ("for now", "workaround") records a problem without fixing it. Reviews by people
and agents miss things and do not repeat themselves on the next change.

## Decision

When a rule can be checked by a program, it is, and the check runs in `pnpm verify` locally and in
CI:

- Formatting and lint: Biome, with cognitive complexity at most 15 per function.
- Complexity: cccc, with cognitive and cyclomatic complexity at most 15 per function.
- Comments: a comment states a constraint the code cannot show, and anything else becomes a name,
  a type, a test or a check. No tool enforces this; `AGENTS.md` states the rule and the reviewer
  applies it.
- GitHub Actions: actionlint, shellcheck and zizmor. Actions are pinned to commit SHAs.
- Dependencies: exact versions, published at least 7 days ago, and `pnpm audit`.
- Tools that are not npm packages are pinned with checksums through aqua.

## Alternatives

- **ESLint with plugins for complexity and comments**: a second linter next to Biome, and no
  cyclomatic complexity for the cost.
- **Writing the complexity counter ourselves**: cccc already measures both metrics.
- **A custom comment checker** (an oxc-parser script, or a Biome plugin): rejected. The script
  added a dependency and a line budget that a reviewer reads anyway. A Biome plugin cannot read
  comments: in Biome 2.6.5 they are token trivia that plugins never receive, and GritQL cannot
  match them either (checked 2026-11-15).

## Consequences

Some code has to be split to pass the limits. The comment rules rely on review, so a reviewer
checks them on every change. Locally, `aqua install` is needed for the tools outside npm.

## Enforced by

- `biome.json` — Biome rules and the cognitive complexity limit
- `cccc.toml` — complexity limits
- `aqua.yaml` and `aqua-checksums.json` — pinned tools
- `pnpm-workspace.yaml` — the 7-day minimum release age
- `.github/workflows/ci.yml` — runs `pnpm verify` as parallel jobs: `pnpm verify:static`, and one job per Vitest project (`pnpm test:model`, `test:replay`, `test:worker`, `test:node`)
