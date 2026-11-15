# 0000. Title

- Status: Draft
- Date: YYYY-MM-DD

## Problem

Who has the problem, what they do today, and what goes wrong. One paragraph.

## Features

The rows this adds to or changes in `spec/features.ts`: what, who, route and who may call it.

## States

The states and steps this adds to a model in `spec/`, and the invariants that must hold. "None"
if no state changes.

## Not doing

What a reader might expect that this deliberately leaves out.

## Security

Who can call what, which secrets and untrusted input are involved, and what an attacker gains.

## Limits and cost

What a caller can make the service spend (browser time, storage, workflows), and which limit in
`src/worker/limits.ts` bounds it.

## Verification

- `path/to/check` — what it proves
