import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { GrindingPlanningBoardBar, GrindingPlanningBoardLaneVersions } from '@raspi-system/shared-types';

import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { getSqlState, retryOnSerializationFailure } from '../../../lib/serialization-failure.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { normalizeGrindingPlanningBoardResourceCd } from '../grinding-planning-board-projection.js';

export class PlanningBoardSnapshotStaleError extends ApiError {
  constructor(readonly laneVersionsChanged = false) {
    super(409, '一覧の元データが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_SNAPSHOT');
  }
}

// Matches planning_board_lane_resource_cd in the A1 migration.
export function normalizePlanningBoardLaneResourceCd(resourceCd: string | null | undefined): string {
  return normalizeGrindingPlanningBoardResourceCd(resourceCd) ?? '未設定';
}

export async function readPlanningBoardLaneVersions(siteKey: string): Promise<GrindingPlanningBoardLaneVersions> {
  const rows = await prisma.productionScheduleGrindingPlanningBoardLaneVersion.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, resourceCd: { not: '' } },
    orderBy: { resourceCd: 'asc' },
    select: { resourceCd: true, version: true }
  });
  return Object.fromEntries(rows.map(({ resourceCd, version }) => [resourceCd, version.toString()]));
}

export async function registerPlanningBoardLanes(siteKey: string, resourceCds: readonly string[]): Promise<void> {
  const csvDashboardId = PRODUCTION_SCHEDULE_DASHBOARD_ID;
  const laneKeys = [...new Set(resourceCds)].sort();
  await retryOnSerializationFailure(() => prisma.$transaction(async (tx) => {
    const gate = { csvDashboardId, siteKey: '', resourceCd: '' };
    const lanes = tx.productionScheduleGrindingPlanningBoardLaneVersion;
    await lanes.createMany({ data: [gate], skipDuplicates: true });
    // Update the reserved row so older fixed snapshots also see a write conflict.
    // This transaction touches only the lane table and takes the gate before any lane.
    await lanes.update({
      where: { csvDashboardId_siteKey_resourceCd: gate },
      data: { version: { increment: 1 } }
    });
    await lanes.createMany({
      data: laneKeys.map((resourceCd) => ({ csvDashboardId, siteKey, resourceCd })),
      skipDuplicates: true
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 3000 }), () => {
    throw new PlanningBoardSnapshotStaleError();
  }).catch((error: unknown) => {
    const code = error instanceof Prisma.PrismaClientKnownRequestError ? error.code : undefined;
    if ((code && ['P2028', 'P2002', 'P2003', 'P2004', 'P2011'].includes(code)) || getSqlState(error)?.startsWith('23')) {
      throw new PlanningBoardSnapshotStaleError();
    }
    throw error;
  });
}

/** Only the fields used to decide whether a move still has the same placement. */
export function planningBoardPlacementRevision(bar: GrindingPlanningBoardBar): string {
  const fields = bar.kind === 'test'
    ? [normalizePlanningBoardLaneResourceCd(bar.resourceCd),
      bar.isCompleted, bar.mountedResourceCd != null, bar.deletedAt != null]
    : [bar.kind, bar.itemId, normalizePlanningBoardLaneResourceCd(bar.originalResourceCd),
      normalizePlanningBoardLaneResourceCd(bar.effectiveResourceCd), bar.isCompleted,
      bar.specialDue?.kind ?? null, bar.entered === true, bar.orderPinned === true, bar.pieceSetVersion ?? null];
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 32);
}
