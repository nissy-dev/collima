# 0009. Keep capture steps within their timeout

- Status: Implemented
- Date: 2026-11-26

## Problem

A security review (`docs/threat-model.md`, T8) found that `BROWSER_MINUTES_PER_DAY` could be passed
by story code. A capture step checked the budget only when it started and recorded its browser time
only when it ended. A story that never finishes loading took about a minute (two 30-second attempts),
so a step of 48 stories on 4 pages could run past the step's 10-minute timeout. Whether Workflows
still runs the step's `finally` after a timeout or a `terminate()` is not documented; if it does not,
that time was never counted, the budget never stopped further captures, and only
`MAX_CONCURRENT_BROWSERS` bounded the spend. A story could also block a page evaluation for as long
as the browser protocol allows.

## Features

None.

## States

None. A step that stops early leaves its remaining snapshots `queued`; the next step of the same
shard takes them, as it did when a batch was larger than one step.

## Not doing

- Measuring what Workflows does with a step's code after a timeout. The step now ends before it.
- Counting browser time while waiting for a free browser separately; it is counted, as before.

## Security

The actor is whoever writes the stories a build captures: the holder of an upload token, or the
author of a pull request whose Storybook CI uploads. They can still make each story take up to two
attempts of `STORY_TIMEOUT_MS`, but every story's time is recorded when it ends, and the budget is
checked before each story.

## Limits and cost

- A capture step takes no new story `CAPTURE_STEP_DEADLINE_MS` (6 minutes) after it started. With the
  wait for a browser below that and two attempts at the last story, it ends before its 10-minute
  timeout.
- One attempt at a story ends after `STORY_TIMEOUT_MS` (75 seconds); the page is then replaced, which
  ends the evaluations it was blocking.
- Browser time is recorded after each story, and the step stops taking stories once the day's
  `BROWSER_MINUTES_PER_DAY` is used up, so the budget is passed by at most the stories in progress.

## Verification

- `test/pipeline.test.ts` — "takes no new story after the step's deadline", "records browser time
  story by story, and stops when the day's budget is used up", and "gives up on a story whose page
  stops answering".
- `test/workflow.test.ts` — the deadline, the wait for a browser and two story attempts fit in the
  step's timeout.
