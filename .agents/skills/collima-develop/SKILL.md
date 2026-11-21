---

name: collima-develop
description: Entry point for any non-trivial change to collima (feature, bug fix, refactor). Runs the phases in order - decide the spec, decide the architecture, implement, verify, review - and routes to the collima-* skill for each. Use at the start of a task in this repository.
---

# Develop a change in collima

Open a todo list with these phases, copied verbatim, and work through them in order. Skip a phase
only when its "skip when" applies, and say so in the final report.

1. **Decide the spec** — `collima-decide-spec`. Skip when the change adds no feature, route, state or
   limit (a pure refactor or a bug fix inside existing behaviour).
2. **Decide the architecture** — `collima-decide-architecture`. Skip when the change stays inside an
   existing ADR and crosses no module boundary.
3. **Implement** — `collima-implement`.
4. **Verify** — `collima-verify`, and `collima-model-check` when the change touches build states, the
   pipeline, finalize, review or retention.
5. **Review** — `collima-security-review`, then `collima-review`. Never skipped.

## Bug fixes

Reproduce first: write the failing test (or the model invariant that breaks) before the fix, and
fix the first place the system went wrong, not where the symptom shows.

## Rules for every phase

- Prefer a check to a sentence. When you learn a rule, encode it as a type, a lint, a test, a model
  invariant or a feature-map row, in that order of preference, and only then write it down.
- Comments state a constraint the code cannot show. Nothing temporary: no TODO, "for now" or
  "workaround". The reviewer checks this, since no tool does.
- When a phase shows the earlier decision was wrong, go back and change the record, not only the
  code.

## Report

End with: what changed and why, the records written (`docs/design/`, `docs/adr/`), each check run
and its result, the security review findings, and anything not verified.
