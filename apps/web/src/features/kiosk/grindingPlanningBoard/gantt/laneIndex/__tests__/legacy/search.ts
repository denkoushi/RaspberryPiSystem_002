// The five search loops as they were before `lower()` replaced them.

export function legacyLowerBound<T>(rows: T[], entry: T, compare: (a: T, b: T) => number) {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (compare(rows[mid]!, entry) < 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function legacyUpperBound<T>(rows: T[], value: number, key: (row: T) => number) {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (key(rows[mid]!) <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function legacyRequested(rows: number[], rank: number, size: number) {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid]! < rank) lo = mid + 1;
    else hi = mid;
  }
  return lo < rows.length && rows[lo]! < rank + size;
}

type Run = { offset: number; through: number; tree: { size: number } };
export function legacyFirstRun(runs: Run[], query: { offset: number } | { from: number }) {
  let lo = 0, hi = runs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1, run = runs[mid]!;
    if ('offset' in query ? run.offset + run.tree.size <= query.offset : run.through < query.from) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
