# 0001. Record decisions and the checks that enforce them

- Status: Accepted
- Date: 2026-11-15

## Context

Most of the code here is written by coding agents. An agent starts without the history of earlier
changes, so a decision that only lives in a chat or a code comment is lost, and a rule that only
lives in prose is followed only when someone remembers to read it.

## Decision

Write a design doc before building a feature and an ADR for each architectural decision, in
`docs/`. Each record names the checks that hold the code to it, and the records themselves are
checked for structure and for references to files that exist.

## Alternatives

- **Code comments**: they explain one place, go stale silently and cannot say what was rejected.
- **Pull request descriptions**: not in the tree the next agent reads.

## Consequences

A change that alters a decision has to touch a record, which makes it visible in review. Writing a
record costs time up front; small changes inside an existing decision need none.

## Enforced by

- `test/node/docs.test.mjs` — every record has the required sections, is in the index and names
  only files that exist
- `.agents/skills/collima-decide-spec/SKILL.md` and `.agents/skills/collima-decide-architecture/SKILL.md` — how agents write them
