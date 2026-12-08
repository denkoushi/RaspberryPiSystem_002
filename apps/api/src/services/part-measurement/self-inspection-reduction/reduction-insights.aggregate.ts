import {
  computeCpk,
  mean,
  sampleStandardDeviation,
  type SelfInspectionReductionLevel,
  type SelfInspectionReductionMetrics,
  type ToleranceLimits,
  isSameSelfInspectionLevel
} from '@raspi-system/shared-types';

import {
  countTrailingPasses,
  detectDrift,
  isOutOfTolerance,
  measurementGapRatio,
  median,
  stableTemplateItemKey
} from './reduction-stats.js';
import { pickByTemplateFkojunPreference } from '../template-fkojun-preference.js';

/** 画面に返す測定値の最大個数（直近分）。統計は期間内の全件で計算する。 */
export const REDUCTION_RESPONSE_VALUE_LIMIT = 60;
/** 画面に返すロット合否の最大個数（直近分）。 */
export const REDUCTION_RECENT_LOT_LIMIT = 20;

export type ReductionProcessGroup = 'CUTTING' | 'GRINDING';
export type ReductionProcessGroupDto = 'cutting' | 'grinding';

export type ReductionItemInfo = {
  templateItemId: string;
  sortOrder: number;
  datumSurface: string;
  measurementPoint: string;
  measurementLabel: string;
  displayMarker: string | null;
  unit: string | null;
  decimalPlaces: number;
  nominal: number | null;
  lower: number | null;
  upper: number | null;
  depthMode: string;
  valueKind: string;
};

export type ReductionSessionRow = {
  id: string;
  templateId: string;
  fkojun: string;
  fhincd: string;
  fhinmei: string;
  processGroup: ReductionProcessGroup;
  resourceCd: string;
  machineName: string | null;
  plannedQuantity: number;
  completedAt: Date;
  level: SelfInspectionReductionLevel;
  operatorValues: Array<{
    item: ReductionItemInfo;
    value: number | null;
    judgement: 'PASS' | 'FAIL' | null;
    measuredAt: Date;
  }>;
  inspectorPairs: Array<{ templateItemId: string; operator: number | null; inspector: number | null; judgement: 'PASS' | 'FAIL' | null }>;
};

export type ReductionActiveTemplateRow = {
  id: string;
  fhincd: string;
  processGroup: ReductionProcessGroup;
  resourceCd: string;
  fkojun: string;
  version: number;
  level: SelfInspectionReductionLevel;
  createdAt: Date;
  items: ReductionItemInfo[];
};

export type ReductionChangePointRow = {
  id: string;
  fhincd: string;
  processGroup: ReductionProcessGroup;
  resourceCd: string;
  kind: string;
  occurredAt: Date;
  recordedByName: string;
};

export type ReductionDecisionRow = {
  id: string;
  fhincd: string;
  processGroup: ReductionProcessGroup;
  resourceCd: string;
  direction: 'REDUCE' | 'RESTORE';
  templateIdSnapshot: string | null;
  fromLevel: SelfInspectionReductionLevel;
  toLevel: SelfInspectionReductionLevel;
  decidedAt: Date;
  approverName: string;
};

export type ReductionPartKeyDto = {
  fhincd: string;
  processGroup: ReductionProcessGroupDto;
  resourceCd: string;
};

export type ReductionItemDto = {
  key: string;
  label: string;
  point: string;
  marker: string | null;
  unit: string | null;
  decimalPlaces: number;
  nominal: number | null;
  lower: number;
  upper: number;
  valueCount: number;
  mean: number | null;
  standardDeviation: number | null;
  cpk: number | null;
  drift: boolean;
  outOfToleranceCount: number;
  values: Array<{ value: number; measuredAt: string }>;
};

export type ReductionPartInsightDto = {
  key: ReductionPartKeyDto;
  fhinmei: string;
  machineName: string | null;
  templateId: string | null;
  templateVersion: number | null;
  lotCount: number;
  lotsPerMonth: number;
  recentLots: Array<{ pass: boolean; completedAt: string }>;
  metrics: SelfInspectionReductionMetrics;
  items: ReductionItemDto[];
  worstItemKey: string | null;
  judgementFailCount: number;
  /** ひとつ前の同じ長さの期間の指標。全体の傾向を比べるために使う。記録がなければ null。 */
  previousPeriod: { worstCpk: number | null; sampleCount: number; lotCount: number } | null;
  changePoints: Array<{ id: string; kind: string; occurredAt: string; recordedByName: string }>;
  latestDecision: {
    id: string;
    direction: 'reduce' | 'restore';
    fromLevel: SelfInspectionReductionLevel;
    toLevel: SelfInspectionReductionLevel;
    decidedAt: string;
    approverName: string;
    /** 承認後に変更元と異なる頻度の版が有効になっていない。 */
    awaitingRevision: boolean;
  } | null;
};

export function partKeyString(key: { fhincd: string; processGroup: string; resourceCd: string }): string {
  return `${key.fhincd}\u0000${key.processGroup}\u0000${key.resourceCd}`;
}

function toDtoProcessGroup(group: ReductionProcessGroup): ReductionProcessGroupDto {
  return group === 'GRINDING' ? 'grinding' : 'cutting';
}

function limitsOf(item: ReductionItemInfo): ToleranceLimits | null {
  if (item.valueKind !== 'NUMERIC') return null;
  if (item.depthMode.toUpperCase() === 'THROUGH') return null;
  if (item.lower == null || item.upper == null) return null;
  const lower = Math.min(item.lower, item.upper);
  const upper = Math.max(item.lower, item.upper);
  return upper > lower ? { lower, upper } : null;
}

type ItemAccumulator = {
  key: string;
  item: ReductionItemInfo;
  limits: ToleranceLimits;
  points: ReductionItemMeasurements['points'];
  pairs: ReductionItemMeasurements['pairs'];
  outOfToleranceCount: number;
};

export type ReductionItemMeasurements = {
  item: Omit<ReductionItemDto, 'values'>;
  /** 同じ名前の箇所が複数あり、図面の番号で分けたもの。 */
  splitByMarker: boolean;
  gapRatio: number | null;
  /** 測定時刻の古い順。lot は sessions の何番目か。 */
  points: Array<{ value: number; measuredAt: Date; lot: number }>;
  pairs: Array<{ operator: number; inspector: number }>;
};

/** 1回の検査に同じ名前で違う番号の箇所があれば、その名前は番号ごとに分ける。版で番号が変わっただけのものは分けない。 */
function findItemKeysSplitByMarker(itemGroups: ReadonlyArray<readonly ReductionItemInfo[]>): Set<string> {
  const split = new Set<string>();
  for (const items of itemGroups) {
    const markerByKey = new Map<string, string | null>();
    for (const item of items) {
      const key = stableTemplateItemKey(item);
      if (!markerByKey.has(key)) markerByKey.set(key, item.displayMarker);
      else if (markerByKey.get(key) !== item.displayMarker) split.add(key);
    }
  }
  return split;
}

/**
 * 期間内の完了ロットを測定箇所ごとに束ねる。sessions は完了時刻の古い順であること。
 * 現行版の項目があれば未測定の箇所も含める。過去期間の集計では同じ項目を版をまたいで束ねる。
 */
function aggregateReductionMeasurements(
  sessions: readonly ReductionSessionRow[],
  activeTemplates: readonly ReductionActiveTemplateRow[]
) {
  const itemGroups = activeTemplates.length
    ? activeTemplates.map((template) => template.items)
    : sessions.map((session) => session.operatorValues.map(({ item }) => item));
  const splitKeys = findItemKeysSplitByMarker(itemGroups);
  const keyOf = (item: ReductionItemInfo): string => {
    const key = stableTemplateItemKey(item);
    return splitKeys.has(key) ? `${key}#${item.displayMarker ?? ''}` : key;
  };

  const accumulators = new Map<string, ItemAccumulator>();
  const activeItemsById = activeTemplates.length ? new Map<string, ItemAccumulator>() : null;
  for (const items of itemGroups) {
    for (const item of items) {
      const limits = limitsOf(item);
      if (!limits) continue;
      const baseKey = keyOf(item);
      const key = activeItemsById && accumulators.has(baseKey) ? `${baseKey}#${item.templateItemId}` : baseKey;
      const acc = { key, item, limits, points: [], pairs: [], outOfToleranceCount: 0 };
      accumulators.set(key, acc);
      activeItemsById?.set(item.templateItemId, acc);
    }
  }

  let outOfToleranceCount = 0;
  let judgementFailCount = 0;

  const lots = sessions.map((session, lot) => {
    let pass = true;
    let valueCount = 0;
    const outOfToleranceItems = new Map<string, ItemAccumulator | undefined>();
    const operatorItemsById = new Map<string, { limits: ToleranceLimits; acc: ItemAccumulator | undefined }>();
    for (const row of session.operatorValues) {
      if (row.judgement === 'FAIL') {
        pass = false;
        judgementFailCount += 1;
      }
      const id = row.item.templateItemId;
      const acc = activeItemsById ? activeItemsById.get(id) : accumulators.get(keyOf(row.item));
      const limits = activeItemsById ? acc?.limits : limitsOf(row.item);
      if (!limits || !acc) continue;
      const matchesLimits = acc.limits.lower === limits.lower && acc.limits.upper === limits.upper;
      if (!activeItemsById) operatorItemsById.set(id, { limits, acc: matchesLimits ? acc : undefined });
      if (row.value == null) continue;
      if (isOutOfTolerance(row.value, limits)) outOfToleranceItems.set(id, matchesLimits ? acc : undefined);
      if (matchesLimits) {
        acc.points.push({ value: row.value, measuredAt: row.measuredAt, lot });
        valueCount += 1;
      }
    }
    for (const pair of session.inspectorPairs) {
      if (pair.judgement === 'FAIL') {
        pass = false;
        judgementFailCount += 1;
      }
      const id = pair.templateItemId;
      const activeItem = activeItemsById?.get(id);
      const { limits, acc } = activeItem
        ? { limits: activeItem.limits, acc: activeItem }
        : (operatorItemsById.get(id) ?? {});
      if (!limits || pair.inspector == null) continue;
      if (isOutOfTolerance(pair.inspector, limits)) outOfToleranceItems.set(id, acc);
      if (pair.operator != null) acc?.pairs.push({ operator: pair.operator, inspector: pair.inspector });
    }
    for (const acc of outOfToleranceItems.values()) {
      if (acc) acc.outOfToleranceCount += 1;
    }
    outOfToleranceCount += outOfToleranceItems.size;
    return {
      completedAt: session.completedAt,
      quantity: session.plannedQuantity,
      pass: pass && outOfToleranceItems.size === 0,
      valueCount,
      outOfToleranceCount: outOfToleranceItems.size
    };
  });

  const items = [...accumulators.values()]
    .filter((acc) => activeItemsById || acc.points.length > 0)
    .sort((a, b) => a.item.sortOrder - b.item.sortOrder)
    .map((acc): ReductionItemMeasurements => {
      const points = [...acc.points].sort((a, b) => a.measuredAt.getTime() - b.measuredAt.getTime());
      const values = points.map((point) => point.value);
      return {
        item: {
          key: acc.key,
          label: acc.item.measurementLabel,
          point: acc.item.measurementPoint,
          marker: acc.item.displayMarker,
          unit: acc.item.unit,
          decimalPlaces: acc.item.decimalPlaces,
          nominal: acc.item.nominal,
          lower: acc.limits.lower,
          upper: acc.limits.upper,
          valueCount: values.length,
          mean: mean(values),
          standardDeviation: sampleStandardDeviation(values),
          cpk: computeCpk(values, { ...acc.limits, nominal: acc.item.nominal }),
          drift: detectDrift(values, acc.limits),
          outOfToleranceCount: acc.outOfToleranceCount
        },
        splitByMarker: splitKeys.has(stableTemplateItemKey(acc.item)),
        gapRatio: measurementGapRatio(acc.pairs, acc.limits),
        points,
        pairs: acc.pairs
      };
    });

  return { items, lots, outOfToleranceCount, judgementFailCount };
}

/**
 * 1つの品番×工程×資源について、期間内の完了ロットから指標を作る。
 * sessions は完了時刻の古い順であること。
 */
export function buildReductionPart(input: {
  sessions: readonly ReductionSessionRow[];
  /** ひとつ前の期間の完了ロット（古い順）。渡さなければ previousPeriod は null。 */
  previousSessions?: readonly ReductionSessionRow[];
  activeTemplates: readonly ReductionActiveTemplateRow[];
  changePoints: readonly ReductionChangePointRow[];
  latestDecision: ReductionDecisionRow | null;
  nonconformityCount: number;
  periodDays: number;
}): {
  insight: ReductionPartInsightDto;
  measurements: ReductionItemMeasurements[];
  lots: ReturnType<typeof aggregateReductionMeasurements>['lots'];
} {
  const { activeTemplates } = input;
  const activeTemplateIds = new Set(activeTemplates.map(({ id }) => id));
  const sessions = activeTemplates.length
    ? input.sessions.filter((session) => activeTemplateIds.has(session.templateId))
    : input.sessions;
  const latest = sessions.at(-1) ?? input.sessions.at(-1)!;
  // 図面解決と同じく、同じ工順の有効版を優先し、工順未設定はその次に探す。
  const activeTemplate = pickByTemplateFkojunPreference(latest.fkojun, (fk) =>
    activeTemplates.find((template) => template.fkojun === fk)
  );
  const { items: measurements, lots, outOfToleranceCount, judgementFailCount } =
    aggregateReductionMeasurements(sessions, activeTemplates);
  const items: ReductionItemDto[] = measurements.map(({ item, points }) => ({
    ...item,
    values: points
      .slice(-REDUCTION_RESPONSE_VALUE_LIMIT)
      .map((point) => ({ value: point.value, measuredAt: point.measuredAt.toISOString() }))
  }));

  const withCpk = items.filter((item) => item.cpk != null);
  const worst = withCpk.length
    ? withCpk.reduce((min, item) => (item.cpk! < min.cpk! ? item : min))
    : (items[0] ?? null);

  const gapRatios = measurements
    .map((measurement) => measurement.gapRatio)
    .filter((ratio): ratio is number => ratio != null);

  const changePoints = [...input.changePoints].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  const lastChangePoint = changePoints[changePoints.length - 1] ?? null;
  const consecutivePassLotsSinceChangePoint = lastChangePoint
    ? countTrailingPasses(
        lots
          .filter(({ completedAt }) => completedAt.getTime() > lastChangePoint.occurredAt.getTime())
          .map(({ pass }) => pass)
      )
    : null;

  const level = activeTemplate?.level ?? latest.level;
  const lotSize = Math.max(Math.round(median(sessions.map((session) => session.plannedQuantity)) ?? 1), 1);

  const metrics: SelfInspectionReductionMetrics = {
    level,
    lotSize,
    evaluable: items.length > 0,
    worstCpk: worst?.cpk ?? null,
    sampleCount: items.length ? Math.min(...items.map((item) => item.valueCount)) : 0,
    consecutivePassLots: countTrailingPasses(lots.map(({ pass }) => pass)),
    consecutivePassLotsSinceChangePoint,
    drift: items.some((item) => item.drift),
    measurementGapRatio: gapRatios.length ? Math.max(...gapRatios) : null,
    outOfToleranceCount,
    nonconformityCount: input.nonconformityCount
  };

  const previous = input.previousSessions?.length
    ? buildReductionPart({
        sessions: input.previousSessions,
        activeTemplates,
        changePoints: [],
        latestDecision: null,
        nonconformityCount: 0,
        periodDays: input.periodDays
      }).insight
    : null;

  const decision = input.latestDecision;
  const insight: ReductionPartInsightDto = {
    key: {
      fhincd: latest.fhincd,
      processGroup: toDtoProcessGroup(latest.processGroup),
      resourceCd: latest.resourceCd
    },
    fhinmei: latest.fhinmei,
    machineName: latest.machineName,
    templateId: activeTemplate?.id ?? null,
    templateVersion: activeTemplate?.version ?? null,
    lotCount: sessions.length,
    lotsPerMonth: (sessions.length / Math.max(input.periodDays, 1)) * 30,
    recentLots: lots
      .slice(-REDUCTION_RECENT_LOT_LIMIT)
      .map(({ pass, completedAt }) => ({ pass, completedAt: completedAt.toISOString() })),
    metrics,
    items,
    worstItemKey: worst?.key ?? null,
    judgementFailCount,
    previousPeriod: previous?.lotCount
      ? {
          worstCpk: previous.metrics.worstCpk,
          sampleCount: previous.metrics.sampleCount,
          lotCount: previous.lotCount
        }
      : null,
    changePoints: changePoints.map((point) => ({
      id: point.id,
      kind: point.kind,
      occurredAt: point.occurredAt.toISOString(),
      recordedByName: point.recordedByName
    })),
    latestDecision: decision
      ? {
          id: decision.id,
          direction: decision.direction === 'RESTORE' ? 'restore' : 'reduce',
          fromLevel: decision.fromLevel,
          toLevel: decision.toLevel,
          decidedAt: decision.decidedAt.toISOString(),
          approverName: decision.approverName,
          awaitingRevision:
            !activeTemplate ||
            activeTemplate.id === decision.templateIdSnapshot ||
            activeTemplate.createdAt.getTime() < decision.decidedAt.getTime() ||
            isSameSelfInspectionLevel(activeTemplate.level, decision.fromLevel)
        }
      : null
  };
  return { insight, measurements, lots };
}

/** 作業者の確定操作の間隔（秒）の中央値。1個あたりの入力時間の目安に使う。 */
export const REDUCTION_PIECE_INTERVAL_RANGE_SECONDS = { min: 1, max: 1800 } as const;

export function medianSecondsPerPiece(
  confirmations: ReadonlyArray<{ sessionId: string; occurredAt: Date }>
): number | null {
  const bySession = new Map<string, number[]>();
  for (const row of confirmations) {
    const list = bySession.get(row.sessionId) ?? [];
    list.push(row.occurredAt.getTime());
    bySession.set(row.sessionId, list);
  }
  const intervals: number[] = [];
  for (const times of bySession.values()) {
    times.sort((a, b) => a - b);
    for (let index = 1; index < times.length; index += 1) {
      const seconds = (times[index]! - times[index - 1]!) / 1000;
      if (
        seconds >= REDUCTION_PIECE_INTERVAL_RANGE_SECONDS.min &&
        seconds <= REDUCTION_PIECE_INTERVAL_RANGE_SECONDS.max
      ) {
        intervals.push(seconds);
      }
    }
  }
  return median(intervals);
}
