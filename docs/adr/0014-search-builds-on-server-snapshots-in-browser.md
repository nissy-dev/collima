# 0014. Search builds on the server and snapshots in the browser

- Status: Accepted
- Date: 2026-11-21

## Context

Design 0006 makes long build and snapshot lists searchable. The two lists differ: a project's
builds are unbounded within the retention period and the UI receives only a page of them, while a
build's snapshots are bounded by `MAX_SNAPSHOTS_PER_BUILD` and arrive in one response that the
review actions and the viewer already use. The project keeps its runtime dependencies few.

## Decision

Builds are searched in D1 and returned in keyset pages; snapshots are searched, grouped and
windowed in the browser.

- `src/worker/build-list.ts` parses `q`, `status` and `before` at the route boundary into a
  `BuildQuery` and runs one bound query per page, ordered by build number, fetching one row more
  than `BUILD_PAGE_SIZE` to know whether a next page exists. The signed-in and demo routes share it.
- `BuildStatus` is derived from a `BUILD_STATUSES` constant so the parser and the type cannot
  disagree.
- `src/web/snapshot-search.ts` holds the pure matching and grouping; `src/web/virtual.ts` holds
  the pure range computation of a window-scrolled list with fixed-height items, and
  `src/web/components/VirtualList.tsx` renders it.
- Search text lives in the URL search parameters so a search can be shared and survives a reload.

## Alternatives

- **Offset paging (`LIMIT … OFFSET …`)**: a build created while paging shifts every later page and
  repeats or skips a row; keyset paging on the unique `(project_id, number)` does not.
- **Send every build and filter in the browser**: the response grows without bound with the
  retention period and the polling of running builds would resend it every 2.5 seconds.
- **Search snapshots on the server**: needs a second request per keystroke and a second source of
  truth for the review actions, for at most `MAX_SNAPSHOTS_PER_BUILD` rows that are already loaded.
- **`@tanstack/react-virtual`**: handles variable heights, but adds a runtime dependency for a list
  whose rows can be given a fixed height.
- **Paginate the snapshot list**: jumping between pages breaks scanning a group of stories and
  the viewer's previous and next.

## Consequences

Snapshot rows and group headings must keep a fixed height at every width, so they do not wrap on
narrow screens and truncate text instead. Rows outside the window are not in the DOM, so the
browser's find-in-page does not see them; the search box replaces it. Text search over builds scans
the project's builds instead of using an index, which retention keeps small.

## Enforced by

- `test/build-list.test.ts` — keyset pages neither repeat nor skip builds, filters combine, and
  invalid parameters are rejected
- `src/web/virtual.test.ts` — the computed window covers the viewport with overscan at any scroll
  position
- `src/web/snapshot-search.test.ts` — matching and grouping keep the server's order
- `pnpm typecheck` — `BuildStatus` and `BUILD_STATUSES` cannot disagree
