import type { Prisma } from '@prisma/client';

export type LeaderboardPlanningProgressRowSql = {
  id: string;
  fseiban: string | null;
  productNo: string | null;
  fhincd: string | null;
  resourceCd: string | null;
  isCompleted: boolean;
};

/**
 * `listProductionScheduleRows` と同一形状（enrich 前）の行。
 * responseProfile=leaderboard 専用の優先取得で使用する。
 */
export type LeaderboardScheduleRowSql = {
  id: string;
  seibanJoinKey: string | null;
  occurredAt: Date;
  updatedAt: Date | null;
  rowData: Prisma.JsonValue;
  processingOrder: number | null;
  globalRank: number | null;
  note: string | null;
  processingType: string | null;
  dueDate: Date | null;
  /** Resolved board due; the original manual dueDate remains unchanged. */
  boardDueDate?: Date | null;
  manualUpdatedAt?: Date | null;
  excelDueDate?: Date | null;
  excelChangedAt?: Date | null;
  plannedQuantity: number | null;
  plannedStartDate: Date | null;
  plannedEndDate: Date | null;
  /** Optional planning detail payload for the shared source adapter. */
  planningDetail?: {
    detailUpdatedAt: Date | null;
    progressUpdatedAt: Date | null;
    externalUpdatedAt: Date | null;
    dueDate: Date | null;
    plannedQuantity: number | null;
    plannedEndDate: Date | null;
    isCompleted: boolean;
    isExternallyCompleted: boolean;
  };
};
