# 0019. Remember the pull request comment by its id

- Status: Accepted
- Date: 2026-11-29

## Context

Collima keeps one comment per project on a pull request and updates it with each result. It found
that comment by listing the pull request's comments and taking the first whose text held the marker
`<!-- collima:<project> -->`. The marker is not a secret: the project id is in the commit status,
and a comment's source can be quoted. Anyone who can comment on the pull request, which on a public
repository is anyone with a GitHub account, could post the marker first. Collima then wrote its
result into that person's comment, which they can edit at any time (a passing result, a link
elsewhere), or, with a token that may not edit other people's comments, never showed a result at
all. The search also read only the first 100 comments, so a long pull request got a new comment
with every result.

`GITHUB_TOKEN` may be a personal access token or a GitHub App installation token (ADR 0002: the
deployment is the user's own).

## Decision

Collima stores the id GitHub returns when it posts the comment, in the D1 table `pr_comments`
(`project_id`, `pr_number`, `comment_id`), and updates the comment through that id. It never lists
or reads the pull request's comments, and the comment carries no marker.

- No row: post a comment and store its id.
- A row: `PATCH` that comment. On 404, the comment was deleted, so post a new one and replace the
  id. On any other failure, log it and post nothing, as with every GitHub failure.
- All of it lives in `src/worker/github.ts` (`writeComment`), the only module that talks to the
  GitHub API for reporting.

Rows are deleted with their project and otherwise kept: a row is three numbers, and a new row needs
a comment GitHub accepted, so a build cannot add one for a pull request that does not exist.

## Alternatives

- **Keep the marker and also compare the comment's author with the token's own login**: a small
  change with no table, but `GET /user` does not answer for a GitHub App installation token, so the
  identity would need a second way to be found, and the 100-comment limit would remain.
- **Keep the marker and accept only comments by a bot account**: a personal access token posts as a
  person, and another bot's comment could carry the marker.
- **Sign the marker with the signing key**: a signed marker can be copied into another comment as
  easily as a plain one.

## Consequences

- One request fewer for each result, and long pull requests no longer collect comments.
- After this change is deployed, the first result on each open pull request posts a new comment;
  the comment from before stays as it was and can be deleted by hand.
- Two results for one pull request written at the same moment, before either has stored an id, can
  post two comments; the later id is kept. The marker search had the same race.
- A project whose repository is changed in the database keeps its ids; the update answers 404 in the
  other repository and a new comment is posted there.

## Enforced by

- `test/github.test.ts` — a comment someone else posted is never updated whatever its text, the
  stored comment is updated, a deleted one is posted again, and another failure posts nothing
- `migrations/0012_pr_comments.sql` — one comment per project and pull request
- `test/pipeline.test.ts` — a review reports through the same path
