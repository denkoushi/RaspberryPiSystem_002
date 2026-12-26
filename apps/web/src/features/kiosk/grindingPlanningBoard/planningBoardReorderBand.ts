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

export const holdsTestBars = (resources: readonly (string | null)[], testBars: readonly GrindingPlanningBoardTestBar[]) =>
  testBars.some(bar => !bar.isCompleted && !bar.deletedAt && resources.includes(bar.resourceCd));

/** A lane holding test bars is saved as one mixed order; other lanes save the moved bar beside its target. */
export function reordersWithTestBars(item: GrindingPlanningBoardBar, target: GrindingPlanningBoardBar, testBars: readonly GrindingPlanningBoardTestBar[]) {
  return item.kind === 'test' || target.kind === 'test' || holdsTestBars([planningBoardItemResource(item)], testBars);
}

export const isPendingPlanningTestBar = (item: GrindingPlanningBoardBar) => item.itemId.startsWith('test:pending:');
