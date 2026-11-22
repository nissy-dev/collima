export interface Range {
  start: number;
  end: number;
}

export function itemOffsets(heights: number[]): number[] {
  let total = 0;
  const offsets = [total];
  for (const height of heights) {
    total += height;
    offsets.push(total);
  }
  return offsets;
}

function firstIndexWhere(values: number[], predicate: (value: number) => boolean): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const value = values[mid];
    if (value === undefined || predicate(value)) high = mid;
    else low = mid + 1;
  }
  return low;
}

export function visibleRange(offsets: number[], top: number, height: number, overscan: number): Range {
  const count = offsets.length - 1;
  const firstEnd = firstIndexWhere(offsets.slice(1), (end) => end > top);
  const pastBottom = Math.min(
    count,
    firstIndexWhere(offsets, (start) => start >= top + height),
  );
  if (firstEnd >= pastBottom) return { start: firstEnd, end: firstEnd };
  return {
    start: Math.max(0, firstEnd - overscan),
    end: Math.min(count, pastBottom + overscan),
  };
}
