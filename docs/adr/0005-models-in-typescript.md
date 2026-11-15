# 0005. Model state machines and the feature map in TypeScript

- Status: Accepted
- Date: 2026-11-15

## Context

Builds move through states driven by three independent actors: CI (create, finalize, supersede),
the workflow (plan, capture, baseline, compare, finish) and reviewers. Races between them, such as
a newer build superseding one whose workflow is still running, are what tests reach least. TLA+
finds such races, but needs Java, a second language, and a model nobody runs against the code.

## Decision

Models are TypeScript in `spec/`, checked by a small explicit-state model checker
(`spec/checker.ts`) that visits every reachable state and reports the shortest trace to a broken
invariant. The same model is replayed against the real Worker: every transition is taken, and the
database must match the state the model predicts after each step. The feature map
(`spec/features.ts`) lists every route, who uses it and who may call it, and is checked against
the Worker's routes.

## Alternatives

- **TLA+ with TLC**: a stronger language and checker, but the model and the code drift apart
  because nothing replays one against the other.
- **Only example-based tests**: they test the orders someone thought of.

## Consequences

The checker only explores small worlds (a few builds, one story), so the model has to be kept
small. Changing the pipeline or the API means changing the model or the feature map in the same
change, or the tests fail.

## Enforced by

- `spec/build-lifecycle.test.ts` — the invariants hold in every reachable state, and the unguarded
  variant of the pipeline is caught
- `spec/checker.test.ts` — the checker itself
- `test/state-map.test.ts` — the real Worker follows the model on every transition
- `test/features.test.ts` — the Worker serves exactly the routes in the feature map
