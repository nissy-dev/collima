---

name: collima-model-check
description: Writes and maintains the TypeScript state models in spec/ (a TLA+-style explicit-state model checker), their invariants, and the replay of the model against the real Worker in test/state-map.test.ts. Use when a change touches build states, the capture workflow, finalize, superseding, review or retention, or when a race or retry bug is suspected.
---

# Model check

`spec/checker.ts` visits every state a model can reach and reports the shortest trace to a broken
invariant. `spec/build-lifecycle.ts` models the builds of one branch: CI, the workflow and
reviewers acting in any order. `spec/baselines.ts` models the choice of a baseline across branches
and pull requests (forks, stacked pull requests, the merge queue) together with retention.
`test/state-map.test.ts` and `test/baselines-replay.test.ts` replay every transition of each
against the real Worker and compare the database with the model after each step.

## Change a model

1. **Steps are atomic in the real system.** One step is one conditional `UPDATE`, or one workflow
   step whose writes are all conditional. A request that does several writes is several steps
   (`granularity: "statement"`), because D1 lets other requests in between.
2. **Keep the world small.** Two or three builds and one story find the races; more only grows the
   state count. `explore` throws past `maxStates`.
3. **Write the invariant before the fix.** For a suspected bug, add the invariant, run it, and get
   the shortest trace. If it does not fail, the model is missing the step that causes the bug.
4. **Keep a negative case.** When a guard fixes a race, keep an option that removes the guard and a
   test that the checker catches it (see `guardedWrites` in `spec/build-lifecycle.test.ts`), so the
   model is known not to be trivially true.
5. **Liveness.** Check that the goal stays reachable from every state with `cannotReach`.
6. **Replay.** Give every new step an `op` and make `Replay.apply` in `test/state-map.test.ts`
   perform it through the real API or pipeline function, and `observe` read what the model
   predicts.

## Run

```sh
pnpm test:model                              # the models and the checker
pnpm test:replay                             # every transition replayed against the Worker
```

## When a check fails after a code change

Decide which side drifted. If the code is right and the model is outdated, change the model in the
same change and say so. If the model is right, it found a bug: fix the code, not the model.
