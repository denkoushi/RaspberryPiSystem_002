import { uniqueNonEmpty } from '@raspi-system/shared-types';
/** 入力CDを順序どおり一意化する（順位ボードのスロット行と同等の運用）。 */
export function normalizeDistinctOrderedResourceCds(ordered: readonly string[]): string[] {
  return uniqueNonEmpty(ordered);
}

import { filterLeaderBoardSlotResourceCds } from './isLeaderBoardExcludedResourceSlotCd';

export { filterLeaderBoardSlotResourceCds };

/**
 * 並びのみ差し替え、スロット本数は固定。入力はサーバ順（手動順資源一覧）またはローカルの順序リスト。
 */
export function applyOrderedResourceCdsToSlots(
  slotCount: number,
  orderedCds: readonly string[]
): Array<string | null> {
  const uniq = filterLeaderBoardSlotResourceCds(normalizeDistinctOrderedResourceCds(orderedCds));
  const out = Array.from({ length: slotCount }, () => null as string | null);
  let i = 0;
  for (let s = 0; s < out.length && i < uniq.length; s += 1) {
    out[s] = uniq[i];
    i += 1;
  }
  return out;
}
