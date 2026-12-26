import { CONTIGUOUS_RANKS, MAX_ALTERNATE_RANK } from '@raspi-system/shared-types';

const BASE = 1 << 20;
const GAP = 1 << 16;
const STEP = 4096;
const MIN_STEP = 64;
// Finished orders keep ranks up to about 6,400 for years, so ranks below this are crowded.
const CROWDED = 1 << 16;
// The lane triggers mark every lane once the changed bars and their lanes pass 20 together.
const WINDOW = 16;
// Marks every lane, but is still far cheaper than renumbering a long one.
const WIDE_WINDOW = 100;

/** Checking who uses these ranks would read many finished bars. */
export function crowdedRanks(first: number, last: number) {
  return first < CROWDED && last - first > MIN_STEP;
}

export function placementRanks(after: number | null, before: number | null, count: number) {
  if (after === null && before === null) return null;
  const step = after === null || before === null ? STEP : Math.min(STEP, Math.floor((before - after) / (count + 1)));
  const first = after === null ? before! - step * count : after + step;
  if (step < 1 || first <= CONTIGUOUS_RANKS || first + step * (count - 1) > MAX_ALTERNATE_RANK) return null;
  return Array.from({ length: count }, (_, i) => first + step * i);
}

type Bar = { itemId: string; alternateRank?: number | null };

export function gappedOrderRanks(bars: readonly Bar[], moved: ReadonlySet<string>, version: number) {
  const ranks = bars.map(bar => moved.has(bar.itemId) ? null : bar.alternateRank ?? null);
  // Leave the unranked tail in due-date order.
  let end = bars.length;
  while (end && ranks[end - 1] == null && !moved.has(bars[end - 1]!.itemId)) end--;
  const spread = () => {
    const gap = Math.min(GAP, Math.floor((MAX_ALTERNATE_RANK - BASE) / end));
    const start = BASE + (version * 7919) % gap;
    return ranks.map((rank, i) => i < end ? start + gap * i : rank);
  };
  // The window up to `limit` bars that leaves the widest step, or the smallest one that reaches STEP.
  const widest = (start: number, stop: number, limit: number) => {
    let best: { from: number; to: number; low: number; step: number; score: number } | undefined;
    for (let size = stop - start; size <= Math.max(limit, stop - start); size++) {
      for (let from = Math.max(0, stop - size); from <= start && from + size <= end; from++) {
        const to = from + size, high = to < end ? ranks[to] : MAX_ALTERNATE_RANK + 1;
        if (high == null) continue;
        const left = from ? ranks[from - 1]! : 0;
        const low = left < CROWDED && high - CROWDED >= MIN_STEP * (size + 1) ? CROWDED : Math.max(CONTIGUOUS_RANKS, left);
        const step = Math.min(STEP, Math.floor((high - low) / (size + 1)));
        if (step < MIN_STEP) continue;
        // Taking a short head out of the crowded ranks lets the next save beside it skip the lane.
        const clear = low >= CROWDED && (!from || left >= CROWDED);
        const score = clear ? STEP + step : step;
        if (score > (best?.score ?? 0)) best = { from, to, low, step, score };
        if (score === 2 * STEP) return best;
      }
    }
    return best;
  };
  let rewritten = 0;
  for (let i = 0; i < end; i++) {
    if (ranks[i] !== null) continue;
    let stop = i + 1;
    while (stop < end && ranks[stop] === null) stop++;
    const window = widest(i, stop, WINDOW) ?? widest(i, stop, WIDE_WINDOW);
    if (!window) return spread();
    for (let k = window.from; k < window.to; k++) {
      if (ranks[k] !== null) rewritten++;
      ranks[k] = window.low + window.step * (k - window.from + 1);
    }
    if (rewritten > WIDE_WINDOW) return spread();
    i = window.to - 1;
  }
  return ranks;
}
