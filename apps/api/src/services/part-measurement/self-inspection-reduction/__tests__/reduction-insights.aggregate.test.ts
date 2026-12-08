import { computeCpk, DEFAULT_SELF_INSPECTION_REDUCTION_POLICY, judgeSelfInspectionReduction, SELF_INSPECTION_CPK_CAP } from '@raspi-system/shared-types';
import { describe, expect, it } from 'vitest';

import {
  buildReductionPart,
  type ReductionActiveTemplateRow,
  medianSecondsPerPiece,
  type ReductionItemInfo,
  type ReductionSessionRow
} from '../reduction-insights.aggregate.js';
import {
  countTrailingPasses,
  detectDrift,
  measurementGapRatio,
  stableTemplateItemKey
} from '../reduction-stats.js';

const limits = { nominal: 10, lower: 9.9, upper: 10.1 };

describe('reduction stats', () => {
  it('detects drift only with enough values and a clear shift', () => {
    const stable = Array.from({ length: 30 }, (_, i) => 10 + (i % 2 ? 0.005 : -0.005));
    expect(detectDrift(stable, limits)).toBe(false);
    const shifted = [...Array.from({ length: 20 }, () => 10), ...Array.from({ length: 10 }, () => 10.04)];
    expect(detectDrift(shifted, limits)).toBe(true);
    expect(detectDrift(shifted.slice(-15), limits)).toBe(false);
  });

  it('counts trailing passes', () => {
    expect(countTrailingPasses([true, false, true, true])).toBe(2);
    expect(countTrailingPasses([true, true, false])).toBe(0);
    expect(countTrailingPasses([])).toBe(0);
  });

  it('expresses the operator/inspector gap as a share of the tolerance width', () => {
    expect(measurementGapRatio([{ operator: 10, inspector: 10.02 }], limits)).toBeCloseTo(0.1);
    expect(measurementGapRatio([], limits)).toBeNull();
  });

  it('matches items across template versions by their text', () => {
    expect(
      stableTemplateItemKey({ datumSurface: ' A ', measurementPoint: '外径  φ32', measurementLabel: '外径' })
    ).toBe('A|外径 φ32|外径');
  });
});

function item(id: string, overrides: Partial<ReductionItemInfo> = {}): ReductionItemInfo {
  return {
    templateItemId: id,
    sortOrder: 0,
    datumSurface: 'A',
    measurementPoint: '外径',
    measurementLabel: '外径',
    displayMarker: '1',
    unit: 'mm',
    decimalPlaces: 3,
    nominal: 10,
    lower: 9.9,
    upper: 10.1,
    depthMode: 'MEASURED',
    valueKind: 'NUMERIC',
    ...overrides
  };
}

function session(index: number, values: number[], templateItem = item('item-v1')): ReductionSessionRow {
  const completedAt = new Date(Date.UTC(2026, 8, 1 + index));
  return {
    id: `s${index}`,
    templateId: 'v1',
    fkojun: '',
    fhincd: 'MD00412163',
    fhinmei: 'シャフト',
    processGroup: 'CUTTING',
    resourceCd: '581',
    machineName: 'NL2500',
    plannedQuantity: 40,
    completedAt,
    level: { mode: 'full', fixedCount: null },
    operatorValues: values.map((value, i) => ({
      item: templateItem,
      value,
      judgement: null,
      measuredAt: new Date(completedAt.getTime() - (values.length - i) * 1000)
    })),
    inspectorPairs: [{ templateItemId: templateItem.templateItemId, operator: values[0] ?? null, inspector: (values[0] ?? 0) + 0.004, judgement: null }]
  };
}

const buildInsight = (input: Parameters<typeof buildReductionPart>[0]) => buildReductionPart(input).insight;

describe('buildReductionPart', () => {
  const base = { activeTemplates: [], changePoints: [], latestDecision: null, nonconformityCount: 0, periodDays: 90 };

  it('builds metrics for one part key across template versions', () => {
    const sessions = [
      session(0, [10.0, 10.01]),
      session(1, [9.99, 10.0], item('item-v2')),
      session(2, [10.02, 9.98], item('item-v2'))
    ];
    const insight = buildInsight({ ...base, sessions });
    expect(insight.items).toHaveLength(1);
    expect(insight.items[0]!.valueCount).toBe(6);
    expect(insight.metrics).toMatchObject({
      lotSize: 40,
      evaluable: true,
      sampleCount: 6,
      consecutivePassLots: 3,
      consecutivePassLotsSinceChangePoint: null,
      outOfToleranceCount: 0
    });
    expect(insight.metrics.measurementGapRatio).toBeCloseTo(0.02);
    expect(insight.lotsPerMonth).toBe(1);
  });

  it('marks lots with out-of-spec operator values as failed and breaks the streak', () => {
    const insight = buildInsight({
      ...base,
      sessions: [session(0, [10]), { ...session(1, [10.2]), inspectorPairs: [] }, session(2, [10])]
    });
    expect(insight.recentLots.map((lot) => lot.pass)).toEqual([true, false, true]);
    expect(insight.metrics).toMatchObject({ consecutivePassLots: 1, outOfToleranceCount: 1 });
  });

  it('uses only values measured against the latest limits', () => {
    const insight = buildInsight({
      ...base,
      sessions: [session(0, [10.0]), session(1, [10.0, 10.01], item('item-v2', { lower: 9.95, upper: 10.05 }))]
    });
    expect(insight.items[0]).toMatchObject({ lower: 9.95, upper: 10.05, valueCount: 2 });
  });

  it('1回の検査に同じ名前で違う番号の箇所があれば、その名前は番号ごとに分ける', () => {
    const first = item('p1', { displayMarker: '7' });
    const second = item('p2', { displayMarker: '8' });
    const both = session(0, [10.0, 10.01], first);
    both.operatorValues.push(...session(0, [10.05, 10.06], second).operatorValues);
    const insight = buildInsight({ ...base, sessions: [both, session(1, [10.02], first)] });
    expect(insight.items.map(({ marker, valueCount, point }) => ({ marker, valueCount, point }))).toEqual([
      { marker: '7', valueCount: 3, point: '外径' },
      { marker: '8', valueCount: 2, point: '外径' }
    ]);
    expect(insight.worstItemKey).toBe(insight.items[1]!.key);
  });

  it('版で番号が変わっただけの箇所は分けない', () => {
    const insight = buildInsight({
      ...base,
      sessions: [session(0, [10.0]), session(1, [10.01], item('item-v2', { displayMarker: '2' }))]
    });
    expect(insight.items).toHaveLength(1);
    expect(insight.items[0]!.valueCount).toBe(2);
  });

  it('U20: 公差内で同じ値が続く点を安定と判定する', () => {
    const { metrics } = buildInsight({ ...base, sessions: [session(0, Array<number>(40).fill(10))] });
    expect(metrics.worstCpk).toBe(SELF_INSPECTION_CPK_CAP);
    expect(judgeSelfInspectionReduction(metrics, DEFAULT_SELF_INSPECTION_REDUCTION_POLICY).checks.cpk).toBe('ok');
  });

  const currentPoint = item('item-v2', { lower: 9.95, upper: 10.05 });
  const newPoint = item('new-point', { measurementLabel: '厚さ', measurementPoint: '厚さ', sortOrder: 1 });
  const activeTemplate: ReductionActiveTemplateRow = {
    id: 'v2',
    fkojun: '',
    fhincd: 'MD00412163',
    processGroup: 'CUTTING',
    resourceCd: '581',
    version: 2,
    level: { mode: 'full', fixedCount: null },
    createdAt: new Date('2026-08-31'),
    items: [currentPoint]
  };

  it('同じ工順の有効版を共通版より先に使い、無ければ共通版を使う', () => {
    const dedicated = { ...activeTemplate, id: 'v3', fkojun: '10', version: 3 };
    const activeTemplates = [activeTemplate, dedicated];
    const onDedicated = { ...session(0, [10], currentPoint), templateId: 'v3', fkojun: '10' };
    expect(buildInsight({ ...base, activeTemplates, sessions: [onDedicated] }).templateId).toBe('v3');
    const onOtherRouting = { ...session(0, [10], currentPoint), templateId: 'v2', fkojun: '20' };
    expect(buildInsight({ ...base, activeTemplates, sessions: [onOtherRouting] }).templateId).toBe('v2');
  });

  it('U22: 検査員値が公差外なら作業者値が公差内でもロットが不合格になる', () => {
    const first = { ...session(0, [10], currentPoint), templateId: 'v2' };
    const inspected = { ...session(1, [10.049, 10.04], currentPoint), templateId: 'v2' };
    inspected.inspectorPairs[0]!.inspector = 10.051;
    const bothOutside = { ...session(2, [10.06, 10.07], currentPoint), templateId: 'v2' };
    const booleanFail = { ...session(3, [10], currentPoint), templateId: 'v2' };
    booleanFail.inspectorPairs.push({ templateItemId: 'boolean', operator: null, inspector: null, judgement: 'FAIL' });
    const insight = buildInsight({
      ...base,
      activeTemplates: [activeTemplate],
      sessions: [first, inspected, bothOutside, booleanFail]
    });
    expect(insight.metrics).toMatchObject({ outOfToleranceCount: 2, consecutivePassLots: 0, sampleCount: 6 });
    expect(insight.recentLots.map((lot) => lot.pass)).toEqual([true, false, false, false]);
    expect(insight.items[0]!.outOfToleranceCount).toBe(2);
    expect(insight.judgementFailCount).toBe(1);
  });

  it('U23: 旧版の完了が後でも現行版の公差と測定値を使う', () => {
    const current = { ...session(0, [10, 10.01], currentPoint), templateId: 'v2' };
    const old = session(1, [10.08, 10.09]);
    const insight = buildInsight({ ...base, activeTemplates: [activeTemplate], sessions: [current, old] });
    expect(insight.items[0]).toMatchObject({ lower: 9.95, upper: 10.05, valueCount: 2 });
    expect(insight.items[0]!.mean).toBeCloseTo(10.005);
    expect(insight.lotCount).toBe(1);
  });

  it('U24: 現行版のロットがない場合は旧版のサンプルで判定しない', () => {
    const old = session(0, Array.from({ length: 40 }, (_, i) => i % 2 ? 10 : 10.01));
    const insight = buildInsight({ ...base, activeTemplates: [activeTemplate], sessions: [old] });
    expect(insight.metrics).toMatchObject({ sampleCount: 0, consecutivePassLots: 0, worstCpk: null });
    expect(insight.lotCount).toBe(0);
    expect(insight.items[0]).toMatchObject({ valueCount: 0 });
  });

  it.each([0, 1])('U24: 新設の点が %i 件なら、他の点が必要件数に達していても保留する', (count) => {
    const current = {
      ...session(0, Array.from({ length: 40 }, (_, i) => i % 2 ? 10 : 10.01), currentPoint),
      templateId: 'v2'
    };
    current.operatorValues.push(...session(0, Array<number>(count).fill(10), newPoint).operatorValues);
    const insight = buildInsight({
      ...base,
      activeTemplates: [{ ...activeTemplate, items: [...activeTemplate.items, newPoint] }],
      sessions: [current]
    });
    expect(insight.items.map((point) => point.valueCount)).toEqual([40, count]);
    expect(insight.metrics.sampleCount).toBe(count);
    const policy = { ...DEFAULT_SELF_INSPECTION_REDUCTION_POLICY, requiredConsecutiveLots: 1 };
    expect(judgeSelfInspectionReduction(insight.metrics, policy).target).toBeNull();
  });

  it('summarizes the previous period only when its sessions are given', () => {
    const sessions = [session(3, [10.0, 10.01, 9.99])];
    expect(buildInsight({ ...base, sessions }).previousPeriod).toBeNull();
    expect(buildInsight({ ...base, sessions, previousSessions: [] }).previousPeriod).toBeNull();

    const previous = buildInsight({
      ...base,
      sessions,
      previousSessions: [session(0, [10.0, 10.04]), session(1, [9.96, 10.0])]
    }).previousPeriod!;
    expect(previous).toMatchObject({ sampleCount: 4, lotCount: 2 });
    expect(previous.worstCpk).toBeCloseTo(computeCpk([10.0, 10.04, 9.96, 10.0], limits)!);
  });

  it('counts the streak from the latest change point', () => {
    const insight = buildInsight({
      ...base,
      sessions: [session(0, [10]), session(1, [10]), session(2, [10])],
      changePoints: [
        {
          id: 'cp1',
          fhincd: 'MD00412163',
          processGroup: 'CUTTING',
          resourceCd: '581',
          kind: 'TOOL_CHANGE',
          occurredAt: new Date(Date.UTC(2026, 8, 2, 12)),
          recordedByName: '社員A'
        }
      ]
    });
    expect(insight.metrics.consecutivePassLotsSinceChangePoint).toBe(1);
    expect(insight.changePoints[0]).toMatchObject({ kind: 'TOOL_CHANGE', recordedByName: '社員A' });
  });

  it('is not evaluable when no numeric item has both limits', () => {
    const insight = buildInsight({
      ...base,
      sessions: [session(0, [10], item('x', { lower: null }))]
    });
    expect(insight.metrics).toMatchObject({ evaluable: false, worstCpk: null, sampleCount: 0 });
  });

  it.each([
    { scenario: 'the approved revision', id: 't1', day: 1, mode: 'full', fixedCount: null, awaitingRevision: true },
    { scenario: 'an older reactivated revision', id: 't2', day: 19, mode: 'fixed_count', fixedCount: 5, awaitingRevision: true },
    { scenario: 'a name-only revision', id: 't2', day: 21, mode: 'full', fixedCount: null, awaitingRevision: true },
    { scenario: 'a revision to the approved frequency', id: 't2', day: 21, mode: 'fixed_count', fixedCount: 5, awaitingRevision: false },
    { scenario: 'a revision to a different frequency', id: 't2', day: 21, mode: 'first_last', fixedCount: null, awaitingRevision: false },
    { scenario: 'a later revision with another count', id: 't3', day: 22, mode: 'fixed_count', fixedCount: 3, awaitingRevision: false }
  ] as const)('U82: sets awaitingRevision to $awaitingRevision for $scenario', ({
    id, day, mode, fixedCount, awaitingRevision
  }) => {
    const decidedAt = new Date(Date.UTC(2026, 8, 20));
    const decision = {
      id: 'd1',
      fhincd: 'MD00412163',
      processGroup: 'CUTTING' as const,
      resourceCd: '581',
      direction: 'REDUCE' as const,
      templateIdSnapshot: 't1',
      fromLevel: { mode: 'full' as const, fixedCount: null },
      toLevel: { mode: 'fixed_count' as const, fixedCount: 5 },
      decidedAt,
      approverName: '社員A'
    };
    const template = {
      id,
      fkojun: '',
      fhincd: 'MD00412163',
      processGroup: 'CUTTING' as const,
      resourceCd: '581',
      version: 3,
      level: { mode, fixedCount },
      createdAt: new Date(Date.UTC(2026, 8, day)),
      items: [item('item-v1')]
    };
    const insight = buildInsight({
      ...base,
      sessions: [session(0, [10])],
      activeTemplates: [template],
      latestDecision: decision
    });
    expect(insight.latestDecision?.awaitingRevision).toBe(awaitingRevision);
  });
});

describe('medianSecondsPerPiece', () => {
  it('uses intervals between confirmations inside each session', () => {
    const at = (seconds: number) => new Date(Date.UTC(2026, 8, 1, 8, 0, seconds));
    expect(
      medianSecondsPerPiece([
        { sessionId: 'a', occurredAt: at(0) },
        { sessionId: 'a', occurredAt: at(10) },
        { sessionId: 'a', occurredAt: at(30) },
        { sessionId: 'b', occurredAt: at(5) },
        { sessionId: 'b', occurredAt: at(20) }
      ])
    ).toBe(15);
    expect(medianSecondsPerPiece([])).toBeNull();
  });
});
