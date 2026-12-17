import { DEFAULT_SELF_INSPECTION_REDUCTION_POLICY } from '@raspi-system/shared-types';
import { describe, expect, it } from 'vitest';

import {
  buildReductionPart,
  type ReductionActiveTemplateRow,
  type ReductionItemInfo,
  type ReductionSessionRow,
} from '../../../part-measurement/self-inspection-reduction/reduction-insights.aggregate.js';
import { aggregateInventoryUsage, inventoryPeriod } from '../inventory-usage.js';
import { buildWeeklySummaryPageData } from '../page-data.js';
import { buildSelfInspectionPartSummary } from '../self-inspection.js';

const item = (marker: string, overrides: Partial<ReductionItemInfo> = {}): ReductionItemInfo => ({
  templateItemId: `item-${marker}`,
  sortOrder: Number(marker),
  datumSurface: 'A',
  measurementPoint: 'ピッチ',
  measurementLabel: 'ピッチ',
  displayMarker: marker,
  unit: 'mm',
  decimalPlaces: 3,
  nominal: 10,
  lower: 9.9,
  upper: 10.1,
  depthMode: 'MEASURED',
  valueKind: 'NUMERIC',
  ...overrides,
});

const session = (day: string, measured: Array<[ReductionItemInfo, number]>): ReductionSessionRow => ({
  id: day,
  templateId: 'template-1',
  fkojun: '',
  fhincd: 'MD000000001',
  fhinmei: 'サドル',
  processGroup: 'CUTTING',
  resourceCd: '021',
  machineName: 'ＤＡＤ３３５０',
  plannedQuantity: 4,
  completedAt: new Date(`${day}T10:00:00+09:00`),
  level: { mode: 'full', fixedCount: null },
  operatorValues: measured.map(([target, value]) => ({
    item: target,
    value,
    judgement: null,
    measuredAt: new Date(`${day}T09:00:00+09:00`),
  })),
  inspectorPairs: [],
});

const summarize = (sessions: ReductionSessionRow[], activeTemplates: ReductionActiveTemplateRow[] = []) =>
  buildSelfInspectionPartSummary(
    buildReductionPart({
      sessions,
      activeTemplates,
      changePoints: [],
      latestDecision: null,
      nonconformityCount: 0,
      periodDays: 90,
    }),
    DEFAULT_SELF_INSPECTION_REDUCTION_POLICY,
    new Date('2026-11-30T00:00:00+09:00'),
  );

describe('buildSelfInspectionPartSummary', () => {
  it('同じ名前の箇所には図面の番号を付け、判定を決めた箇所の名前にも使う', () => {
    const summary = summarize([
      session('2026-11-20', [[item('7'), 10], [item('21'), 10.08]]),
      session('2026-11-21', [[item('7'), 10.01], [item('21'), 10.06]]),
    ]);
    expect(summary.items.map((entry) => entry.name)).toEqual(['ピッチ ⑦', 'ピッチ ㉑']);
    expect(summary.worstItemName).toBe('ピッチ ㉑');
    expect(summary.machineName).toBe('DAD3350');
  });

  it('判定と同じ現行版の点・ロットを使い、検査員の公差外をロット別にも数える', () => {
    const measured = item('1');
    const current = item('1', { upper: 10.05 });
    const first = session('2026-11-29', [[measured, 10]]);
    const second = session('2026-11-30', [[measured, 10.01], [item('2', { valueKind: 'BOOLEAN' }), 1]]);
    second.inspectorPairs.push({ templateItemId: current.templateItemId, operator: 10.01, inspector: 10.06, judgement: null });
    const old = { ...session('2026-11-28', [[item('3'), 12]]), templateId: 'old' };
    const summary = summarize([old, first, second], [{
      id: first.templateId, fhincd: first.fhincd, processGroup: first.processGroup, fkojun: first.fkojun,
      resourceCd: first.resourceCd, version: 2, level: first.level, createdAt: first.completedAt, items: [current],
    }]);
    expect(summary.lots.map(({ thisWeek, valueCount, outOfToleranceCount }) => [thisWeek, valueCount, outOfToleranceCount])).toEqual([
      [false, 1, 0],
      [true, 1, 1],
    ]);
    expect(summary.insight).toMatchObject({ lotCount: 2, metrics: { sampleCount: 2, outOfToleranceCount: 1 } });
    const data = buildWeeklySummaryPageData({
      self: { periodDays: 90, policy: DEFAULT_SELF_INSPECTION_REDUCTION_POLICY, parts: [summary] },
      inventory: aggregateInventoryUsage([], [], inventoryPeriod('2026-12-01').end),
      coverage: { machines: [] },
      daily: { days: [], machines: [], riggings: [], instruments: [] },
    }, '2026-12-01', new Map());
    const part = data.self.parts[0]!;
    expect(part.lotList.map(({ at }) => at)).toEqual([first.completedAt.toISOString(), second.completedAt.toISOString()]);
    expect(part.items).toHaveLength(1);
    expect(part.items[0]).toMatchObject({
      hi: 10.05, cpk: part.worstCpk, oot: 1, pts: [{ v: 10, lot: 0 }, { v: 10.01, lot: 1 }],
    });
  });

  it('続けて合格の数は、判定と同じく変化点から数え直した値にする', () => {
    const sessions = ['2026-11-18', '2026-11-19', '2026-11-25'].map((day) => session(day, [[item('1'), 10]]));
    const part = buildReductionPart({
      sessions, activeTemplates: [], changePoints: [], latestDecision: null, nonconformityCount: 0, periodDays: 90,
    });
    const metrics = { ...part.insight.metrics, consecutivePassLots: 3, consecutivePassLotsSinceChangePoint: 1 };
    const build = (resetStreakOnChangePoint: boolean) =>
      buildSelfInspectionPartSummary(
        { ...part, insight: { ...part.insight, metrics } },
        { ...DEFAULT_SELF_INSPECTION_REDUCTION_POLICY, resetStreakOnChangePoint },
        new Date('2026-11-30T00:00:00+09:00'),
      );
    expect([build(true).streak, build(false).streak]).toEqual([1, 3]);
  });

  it('Cpk を計算できる箇所が無ければ、判定を決めた箇所も無い', () => {
    expect(summarize([session('2026-11-30', [[item('1'), 10]])]).worstItemName).toBeNull();
  });
});
