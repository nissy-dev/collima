import type { Build } from "./api";

/**
 * The builds of the polled first page and of the older pages loaded after it. The older pages start where
 * the first page ended when they were loaded, so that first page is kept with them: a build that new
 * uploads push off the first page stays listed. A kept row within the range the first page covers now,
 * but missing from it, no longer matches (a filter on status) and goes. Fresh rows win, newest first.
 */
export function joinBuildPages(first: Build[], older: Build[]): Build[] {
  const oldestFirst = first.length > 0 ? Math.min(...first.map((b) => b.number)) : Number.NEGATIVE_INFINITY;
  const byId = new Map(older.filter((b) => b.number < oldestFirst).map((b) => [b.id, b]));
  for (const b of first) byId.set(b.id, b);
  return [...byId.values()].sort((a, b) => b.number - a.number);
}
