// The first index in [lo, hi) for which `before` is false.
export function lower(lo: number, hi: number, before: (i: number) => boolean) {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (before(mid)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
