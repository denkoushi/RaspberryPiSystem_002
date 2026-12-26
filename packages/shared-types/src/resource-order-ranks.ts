export const MAX_ALTERNATE_RANK = 2_147_483_647;
export const CONTIGUOUS_RANKS = 10;

/** Keeps as many of the current ranks as possible; the first `contiguous` rows always get 1, 2, 3... */
export function resourceOrderRanks(current: readonly (number | null)[], contiguous = 0): number[] {
  // Keeping rank at i leaves room for the intervening rows iff rank - i never decreases.
  // tails[k] ends a subsequence of length k + 1 with the smallest possible offset.
  const tails: number[] = [];
  const previous: number[] = [];
  current.forEach((rank, i) => {
    if (i < contiguous || rank == null || rank <= i) return;
    const offset = rank - i;
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const j = tails[mid];
      if (current[j]! - j <= offset) lo = mid + 1;
      else hi = mid;
    }
    previous[i] = tails[lo - 1] ?? -1;
    tails[lo] = i;
  });

  const ranks: number[] = [];
  for (let i = tails[tails.length - 1] ?? -1; i >= 0; i = previous[i]!) ranks[i] = current[i]!;
  for (let i = 0; i < current.length; i++) {
    ranks[i] ??= (ranks[i - 1] ?? 0) + 1;
    if (ranks[i] > MAX_ALTERNATE_RANK) return current.map((_, index) => index + 1);
  }
  return ranks;
}
