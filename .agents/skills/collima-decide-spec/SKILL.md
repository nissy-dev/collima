---

name: collima-decide-spec
description: Decides what to build in collima and records it as a design doc in docs/design, with the feature map (spec/features.ts) and state models (spec/) updated first. Use when a change adds or changes a feature, route, MCP tool, build state or limit.
---

# Decide the spec

The spec is code first and prose second: the feature map and the models are what the tests hold
the Worker to.

1. **Ground.** Read `README.md`, `docs/README.md` and the ADRs the change touches. Find the
   existing rows in `spec/features.ts` and the model in `spec/build-lifecycle.ts` that the change
   is near. Answer from the code what you can; ask the user only what the code cannot answer
   (who the user is, what they want to see).
2. **Feature map.** Add or change the rows in `spec/features.ts`: what, who, route, who may call it
   (`public`, `link` or the exact callers), and the model step it performs. A new route without a
   row fails `test/features.test.ts`, so do this before the route exists.
3. **States.** If the change adds a state, a step or an actor's action, change the model in `spec/`
   now and add the invariants it must keep (`collima-model-check`). Run
   `pnpm exec vitest run --project node spec` and read the shortest trace of any violation: it is a
   design bug, found before any code exists.
4. **Design doc.** Copy `docs/design/0000-template.md` to the next number and fill every section.
   - Security: who can call each new route or tool, which secrets and untrusted input are
     involved, and what an attacker gains. Use the checklist in `AGENTS.md`.
   - Limits and cost: anything a caller can send that opens browsers, stores data or runs
     workflows, and the limit in `src/worker/limits.ts` that bounds it. Add a limit if none does.
   - Verification: the checks that will prove it, as file paths (they may not exist yet; they must
     by the end of the change).
   - Add it to the index in `docs/README.md`.
5. **Check.** `pnpm exec vitest run --project node test/node/docs.test.mjs spec`.

Set the status to `Accepted` when the design is settled, and `Implemented` in the change that
ships it.
