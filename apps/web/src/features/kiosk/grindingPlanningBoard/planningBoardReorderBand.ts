import { planningBoardRankBand, type GrindingPlanningBoardBar } from '@raspi-system/shared-types';

/**
 * 並べ替えで2本の棒を同じ帯として扱うか。API の並べ替え(write.ts)と同じ帯で比べる:
 * 投入済みは特別納期の帯より前の別の帯になる。試し棒は自分の帯の決まりのまま(試し棒の順序で保存する)。
 */
export function samePlanningBoardReorderBand(left: GrindingPlanningBoardBar, right: GrindingPlanningBoardBar): boolean {
  const enteredBand = left.kind !== 'test' && right.kind !== 'test';
  return planningBoardRankBand(left, enteredBand) === planningBoardRankBand(right, enteredBand);
}
