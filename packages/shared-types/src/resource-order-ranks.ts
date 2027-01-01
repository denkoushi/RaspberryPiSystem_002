export const MAX_ALTERNATE_RANK = 2_147_483_647;
export const CONTIGUOUS_RANKS = 10;
/** Finished orders keep ranks up to about 6,400 for years, so ranks below this are crowded. */
export const CROWDED_RANKS = 1 << 16;

/** Indexes of a longest subsequence that never decreases. Missing values are skipped. */
export function longestNonDecreasing(values: readonly (number | null | undefined)[]): number[] {
  // tails[k] ends a subsequence of length k + 1 with the smallest possible value.
  const tails: number[] = [], previous: number[] = [], kept: number[] = [];
  values.forEach((value, i) => {
    if (value == null) return;
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (values[tails[mid]]! <= value) lo = mid + 1;
      else hi = mid;
    }
    previous[i] = tails[lo - 1] ?? -1;
    tails[lo] = i;
  });
  for (let i = tails[tails.length - 1] ?? -1; i >= 0; i = previous[i]) kept.push(i);
  return kept;
}

/** Keeps as many of the current ranks as possible; the first `contiguous` rows always get 1, 2, 3... */
export function resourceOrderRanks(current: readonly (number | null)[], contiguous = 0): number[] {
  // Keeping rank at i leaves room for the intervening rows iff rank - i never decreases.
  const offsets = current.map((rank, i) => i < contiguous || rank == null || rank <= i ? null : rank - i);
  const ranks: number[] = [];
  for (const i of longestNonDecreasing(offsets)) ranks[i] = current[i]!;
  for (let i = 0; i < current.length; i++) {
    ranks[i] ??= (ranks[i - 1] ?? 0) + 1;
    if (ranks[i] > MAX_ALTERNATE_RANK) return current.map((_, index) => index + 1);
  }
  return ranks;
}
