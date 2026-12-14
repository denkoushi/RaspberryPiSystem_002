import { activeSelfInspectionSessionWhere } from './self-inspection-invalidation-errors.js';
import type {
  InspectionResult,
  Prisma,
  SelfInspectionEntrySlotKind,
  SelfInspectionMeasurementReviewStatus,
  SelfInspectionMode,
} from '@prisma/client';

import { prisma } from '../../lib/prisma.js';
import { pickSessionForScheduleRow } from './self-inspection.service.js';
import {
  confirmedEntriesCountSelect,
  confirmedWhere
} from './self-inspection/entry-persistence-status.js';
import { resolveRequiredEntryCountForCompletion } from './self-inspection/shared.js';
import {
  MAX_DETAIL_MEASUREMENT_POINTS,
  MAX_HEATSTRIP_ENTRY_COLUMNS,
} from '../signage/self-inspection-machine-board/layout-contracts.js';
import type { SelfInspectionMachineBoardOutcomeInput } from './self-inspection-machine-board-outcome.js';
import type { SelfInspectionMachineBoardEntryProgress } from './self-inspection-machine-board.types.js';
import { toMachineBoardOutcomeInput } from './self-inspection-machine-board-active.js';
import { machineBoardInspectorEntrySelect } from './self-inspection-machine-board-rejections.js';

export type { SignageMachineBoardScheduleRow, SignageMachineBoardScheduleFetchResult } from '../production-schedule/production-schedule-query.service.js';

export type SelfInspectionMachineBoardSessionSummary = {
  scheduleRowId: string;
  plannedQuantity: number;
  expectedEntryCount: number;
  completedAt: Date | null;
  completedEntryCount: number;
  template: {
    selfInspectionMode: SelfInspectionMode;
    selfInspectionFixedCount: number | null;
    selfInspectionSampleSize: number | null;
  };
};

export type SelfInspectionMachineBoardSessionDetail = SelfInspectionMachineBoardSessionSummary & {
  id: string;
  fseiban: string | null;
  fhincd: string;
  fhinmei: string;
  totalEntryCount: number;
  totalTemplateItemCount: number;
  template: SelfInspectionMachineBoardSessionSummary['template'] & {
    items: Array<{
      id: string;
      measurementLabel: string;
      sortOrder: number;
      lowerLimit: Prisma.Decimal | null;
      upperLimit: Prisma.Decimal | null;
      nominalValue: Prisma.Decimal | null;
      decimalPlaces: number;
    }>;
  };
  entries: Array<{
    id: string;
    entryIndex: number;
    entrySlotKind: SelfInspectionEntrySlotKind;
    values: Array<{
      templateItemId: string;
      value: Prisma.Decimal | null;
      judgementResult: InspectionResult | null;
      reviewStatus: SelfInspectionMeasurementReviewStatus;
      finalReviewStatus: string | null;
    }>;
  }>;
};

export type SelfInspectionMachineBoardOutcomeRecord = SelfInspectionMachineBoardOutcomeInput & {
  scheduleRowId: string;
  sessionId: string;
  plannedQuantity: number;
  expectedEntryCount: number;
  confirmedEntryCount: number;
  inspectorProgress?: SelfInspectionMachineBoardEntryProgress;
  updatedAt: Date;
};

export async function fetchSelfInspectionSessionDetailsByScheduleRowIds(
  scheduleRowIds: string[]
): Promise<Map<string, SelfInspectionMachineBoardSessionDetail>> {
  const uniqueIds = [...new Set(scheduleRowIds.filter((id) => id.length > 0))];
  if (uniqueIds.length === 0) {
    return new Map();
  }

  const sessions = await prisma.selfInspectionSession.findMany({
    where: { scheduleRowId: { in: uniqueIds }, ...activeSelfInspectionSessionWhere },
    select: {
      id: true,
      scheduleRowId: true,
      fseiban: true,
      fhincd: true,
      fhinmei: true,
      plannedQuantity: true,
      expectedEntryCount: true,
      completedAt: true,
      updatedAt: true,
      template: {
        select: {
          selfInspectionMode: true,
          selfInspectionFixedCount: true,
          selfInspectionSampleSize: true,
          items: {
            orderBy: { sortOrder: 'asc' },
            take: MAX_DETAIL_MEASUREMENT_POINTS,
            select: {
              id: true,
              measurementLabel: true,
              sortOrder: true,
              lowerLimit: true,
              upperLimit: true,
              nominalValue: true,
              decimalPlaces: true,
            },
          },
          _count: { select: { items: true } },
        },
      },
      entries: {
        where: confirmedWhere,
        orderBy: { entryIndex: 'asc' },
        take: MAX_HEATSTRIP_ENTRY_COLUMNS,
        select: {
          id: true,
          entryIndex: true,
          entrySlotKind: true,
        },
      },
      _count: { select: confirmedEntriesCountSelect },
    },
  });

  const sessionsByScheduleRowId = new Map<string, typeof sessions>();
  for (const session of sessions) {
    if (!session.scheduleRowId) {
      continue;
    }
    const group = sessionsByScheduleRowId.get(session.scheduleRowId) ?? [];
    group.push(session);
    sessionsByScheduleRowId.set(session.scheduleRowId, group);
  }

  const pickedSessions: Array<(typeof sessions)[number]> = [];
  for (const [scheduleRowId, candidates] of sessionsByScheduleRowId) {
    const session = pickSessionForScheduleRow(candidates, scheduleRowId);
    if (session) {
      pickedSessions.push(session);
    }
  }

  const entryIds = pickedSessions.flatMap((session) => session.entries.map((entry) => entry.id));
  const itemIds = [
    ...new Set(pickedSessions.flatMap((session) => session.template.items.map((item) => item.id))),
  ];

  const values =
    entryIds.length > 0 && itemIds.length > 0
      ? await prisma.selfInspectionMeasurementValue.findMany({
          where: {
            entryId: { in: entryIds },
            templateItemId: { in: itemIds },
          },
          select: {
            entryId: true,
            templateItemId: true,
            value: true,
            judgementResult: true,
            reviewStatus: true,
            finalReviewStatus: true,
          },
        })
      : [];

  const valuesByEntryId = new Map<
    string,
    Array<{
      templateItemId: string;
      value: Prisma.Decimal | null;
      judgementResult: InspectionResult | null;
      reviewStatus: SelfInspectionMeasurementReviewStatus;
      finalReviewStatus: string | null;
    }>
  >();
  for (const measurementValue of values) {
    const list = valuesByEntryId.get(measurementValue.entryId);
    if (list) {
      list.push({
        templateItemId: measurementValue.templateItemId,
        value: measurementValue.value,
        judgementResult: measurementValue.judgementResult,
        reviewStatus: measurementValue.reviewStatus,
        finalReviewStatus: measurementValue.finalReviewStatus,
      });
    } else {
      valuesByEntryId.set(measurementValue.entryId, [
        {
          templateItemId: measurementValue.templateItemId,
          value: measurementValue.value,
          judgementResult: measurementValue.judgementResult,
          reviewStatus: measurementValue.reviewStatus,
          finalReviewStatus: measurementValue.finalReviewStatus,
        },
      ]);
    }
  }

  const byScheduleRowId = new Map<string, SelfInspectionMachineBoardSessionDetail>();

  for (const session of pickedSessions) {
    if (!session.scheduleRowId) {
      continue;
    }

    byScheduleRowId.set(session.scheduleRowId, {
      id: session.id,
      scheduleRowId: session.scheduleRowId,
      fseiban: session.fseiban,
      fhincd: session.fhincd,
      fhinmei: session.fhinmei,
      plannedQuantity: session.plannedQuantity,
      expectedEntryCount: session.expectedEntryCount,
      completedAt: session.completedAt,
      completedEntryCount: session._count.entries,
      totalEntryCount: session._count.entries,
      totalTemplateItemCount: session.template._count.items,
      template: {
        selfInspectionMode: session.template.selfInspectionMode,
        selfInspectionFixedCount: session.template.selfInspectionFixedCount,
        selfInspectionSampleSize: session.template.selfInspectionSampleSize,
        items: session.template.items,
      },
      entries: session.entries.map((entry) => ({
        id: entry.id,
        entryIndex: entry.entryIndex,
        entrySlotKind: entry.entrySlotKind,
        values: valuesByEntryId.get(entry.id) ?? [],
      })),
    });
  }

  return byScheduleRowId;
}

/**
 * ボードのカード判定に必要な列だけを取得する軽量 repository。
 *
 * セッションの候補が複数ある場合は、通常の詳細取得と同じ
 * `pickSessionForScheduleRow` を通す。全 entry の存在は仕掛中判定へ使う一方、
 * 作業者の進捗・判定列は CONFIRMED entry だけを集計する。
 */
export async function fetchSelfInspectionMachineBoardOutcomeRecordsByScheduleRowIds(
  scheduleRowIds: string[]
): Promise<Map<string, SelfInspectionMachineBoardOutcomeRecord>> {
  const uniqueIds = [...new Set(scheduleRowIds.filter((id) => id.length > 0))];
  if (uniqueIds.length === 0) {
    return new Map();
  }

  const sessions = await prisma.selfInspectionSession.findMany({
    where: { scheduleRowId: { in: uniqueIds }, ...activeSelfInspectionSessionWhere },
    select: {
      id: true,
      scheduleRowId: true,
      plannedQuantity: true,
      expectedEntryCount: true,
      completedAt: true,
      updatedAt: true,
      inspectorRemeasurementRequiredAt: true,
      recordApproval: { select: { id: true } },
      template: {
        select: {
          selfInspectionMode: true,
          selfInspectionFixedCount: true,
          selfInspectionSampleSize: true,
          items: { select: { id: true } },
        },
      },
      entries: {
        select: {
          entryIndex: true,
          persistenceStatus: true,
          values: {
            select: {
              templateItemId: true,
              judgementResult: true,
              reviewStatus: true,
              finalReviewStatus: true,
            },
          },
        },
      },
      inspectorEntries: { select: machineBoardInspectorEntrySelect },
    },
  });

  const sessionsByScheduleRowId = new Map<string, typeof sessions>();
  for (const session of sessions) {
    if (!session.scheduleRowId) {
      continue;
    }
    const group = sessionsByScheduleRowId.get(session.scheduleRowId) ?? [];
    group.push(session);
    sessionsByScheduleRowId.set(session.scheduleRowId, group);
  }

  const result = new Map<string, SelfInspectionMachineBoardOutcomeRecord>();
  for (const [scheduleRowId, candidates] of sessionsByScheduleRowId) {
    const session = pickSessionForScheduleRow(candidates, scheduleRowId);
    if (!session) {
      continue;
    }
    const requiredEntryCount = Math.max(1, resolveRequiredEntryCountForCompletion(session));
    result.set(scheduleRowId, {
      scheduleRowId,
      sessionId: session.id,
      plannedQuantity: session.plannedQuantity,
      expectedEntryCount: session.expectedEntryCount,
      updatedAt: session.updatedAt,
      ...toMachineBoardOutcomeInput(session, requiredEntryCount),
    });
  }

  return result;
}

export const fetchSelfInspectionMachineBoardOutcomeInputsByScheduleRowIds =
  fetchSelfInspectionMachineBoardOutcomeRecordsByScheduleRowIds;
