import {
  isUpperOnlyTolerance,
  judgeSelfInspectionReduction,
  selfInspectionReductionLevelLabel,
  type SelfInspectionReductionChecks,
  type SelfInspectionReductionPolicy,
  type SelfInspectionReductionVerdict,
} from '@raspi-system/shared-types';

import {
  type buildReductionPart,
  type ReductionItemMeasurements,
  type ReductionPartInsightDto,
} from '../../part-measurement/self-inspection-reduction/reduction-insights.aggregate.js';
import { normalizeMachineNameForCompare } from '../../production-schedule/machine-name-compare.js';

export type SelfInspectionItemSummary = ReductionItemMeasurements['item'] &
  Pick<ReductionItemMeasurements, 'points' | 'pairs' | 'gapRatio'> & {
  /** 測定箇所の名前。同じ名前が複数あるときは図面の番号を付ける。 */
  name: string;
  oneSided: boolean;
};

export type SelfInspectionPartSummary = {
  insight: ReductionPartInsightDto;
  machineName: string | null;
  levelLabel: string;
  targetLabel: string | null;
  verdict: SelfInspectionReductionVerdict;
  checks: SelfInspectionReductionChecks;
  /** 判定に使った連続合格(設定により変化点から数え直した値)。 */
  streak: number;
  /** 判定を決めている測定箇所。Cpk を計算できる箇所が無ければ null。 */
  worstItemName: string | null;
  items: SelfInspectionItemSummary[];
  lots: Array<{ completedAt: Date; quantity: number; thisWeek: boolean; valueCount: number; outOfToleranceCount: number }>;
};

/** 図面の番号を丸数字にする。丸数字の無い番号はそのまま返す。 */
function circledMarker(marker: string | null): string {
  const text = marker?.trim() ?? '';
  if (!/^\d+$/.test(text)) return text;
  const n = Number(text);
  if (n >= 1 && n <= 20) return String.fromCharCode(0x2460 + n - 1);
  if (n >= 21 && n <= 35) return String.fromCharCode(0x3251 + n - 21);
  return text;
}

export function buildSelfInspectionPartSummary(
  { insight, measurements, lots }: ReturnType<typeof buildReductionPart>,
  policy: SelfInspectionReductionPolicy,
  weekStart: Date,
): SelfInspectionPartSummary {
  const judgement = judgeSelfInspectionReduction(insight.metrics, policy);
  const items = measurements.map(
    ({ item, splitByMarker, points, pairs, gapRatio }): SelfInspectionItemSummary => ({
      ...item,
      points,
      pairs,
      gapRatio,
      name: splitByMarker ? `${item.point} ${circledMarker(item.marker)}`.trim() : item.point,
      oneSided: isUpperOnlyTolerance(item),
    }),
  );
  return {
    insight,
    machineName: insight.machineName == null ? null : normalizeMachineNameForCompare(insight.machineName),
    levelLabel: selfInspectionReductionLevelLabel(insight.metrics.level),
    targetLabel: judgement.target ? selfInspectionReductionLevelLabel(judgement.target) : null,
    verdict: judgement.verdict,
    checks: judgement.checks,
    streak: judgement.effectiveConsecutivePassLots,
    worstItemName: items.find((item) => item.key === insight.worstItemKey && item.cpk != null)?.name ?? null,
    items,
    lots: lots.map(({ completedAt, quantity, valueCount, outOfToleranceCount }) => ({
      completedAt,
      quantity,
      thisWeek: completedAt >= weekStart,
      valueCount,
      outOfToleranceCount,
    })),
  };
}
