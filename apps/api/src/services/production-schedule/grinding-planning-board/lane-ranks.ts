import { CONTIGUOUS_RANKS, MAX_ALTERNATE_RANK } from '@raspi-system/shared-types';

const BASE = 1 << 20;
const GAP = 1 << 16;
const STEP = 4096;
// Larger updates invalidate every lane.
const WINDOW = 20;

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
  const changed = new Set<number>();
  for (let i = 0; i < end; i++) {
    if (ranks[i] !== null) continue;
    let from = i, to = i + 1, right = true;
    for (;;) {
      while (to < end && ranks[to] === null) to++;
      if (to - from > WINDOW) return spread();
      const low = Math.max(CONTIGUOUS_RANKS, ranks[from - 1] ?? 0);
      const high = ranks[to];
      const room = high == null ? (MAX_ALTERNATE_RANK - low) / (to - from) : (high - low) / (to - from + 1);
      const step = Math.min(STEP, Math.floor(room));
      if (step >= 64) {
        for (let k = from; k < to; k++) {
          ranks[k] = low + step * (k - from + 1);
          changed.add(k);
        }
        if (changed.size > WINDOW) return spread();
        break;
      }
      if (to < end && (right || !from)) to++;
      else if (from) from--;
      else return spread();
      right = !right;
    }
    i = to - 1;
  }
  return ranks;
}
