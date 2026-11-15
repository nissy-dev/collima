---

name: vrt-decide-architecture
description: Settles the types, function signatures and module boundaries of a vrt-service change before implementing it, compares alternatives, and records the decision as an ADR in docs/adr with the checks that enforce it. Use before code that crosses a module boundary or changes how storage, auth, the pipeline or the API work.
---

# Decide the architecture

1. **Ground.** Read the ADRs in `docs/adr/` that the change touches and the modules it crosses
   (`src/worker/app.ts` routes, `pipeline.ts` and `workflow.ts` for capture, `auth.ts`,
   `storage.ts` for R2 keys, `migrations/` for D1). Note what is already decided; do not
   re-decide it silently.
2. **Sketch.** Write the types, signatures and module shape with bodies that throw
   `new Error("not implemented")`. Start from the data: the D1 columns, the R2 keys, the request
   and response shapes. Make illegal states unrepresentable (unions over flags, branded ids), and
   keep parsing and validation at the boundary (the route handler), business logic pure.
3. **Alternatives.** Name at least two real options and why each loses. For a hard choice, build
   the two cheapest prototypes and compare them instead of arguing.
4. **Decide what enforces it.** For each rule the design depends on, choose the check: a type, a
   Biome rule, a test, a model invariant in `spec/`, a feature-map row, or a limit. If nothing can
   check it, write `Not enforceable:` and the reason.
5. **ADR.** Copy `docs/adr/0000-template.md` to the next number, fill every section, list it in
   `docs/README.md`. If it replaces a decision, set the old ADR to `Superseded by NNNN`.
6. **Check.** `pnpm typecheck` passes on the sketch, and
   `pnpm exec vitest run --project node test/node/docs.test.mjs`.

## Scrap the sketch when it is wrong

During implementation, the same workaround appearing in unrelated places, casts or optional fields
that are always set, callers that must know the abstraction's internals, or special cases piling
up mean the sketch is wrong. Stop, return here, and change the ADR.
