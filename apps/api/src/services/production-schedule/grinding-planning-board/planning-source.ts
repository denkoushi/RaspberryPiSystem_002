import { readScheduleRowPresence, buildScheduleRowPresenceCondition } from '../schedule-row-presence.service.js';
import { BOARD_DUE_JOINS_SQL, BOARD_MANUAL_UPDATED_AT_SQL } from '../d-schedule-minutes/board-due.sql.js';
import { readSessakuPieceSets } from '../sessaku-pieces/piece-key.js';
import { Prisma } from '@prisma/client';
import type { GrindingPlanningBoardCategory } from '@raspi-system/shared-types';
import { prisma } from '../../../lib/prisma.js';
import { fetchLeaderboardPlanningProgressRows, fetchLeaderboardScheduleHydratedRowsOrderedByIds } from '../leaderboard/leaderboard-shell-hydrate.service.js';
import type { LeaderboardPlanningProgressRowSql, LeaderboardScheduleRowSql } from '../leaderboard/leaderboard-schedule-row.types.js';
import { loadLeaderboardCanonicalProgressRows, loadLeaderboardCanonicalRows } from '../leaderboard/leaderboard-canonical-row-cache.js';
import { readGrindingPlanningBoardSnapshotGenerationToken } from '../leaderboard/leaderboard-shell-snapshot-generation.js';
import { buildResourceCategoryCondition } from '../production-schedule-query/filters.js';
import { fetchLeaderboardPlanningScopedParentRows } from '../leaderboard/leaderboard-row-selection.service.js';
import { getResourceCategoryPolicy, normalizeProductionScheduleResourceCd } from '../policies/resource-category-policy.service.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import type { GrindingPlanningBoardProgressRow } from '../grinding-planning-board-projection-input.types.js';
import { resolveLeaderboardMaterializedWinnersWithGenerationCache } from '../leaderboard/leaderboard-materialized-winner-cache.js';
import { dateValue, type PlanningSource, type RowDetail, uniqueFseibans } from './shared.js';

function planningDetailToRowDetail(row: LeaderboardScheduleRowSql): RowDetail {
  const detail = row.planningDetail;
  const updatedAt = row.updatedAt;
  if (!detail) {
    return {
      updatedAt,
      manualUpdatedAt: row.manualUpdatedAt, excelDueDate: row.excelDueDate, excelChangedAt: row.excelChangedAt,
      rowNotes: [{ dueDate: row.dueDate }],
      orderSupplements: [{ plannedQuantity: row.plannedQuantity, plannedEndDate: row.plannedEndDate }],
      productionScheduleProgress: { isCompleted: false, updatedAt: updatedAt ?? new Date(0) },
      productionScheduleExternalCompletion: { isExternallyCompleted: false, updatedAt: updatedAt ?? new Date(0) }
    };
  }
  return {
    updatedAt,
    manualUpdatedAt: row.manualUpdatedAt, excelDueDate: row.excelDueDate, excelChangedAt: row.excelChangedAt,
    rowNotes: [{ dueDate: dateValue(detail.dueDate) }],
    orderSupplements: [{ plannedQuantity: detail.plannedQuantity, plannedEndDate: dateValue(detail.plannedEndDate) }],
    productionScheduleProgress: { isCompleted: Boolean(detail.isCompleted), updatedAt: dateValue(detail.progressUpdatedAt) ?? new Date(0) },
    productionScheduleExternalCompletion: { isExternallyCompleted: Boolean(detail.isExternallyCompleted), updatedAt: dateValue(detail.externalUpdatedAt) ?? new Date(0) },
  };
}

export async function readPlanningSource(params: {
  siteKey: string;
  category: GrindingPlanningBoardCategory;
  fseibans: readonly string[];
  leaderboardGenerationToken?: string;
}): Promise<PlanningSource> {
  const generationToken = params.leaderboardGenerationToken ?? await readGrindingPlanningBoardSnapshotGenerationToken();
  const order = uniqueFseibans(params.fseibans);
  const [{ baseWhere, winnerRowIds }, { presence, policy }] = await Promise.all([
    resolveLeaderboardMaterializedWinnersWithGenerationCache(prisma, { generationToken }),
    (async () => ({
      presence: await readScheduleRowPresence(),
      policy: order.length ? await getResourceCategoryPolicy({ siteKey: params.siteKey }) : undefined
    }))()
  ]);
  if (!policy) {
    return { baseWhere, generationToken, rows: [], details: new Map(), progressRows: [] };
  }
  const dashboardWhere = Prisma.sql`"CsvDashboardRow"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    AND ${buildScheduleRowPresenceCondition(presence.cutoff)}`;
  const scopedRows = await fetchLeaderboardPlanningScopedParentRows({
    leaderboardMaterializedBaseWhere: dashboardWhere,
    winnerRowIds,
    queryWhere: Prisma.sql`AND ("CsvDashboardRow"."rowData"->>'FSEIBAN') IN (${Prisma.join(order)})`,
    categoryCondition: buildResourceCategoryCondition(params.category === 'all' ? undefined : params.category, policy),
    completionFilter: 'all'
  });
  const orderedRowIds = scopedRows.filter((row) => row.inCategory).map((row) => row.id);
  const cacheKey = { siteKey: params.siteKey, generationToken };

  // Every hydrate ID comes from the winner-filtered selector above. Under the
  // explicit ID predicate, dashboard-only WHERE is equivalent to baseWhere.
  const [identityRows, progressRows] = await Promise.all([loadLeaderboardCanonicalRows({
    key: { ...cacheKey, rankContext: 'none' },
    rowIds: orderedRowIds,
    coverage: 'identity',
    load: async (missingIds) => {
      if (missingIds.length === 0) return [];
      return fetchLeaderboardScheduleHydratedRowsOrderedByIds({
        orderedRowIds: missingIds,
        locationKey: params.siteKey,
        siteScopedGlobalRankLocation: params.siteKey,
        leaderboardMaterializedBaseWhere: dashboardWhere,
        leaderboardShellListWhere: dashboardWhere,
        includeRank: false,
        canonicalSourceGenerationToken: generationToken,
        canonicalSourceSiteKey: params.siteKey,
        maxRows: missingIds.length
      });
    }
  }), loadLeaderboardCanonicalProgressRows({
    key: cacheKey,
    rowIds: scopedRows.map((row) => row.id),
    load: (missingIds) => fetchLeaderboardPlanningProgressRows(missingIds, dashboardWhere)
  })]);
  // The detail-only loader relies on the identity cache populated above.
  const [plannedRows, pieceSets] = await Promise.all([loadLeaderboardCanonicalRows({
    key: cacheKey,
    rowIds: orderedRowIds,
    coverage: 'planning',
    load: async (missingIds) => {
      if (missingIds.length === 0) return [];
      return fetchLeaderboardScheduleHydratedRowsOrderedByIds({
        orderedRowIds: missingIds,
        locationKey: params.siteKey,
        siteScopedGlobalRankLocation: params.siteKey,
        leaderboardMaterializedBaseWhere: dashboardWhere,
        leaderboardShellListWhere: dashboardWhere,
        includePlanningDetails: true,
        includeRank: false,
        planningSource: true,
        planningDetailsOnly: true,
        canonicalSourceGenerationToken: generationToken,
        canonicalSourceSiteKey: params.siteKey,
        maxRows: missingIds.length
      });
    }
  }), readSessakuPieceSets(prisma, identityRows)]);
  const details = new Map(plannedRows.map((row) => [row.id, planningDetailToRowDetail(row)]));
  // Part processing type can change due-date precedence independently of the shared generation.
  const manualDueRowIds = [...details].filter(([, detail]) => detail.excelDueDate && detail.rowNotes?.[0]?.dueDate)
    .map(([id]) => id);
  if (manualDueRowIds.length) {
    const manualDueDates = await prisma.$queryRaw<Array<{ id: string; manualUpdatedAt: Date | null }>>`
      SELECT "CsvDashboardRow"."id", ${BOARD_MANUAL_UPDATED_AT_SQL} AS "manualUpdatedAt"
      FROM "CsvDashboardRow"
      LEFT JOIN "ProductionScheduleRowNote" AS "n" ON "n"."csvDashboardRowId" = "CsvDashboardRow"."id"
        AND "n"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      ${BOARD_DUE_JOINS_SQL}
      WHERE "CsvDashboardRow"."id" = ANY(${manualDueRowIds}::text[])
        AND "CsvDashboardRow"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    `;
    for (const { id, manualUpdatedAt } of manualDueDates) {
      const detail = details.get(id);
      if (detail) detail.manualUpdatedAt = manualUpdatedAt;
    }
  }
  return {
    baseWhere,
    generationToken,
    rows: identityRows.map((row) => ({ id: row.id, rowData: row.rowData, updatedAt: row.updatedAt })),
    details,
    pieceSets,
    progressRows: buildPlanningProgressRows(progressRows, policy.cuttingExcludedResourceCds)
  };
}

function buildPlanningProgressRows(
  rows: readonly LeaderboardPlanningProgressRowSql[],
  cuttingExcludedResourceCds: readonly string[]
): GrindingPlanningBoardProgressRow[] {
  return rows.flatMap((row) => {
    const fhincd = (row.fhincd ?? '').trim().toUpperCase();
    const resourceCd = normalizeProductionScheduleResourceCd(row.resourceCd ?? '');
    // Keep progress population aligned with the existing due-management rule:
    // machine rows and excluded cutting resources are not process parts.
    if (fhincd.startsWith('MH') || fhincd.startsWith('SH') || (resourceCd != null && cuttingExcludedResourceCds.includes(resourceCd))) return [];
    return [{
      rowId: row.id,
      fseiban: row.fseiban ?? '',
      productNo: row.productNo ?? '',
      fhincd: row.fhincd ?? '',
      isCompleted: row.isCompleted
    }];
  });
}
