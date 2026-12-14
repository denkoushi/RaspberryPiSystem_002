import { activeSelfInspectionSessionWhere } from './self-inspection-invalidation-errors.js';
import type {
  InspectionResult,
  PartMeasurementProcessGroup,
  Prisma,
  SelfInspectionEntryPersistenceStatus,
  SelfInspectionMeasurementReviewStatus,
  SelfInspectionMode,
} from '@prisma/client';

import { prisma } from '../../lib/prisma.js';
import { toMachineBoardOutcomeInput } from './self-inspection-machine-board-active.js';
import { resolveSelfInspectionMachineBoardOutcome } from './self-inspection-machine-board-outcome.js';
import { machineBoardInspectorEntrySelect, type MachineBoardInspectorEntry } from './self-inspection-machine-board-rejections.js';

/** キオスク自主検査一覧と同じ、仕掛中セッションの表示上限。 */
export const SELF_INSPECTION_MACHINE_BOARD_ACTIVE_SESSION_LIMIT = 200;
const PASS_DISPLAY_DURATION_MS = 12 * 60 * 60 * 1000;

export type SelfInspectionMachineBoardActiveSession = {
  id: string;
  sessionBusinessKey: string;
  productNo: string;
  processGroup: PartMeasurementProcessGroup;
  resourceCd: string;
  scheduleRowId: string | null;
  fseiban: string | null;
  fhincd: string;
  fhinmei: string;
  /** 自主検査開始時に保存された機種名。旧セッションでは null のことがある。 */
  machineName: string | null;
  plannedQuantity: number;
  expectedEntryCount: number;
  completedAt: Date | null;
  updatedAt: Date;
  template: {
    selfInspectionMode: SelfInspectionMode;
    selfInspectionFixedCount: number | null;
    selfInspectionSampleSize: number | null;
    items: Array<{ id: string }>;
  };
  inspectorRemeasurementRequiredAt: Date | null;
  recordApproval: { id: string } | null;
  /** DRAFT も含む。存在判定は全 entry、進捗・判定は CONFIRMED entry のみを使う。 */
  entries: Array<{
    entryIndex: number;
    persistenceStatus: SelfInspectionEntryPersistenceStatus;
    values: Array<{
      templateItemId: string;
      judgementResult: InspectionResult | null;
      reviewStatus: SelfInspectionMeasurementReviewStatus;
      finalReviewStatus: string | null;
    }>;
  }>;
  inspectorEntries: MachineBoardInspectorEntry[];
};

export type SelfInspectionMachineBoardActiveSessionList = {
  sessions: SelfInspectionMachineBoardActiveSession[];
  limit: number;
  hasMore: boolean;
};

function resolveLimit(value: number | undefined): number {
  if (!Number.isFinite(value)) {
    return SELF_INSPECTION_MACHINE_BOARD_ACTIVE_SESSION_LIMIT;
  }
  return Math.max(
    1,
    Math.min(SELF_INSPECTION_MACHINE_BOARD_ACTIVE_SESSION_LIMIT, Math.floor(value as number))
  );
}

const activeSessionSelect = {
  id: true,
  sessionBusinessKey: true,
  productNo: true,
  processGroup: true,
  resourceCd: true,
  scheduleRowId: true,
  fseiban: true,
  fhincd: true,
  fhinmei: true,
  machineName: true,
  plannedQuantity: true,
  expectedEntryCount: true,
  completedAt: true,
  inspectorRemeasurementRequiredAt: true,
  updatedAt: true,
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
    orderBy: { entryIndex: 'asc' },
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
  inspectorEntries: {
    orderBy: { entryIndex: 'asc' },
    select: machineBoardInspectorEntrySelect,
  },
} satisfies Prisma.SelfInspectionSessionSelect;

/**
 * 未完了セッションを優先し、空き枠に直近の合格セッションを追加する。
 *
 * `entries: { some: {} }` は DRAFT-only を落とさないための意図的な条件である。
 */
export async function fetchSelfInspectionMachineBoardActiveSessions(input: {
  limit?: number;
} = {}): Promise<SelfInspectionMachineBoardActiveSessionList> {
  const limit = resolveLimit(input.limit);
  const now = new Date();
  const where = { ...activeSelfInspectionSessionWhere, entries: { some: {} } };
  const sessions = await prisma.selfInspectionSession.findMany({
    where: { ...where, completedAt: null },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    select: activeSessionSelect,
  });

  const completedAt = { gte: new Date(now.getTime() - PASS_DISPLAY_DURATION_MS), lte: now };
  const unfinishedIds = sessions.map((session) => session.id);
  const take = limit + 1;
  let cursor: string | undefined;
  while (sessions.length <= limit) {
    const completed = await prisma.selfInspectionSession.findMany({
      where: { ...where, completedAt, id: { notIn: unfinishedIds } },
      orderBy: [{ completedAt: 'desc' }, { updatedAt: 'desc' }, { id: 'desc' }],
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: activeSessionSelect,
    });
    // 完了済みの不合格・判定待ちは枠に含めず、必要なら次の候補を読む。
    for (const session of completed) {
      const input = toMachineBoardOutcomeInput(session, session.expectedEntryCount);
      if (session.completedAt && resolveSelfInspectionMachineBoardOutcome(input) === 'pass') {
        sessions.push(session);
        if (sessions.length > limit) break;
      }
    }
    if (completed.length < take) break;
    cursor = completed[completed.length - 1]!.id;
  }

  return { sessions: sessions.slice(0, limit), limit, hasMore: sessions.length > limit };
}

export const listSelfInspectionMachineBoardActiveSessions =
  fetchSelfInspectionMachineBoardActiveSessions;
