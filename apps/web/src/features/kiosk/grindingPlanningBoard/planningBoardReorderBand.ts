import { planningBoardRankBand, type GrindingPlanningBoardBar, type GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

import { planningBoardItemResource } from './planningBoardItemResource';

/**
 * 並べ替えで2本の棒を同じ帯として扱うか。API の並べ替え(write.ts)と同じ帯で比べる:
 * 投入済みは特別納期の帯より前の別の帯になる。試し棒は自分の帯の決まりのまま(試し棒の順序で保存する)。
 */
export function samePlanningBoardReorderBand(left: GrindingPlanningBoardBar, right: GrindingPlanningBoardBar): boolean {
  const enteredBand = left.kind !== 'test' && right.kind !== 'test';
  return planningBoardRankBand(left, enteredBand) === planningBoardRankBand(right, enteredBand);
}

/** A lane holding test bars is saved as one mixed order; other lanes save the moved bar beside its target. */
export function reordersWithTestBars(item: GrindingPlanningBoardBar, target: GrindingPlanningBoardBar, testBars: readonly GrindingPlanningBoardTestBar[]) {
  return item.kind === 'test' || target.kind === 'test' ||
    testBars.some(bar => !bar.isCompleted && !bar.deletedAt && bar.resourceCd === planningBoardItemResource(item));
}

export const isPendingPlanningTestBar = (item: GrindingPlanningBoardBar) => item.itemId.startsWith('test:pending:');

/** Ranks that show `itemIds` in order at once. Test bars keep their stored rank until the save answers, so the others are spread around them. */
export function shownOrderRanks(itemIds: readonly string[], testBars: readonly GrindingPlanningBoardBar[], movedIds: readonly string[] = []): Map<string, number> {
  const stored = new Map(testBars.filter(bar => !movedIds.includes(bar.itemId)).map(bar => [bar.itemId, bar.alternateRank]));
  const fixed = itemIds.flatMap((id, index) => stored.get(id) == null ? [] : [{ index, rank: stored.get(id)! }]);
  if (!fixed.length || fixed.some((slot, n) => n > 0 && slot.rank <= fixed[n - 1]!.rank)) return new Map(itemIds.map((id, index) => [id, index + 1]));
  return new Map(itemIds.map((id, index) => {
    const next = fixed.find(slot => slot.index >= index), previous = fixed.filter(slot => slot.index < index).at(-1);
    if (next?.index === index) return [id, next.rank];
    if (!next) return [id, previous!.rank + index - previous!.index];
    if (!previous) return [id, next.rank - (next.index - index)];
    return [id, previous.rank + (next.rank - previous.rank) * (index - previous.index) / (next.index - previous.index)];
  }));
}
