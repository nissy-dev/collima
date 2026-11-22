# 0006. Find builds and snapshots in long lists

- Status: Implemented
- Date: 2026-11-21

## Problem

A reviewer opens a project to find the build of a branch, a pull request or a commit, and opens a
build to find the snapshots of one component. The project page shows only the 100 newest builds, so
on a busy repository older builds within the retention period cannot be reached from the UI at all.
The build page renders every snapshot of a build (up to `MAX_SNAPSHOTS_PER_BUILD`, 5000 by default)
as one flat list per status tab, with no way to search or group it, and thousands of rows make the
page slow.

## Features

No route is added. Two rows in `spec/features.ts` change what they return:

- `GET /api/projects/:id` (signed-in user) and `GET /api/demo` (public) take optional query
  parameters and return one page of matching builds, newest first, with the cursor of the next page:
  - `q`: text matched against the branch, the commit message and the start of the commit SHA,
    ignoring ASCII case; `#12` or `12` also matches build number 12 and pull request 12.
  - `status`: one build status.
  - `before`: a build number; only builds with a smaller number are returned.
  - The response adds `next`: the `before` value for the next page, or `null` on the last page.

The UI changes, with no route:

- The project page has a search box and a status filter, both kept in the URL (`?q=`, `?status=`),
  and loads further pages on demand.
- The build page has a search box over the story title, story name and story id, kept in the URL
  (`?q=`). Within the selected status tab, snapshots are grouped by story title under headings that
  show the count and fold. The list renders only the rows on screen, and the viewer's previous and
  next still walk the filtered list.

## States

None. Searching reads builds and snapshots and changes no state.

## Not doing

- Searching snapshots on the server or paging them: a build's snapshots are bounded by
  `MAX_SNAPSHOTS_PER_BUILD` and already arrive in one response, which the review actions need.
- Case folding beyond ASCII: SQLite's `lower()` folds ASCII only.
- A viewport filter, sorting by diff size, and nesting groups by the parts of a story title.
- Changing the MCP `list_builds` tool, which already filters by branch, pull request and commit.

## Security

`GET /api/projects/:id` stays behind sign-in and `GET /api/demo` stays public and limited to the
demo project; the parameters select only among builds the caller could already list. `q`, `status`
and `before` are untrusted: they reach SQL only as bound parameters, `status` must be one of the
build statuses, `before` must be a positive integer, and `q` is bounded in length. Invalid values
are rejected with 400. The snapshot search runs in the browser on data the page already has.

## Limits and cost

The parameters start no browser, store nothing and run no workflow. A page is bounded to
`BUILD_PAGE_SIZE` builds, and a search scans only one project's builds, which retention keeps
bounded. `q` is bounded to `MAX_BUILD_QUERY_LENGTH` characters.

## Verification

- `test/build-list.test.ts` — search, status filter and paging return the right builds, reject
  invalid parameters, and the demo route is limited to the demo project
- `test/features.test.ts` — the routes and who may call them are unchanged
- `src/web/components/SnapshotList.stories.tsx` — the grouped, virtual snapshot list renders in the
  visual tests
- `src/web/snapshot-search.test.ts` — snapshot search and grouping match title, name and story id
- `src/web/virtual.test.ts` — the virtual list renders every row that touches the viewport
