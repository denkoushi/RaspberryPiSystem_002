import { DAY_MS } from '../../../lib/jst-date.js';
import { loadReductionParts } from '../../part-measurement/self-inspection-reduction/reduction-insights.service.js';
import { getSelfInspectionReductionPolicy } from '../../part-measurement/self-inspection-reduction/reduction-policy.service.js';
import { resolveJstDayRange } from '../../visualization/data-sources/_shared/data-source-utils.js';
import { buildSelfInspectionPartSummary, type SelfInspectionPartSummary } from './self-inspection.js';

export const WEEKLY_SUMMARY_PERIOD_DAYS = 90;

export type SelfInspectionSummary = {
  periodDays: number;
  policy: { cpkThreshold: number; minimumSampleCount: number; requiredConsecutiveLots: number };
  parts: SelfInspectionPartSummary[];
};

/** 自主検査の品目ごとの集計(読み取り専用)。送る日の前日までの90日分、今週はそのうち最後の7日。 */
export async function loadSelfInspectionSummary(sendDateYmd: string): Promise<SelfInspectionSummary> {
  const until = resolveJstDayRange(sendDateYmd).start;
  const [parts, policy] = await Promise.all([
    loadReductionParts({
      since: new Date(until.getTime() - WEEKLY_SUMMARY_PERIOD_DAYS * DAY_MS),
      until,
      periodDays: WEEKLY_SUMMARY_PERIOD_DAYS,
    }),
    getSelfInspectionReductionPolicy(),
  ]);
  const weekStart = new Date(until.getTime() - 7 * DAY_MS);
  return {
    periodDays: WEEKLY_SUMMARY_PERIOD_DAYS,
    policy: {
      cpkThreshold: policy.cpkThreshold,
      minimumSampleCount: policy.minimumSampleCount,
      requiredConsecutiveLots: policy.requiredConsecutiveLots,
    },
    parts: parts.map((part) => buildSelfInspectionPartSummary(part, policy, weekStart)),
  };
}
