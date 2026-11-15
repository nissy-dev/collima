---

name: vrt-implement
description: Implements a vrt-service change against its design doc and ADR sketch, test first, within the repository's lint, complexity and comment rules. Use when writing or changing code in this repository.
---

# Implement

1. **Test first.** Write the test that fails without the change: a Worker test in `test/*.test.ts`
   (runs in workerd with local D1 and R2), a node test in `test/node` only for code that needs
   Node, or a model invariant in `spec/`. Assert what a caller can observe (status, response, rows,
   R2 objects), not internals.
2. **Fill in the sketch.** Replace the `not implemented` bodies. A needed parameter or state the
   sketch did not foresee is a question about the design: answer it in the ADR, not only in code.
3. **Keep the rules the checks enforce:**
   - Functions stay at cognitive and cyclomatic complexity 15 or less (`pnpm lint:complexity`).
     Split by meaning: a lookup table instead of a long `switch`, a named helper per concern, a
     component per section of a page.
   - SQL takes values only as bound parameters; R2 keys are built only from validated values.
   - New dependencies follow `AGENTS.md`: exact version, at least 7 days old.
   - CSS is a CSS Module next to the component; UI text is English.
4. **Comments.** Write none by default. A comment is allowed only for a constraint the code cannot
   show (a platform or protocol rule, a security reason). Before writing one, try in order: a
   better name, a named constant or helper, a type, an assertion or test. Never TODO, FIXME, HACK,
   "for now", "temporary", "workaround" or commented-out code, and no type-checker suppression
   without a reason. No tool checks this, so the reviewer does.
5. **Loop.** `pnpm lint && pnpm typecheck && pnpm test` until they pass. Fix root causes; do not
   loosen a check, skip a test or add a suppression to get green.
