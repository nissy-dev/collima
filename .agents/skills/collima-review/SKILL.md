---

name: collima-review
description: Final adversarial review of a collima diff - correctness, consistency with design docs and ADRs, test strength, complexity and comments - keeping only findings a run proves. Use after collima-verify and collima-security-review, before opening or updating a pull request.
---

# Review

Review the whole diff against the base branch, including untracked files, as someone trying to
break it.

1. **Intent.** State in two sentences what the change should do, from the design doc or the task.
   Every hunk must serve that; unrelated changes go to another commit.
2. **Correctness.** For each changed function, find the input or the order of events that breaks
   it: concurrent requests, retries of a workflow step, a build superseded mid-way, an empty or
   oversized upload, a missing baseline. Prove each suspicion with a test or a model trace; drop it
   if you cannot.
3. **Records.** Design docs and ADRs match what was built; decisions changed in code are changed in
   the record; status fields are current. `test/node/docs.test.mjs` passes.
4. **Tests.** Each new test fails without the change (revert the core line and run it). Tests
   assert behaviour a caller sees, not implementation details.
5. **Simplicity.** Delete what is not needed: dead code, one-caller wrappers, options nobody sets,
   defensive checks for states the types already exclude.
6. **Comments.** Read every comment in the diff. Delete each one that restates the code. For each
   that remains, ask whether a name, a type, a test or a check can carry it instead, and do that.
   Check the diff for the forbidden comment forms in `AGENTS.md`; no tool does this, so you do.
7. **Gates.** `pnpm verify` passes on the final tree.

## Report

Findings ordered by impact, each with the run that proves it and the fix (applied, or proposed with
the reason it was not applied).
