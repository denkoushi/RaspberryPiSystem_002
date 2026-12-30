import { activeSelfInspectionSessionWhere } from '../self-inspection-invalidation-errors.js';
import type { Prisma, SelfInspectionMode } from '@prisma/client';
import type { SelfInspectionReductionLevel } from '@raspi-system/shared-types';

import { DAY_MS } from '../../../lib/jst-date.js';
import { prisma } from '../../../lib/prisma.js';
import { normalizeFkojun } from '../production-three-key-template-read.js';
import { resolveTemplateFixedCount, serializeSelfInspectionMode } from '../self-inspection-config.js';

import {
  buildReductionPart,
  medianSecondsPerPiece,
  partKeyString,
  type ReductionActiveTemplateRow,
  type ReductionChangePointRow,
  type ReductionDecisionRow,
  type ReductionItemInfo,
  type ReductionPartInsightDto,
  type ReductionProcessGroup,
  type ReductionSessionRow
} from './reduction-insights.aggregate.js';

export const SELF_INSPECTION_REDUCTION_PERIOD_DAYS = [30, 90, 180] as const;
export type SelfInspectionReductionPeriodDays = (typeof SELF_INSPECTION_REDUCTION_PERIOD_DAYS)[number];

const PROCESS_GROUPS: ReductionProcessGroup[] = ['CUTTING', 'GRINDING'];

export type SelfInspectionReductionInsightsDto = {
  periodDays: number;
  generatedAt: string;
  secondsPerPiece: number | null;
  parts: ReductionPartInsightDto[];
};

export type ReductionPartKeyFilter = {
  fhincd: string;
  processGroup: ReductionProcessGroup;
  resourceCd: string;
};

function toLevel(template: {
  selfInspectionMode: SelfInspectionMode;
  selfInspectionFixedCount: number | null;
  selfInspectionSampleSize: number | null;
}): SelfInspectionReductionLevel {
  const mode = serializeSelfInspectionMode(template.selfInspectionMode);
  return { mode, fixedCount: mode === 'fixed_count' ? resolveTemplateFixedCount(template) : null };
}

function toNumber(value: Prisma.Decimal | null): number | null {
  return value == null ? null : value.toNumber();
}

const templateLevelSelect = {
  selfInspectionMode: true,
  selfInspectionFixedCount: true,
  selfInspectionSampleSize: true
} as const;

const templateItemSelect = {
  id: true,
  sortOrder: true,
  datumSurface: true,
  measurementPoint: true,
  measurementLabel: true,
  displayMarker: true,
  unit: true,
  decimalPlaces: true,
  nominalValue: true,
  lowerLimit: true,
  upperLimit: true,
  depthMode: true,
  valueKind: true
} satisfies Prisma.PartMeasurementTemplateItemSelect;

function toItemInfo(
  row: Prisma.PartMeasurementTemplateItemGetPayload<{ select: typeof templateItemSelect }>
): ReductionItemInfo {
  const { id, nominalValue, lowerLimit, upperLimit, ...item } = row;
  return {
    ...item,
    templateItemId: id,
    nominal: toNumber(nominalValue),
    lower: toNumber(lowerLimit),
    upper: toNumber(upperLimit)
  };
}

/** 完了時刻の古い順。 */
async function loadSessions(
  since: Date,
  key?: ReductionPartKeyFilter,
  until?: Date
): Promise<ReductionSessionRow[]> {
  const rows = await prisma.selfInspectionSession.findMany({
    where: {
      ...activeSelfInspectionSessionWhere,
      completedAt: until ? { gte: since, lt: until } : { gte: since },
      processGroup: { in: PROCESS_GROUPS },
      ...(key ? { fhincd: key.fhincd, processGroup: key.processGroup, resourceCd: key.resourceCd } : {})
    },
    orderBy: { completedAt: 'asc' },
    select: {
      id: true,
      fhincd: true,
      fhinmei: true,
      processGroup: true,
      resourceCd: true,
      machineName: true,
      plannedQuantity: true,
      completedAt: true,
      templateId: true,
      template: { select: { ...templateLevelSelect, fkojun: true } },
      entries: {
        where: { persistenceStatus: 'CONFIRMED' },
        select: {
          createdAt: true,
          values: {
            select: {
              value: true,
              judgementResult: true,
              templateItem: { select: templateItemSelect }
            }
          }
        }
      },
      inspectorEntries: {
        select: {
          values: { select: { templateItemId: true, operatorValueSnapshot: true, inspectorValue: true, inspectorJudgementResult: true } }
        }
      }
    }
  });

  return rows.map((row) => ({
    id: row.id,
    templateId: row.templateId,
    fkojun: normalizeFkojun(row.template.fkojun),
    fhincd: row.fhincd,
    fhinmei: row.fhinmei,
    processGroup: row.processGroup as ReductionProcessGroup,
    resourceCd: row.resourceCd,
    machineName: row.machineName,
    plannedQuantity: row.plannedQuantity,
    completedAt: row.completedAt!,
    level: toLevel(row.template),
    operatorValues: row.entries.flatMap((entry) =>
      entry.values.map((value) => ({
        item: toItemInfo(value.templateItem),
        value: toNumber(value.value),
        judgement: value.judgementResult,
        measuredAt: entry.createdAt
      }))
    ),
    inspectorPairs: row.inspectorEntries.flatMap((entry) =>
      entry.values.map((value) => ({
        templateItemId: value.templateItemId,
        operator: toNumber(value.operatorValueSnapshot),
        inspector: toNumber(value.inspectorValue),
        judgement: value.inspectorJudgementResult
      }))
    )
  }));
}

async function loadActiveTemplates(fhincds: string[]): Promise<Map<string, ReductionActiveTemplateRow[]>> {
  const rows = await prisma.partMeasurementTemplate.findMany({
    where: { fhincd: { in: fhincds }, isActive: true, templateScope: 'THREE_KEY', processGroup: { in: PROCESS_GROUPS } },
    orderBy: { version: 'desc' },
    select: {
      id: true,
      fhincd: true,
      processGroup: true,
      resourceCd: true,
      fkojun: true,
      version: true,
      createdAt: true,
      items: { select: templateItemSelect },
      ...templateLevelSelect
    }
  });
  const map = new Map<string, ReductionActiveTemplateRow[]>();
  for (const row of rows) {
    const key = partKeyString(row);
    const list = map.get(key) ?? [];
    list.push({
      id: row.id,
      fhincd: row.fhincd,
      processGroup: row.processGroup as ReductionProcessGroup,
      resourceCd: row.resourceCd,
      fkojun: normalizeFkojun(row.fkojun),
      version: row.version,
      level: toLevel(row),
      createdAt: row.createdAt,
      items: row.items.map(toItemInfo)
    });
    map.set(key, list);
  }
  return map;
}

async function loadChangePoints(fhincds: string[], until?: Date): Promise<Map<string, ReductionChangePointRow[]>> {
  const rows = await prisma.selfInspectionChangePoint.findMany({
    where: { fhincd: { in: fhincds }, ...(until && { occurredAt: { lt: until } }) },
    orderBy: { occurredAt: 'asc' }
  });
  const map = new Map<string, ReductionChangePointRow[]>();
  for (const row of rows) {
    const key = partKeyString(row);
    const list = map.get(key) ?? [];
    list.push({
      id: row.id,
      fhincd: row.fhincd,
      processGroup: row.processGroup as ReductionProcessGroup,
      resourceCd: row.resourceCd,
      kind: row.kind,
      occurredAt: row.occurredAt,
      recordedByName: row.recordedByEmployeeNameSnapshot
    });
    map.set(key, list);
  }
  return map;
}

async function loadLatestDecisions(fhincds: string[]): Promise<Map<string, ReductionDecisionRow>> {
  const rows = await prisma.selfInspectionLevelDecision.findMany({
    where: { fhincd: { in: fhincds } },
    orderBy: { decidedAt: 'desc' }
  });
  const map = new Map<string, ReductionDecisionRow>();
  for (const row of rows) {
    const key = partKeyString(row);
    if (map.has(key)) continue;
    const fromMode = serializeSelfInspectionMode(row.fromMode);
    const toMode = serializeSelfInspectionMode(row.toMode);
    map.set(key, {
      id: row.id,
      fhincd: row.fhincd,
      processGroup: row.processGroup as ReductionProcessGroup,
      resourceCd: row.resourceCd,
      direction: row.direction,
      templateIdSnapshot: row.templateIdSnapshot,
      fromLevel: { mode: fromMode, fixedCount: fromMode === 'fixed_count' ? row.fromFixedCount : null },
      toLevel: { mode: toMode, fixedCount: toMode === 'fixed_count' ? row.toFixedCount : null },
      decidedAt: row.decidedAt,
      approverName: row.approverEmployeeNameSnapshot
    });
  }
  return map;
}

async function loadNonconformityCounts(fhincds: string[], since: Date, until?: Date): Promise<Map<string, number>> {
  const rows = await prisma.scawStfutekigoCurrent.groupBy({
    by: ['partNumber'],
    where: { partNumber: { in: fhincds }, isPresentInLatestSnapshot: true, discoveredOn: until ? { gte: since, lt: until } : { gte: since } },
    _count: { _all: true }
  });
  return new Map(rows.map((row) => [row.partNumber ?? '', row._count._all]));
}

async function loadSecondsPerPiece(since: Date): Promise<number | null> {
  const rows = await prisma.selfInspectionMeasurementOperation.findMany({
    where: {
      mode: 'OPERATOR', operationKind: 'ENTRY_CONFIRMED', occurredAt: { gte: since },
      session: activeSelfInspectionSessionWhere
    },
    select: { sessionId: true, occurredAt: true }
  });
  return medianSecondsPerPiece(rows);
}

function groupSessionsByKey(sessions: readonly ReductionSessionRow[]): Map<string, ReductionSessionRow[]> {
  const map = new Map<string, ReductionSessionRow[]>();
  for (const session of sessions) {
    const key = partKeyString(session);
    const list = map.get(key) ?? [];
    list.push(session);
    map.set(key, list);
  }
  return map;
}

/** 品番×工程×資源ごとの完了ロットと指標。since から periodDays 前までを、ひとつ前の期間として比べる。 */
export async function loadReductionParts(input: {
  since: Date;
  /** この時刻より前に完了したものだけを読む。 */
  until?: Date;
  periodDays: number;
  key?: ReductionPartKeyFilter;
}): Promise<Array<ReturnType<typeof buildReductionPart>>> {
  const { since, until, periodDays, key } = input;
  const sessions = await loadSessions(since, key, until);
  const fhincds = [...new Set(sessions.map((session) => session.fhincd))];

  // 前の期間は画面の所見（全体の傾向）と週次サマリーだけが使う。承認前の再判定（key 指定）では読まない。
  const previousSince = new Date(since.getTime() - periodDays * DAY_MS);
  const [templates, changePoints, decisions, nonconformities, previousSessions] = await Promise.all([
    loadActiveTemplates(fhincds),
    loadChangePoints(fhincds, until),
    loadLatestDecisions(fhincds),
    loadNonconformityCounts(fhincds, since, until),
    key || sessions.length === 0 ? Promise.resolve([]) : loadSessions(previousSince, undefined, since)
  ]);
  const previousSessionsByKey = groupSessionsByKey(previousSessions);

  return [...groupSessionsByKey(sessions).entries()]
    .map(([partKey, partSessions]) =>
      buildReductionPart({
        sessions: partSessions,
        previousSessions: previousSessionsByKey.get(partKey),
        activeTemplates: templates.get(partKey) ?? [],
        changePoints: changePoints.get(partKey) ?? [],
        latestDecision: decisions.get(partKey) ?? null,
        nonconformityCount: nonconformities.get(partSessions[0]!.fhincd) ?? 0,
        periodDays
      })
    )
    .sort(
      ({ insight: a }, { insight: b }) =>
        a.key.fhincd.localeCompare(b.key.fhincd, 'ja') ||
        a.key.processGroup.localeCompare(b.key.processGroup) ||
        a.key.resourceCd.localeCompare(b.key.resourceCd, 'ja')
    );
}

export async function getSelfInspectionReductionInsights(input: {
  periodDays: number;
  now?: Date;
  key?: ReductionPartKeyFilter;
}): Promise<SelfInspectionReductionInsightsDto> {
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - input.periodDays * DAY_MS);
  const [parts, secondsPerPiece] = await Promise.all([
    loadReductionParts({ since, periodDays: input.periodDays, key: input.key }),
    input.key ? Promise.resolve(null) : loadSecondsPerPiece(since)
  ]);
  return {
    periodDays: input.periodDays,
    generatedAt: now.toISOString(),
    secondsPerPiece,
    parts: parts.map((part) => part.insight)
  };
}
