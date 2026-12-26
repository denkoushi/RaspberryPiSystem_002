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

// The entered band comes first. Only tests can precede the first ordinary bar.
export const enteredInSortedLane = (lane: readonly GrindingPlanningBoardBar[]) =>
  lane.find(bar => bar.kind !== 'test')?.entered === true;

export const holdsTestBars = (resources: readonly (string | null)[], testBars: readonly GrindingPlanningBoardTestBar[]) =>
  testBars.some(bar => !bar.isCompleted && !bar.deletedAt && resources.includes(bar.resourceCd));

/** Keep test neighbours in the drop and undo snapshots, even when both dragged bars are normal. */
export function reordersWithTestBars(item: GrindingPlanningBoardBar, target: GrindingPlanningBoardBar, testBars: readonly GrindingPlanningBoardTestBar[]) {
  return item.kind === 'test' || target.kind === 'test' || holdsTestBars([planningBoardItemResource(item)], testBars);
}

export const isPendingPlanningTestBar = (item: Pick<GrindingPlanningBoardBar, 'itemId'>) => item.itemId.startsWith('test:pending:');
