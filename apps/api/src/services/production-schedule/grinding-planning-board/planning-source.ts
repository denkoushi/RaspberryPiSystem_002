import { fetchMaxProductNoWinnerRowIdsForDashboard, buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners } from '../row-resolver/max-product-no-winner-materialization.js';
import { readScheduleRowPresence, buildScheduleRowPresenceCondition } from '../schedule-row-presence.service.js';
import { readSessakuPieceSets } from '../sessaku-pieces/piece-key.js';
import { Prisma } from '@prisma/client';
import type { GrindingPlanningBoardCategory } from '@raspi-system/shared-types';
import { prisma } from '../../../lib/prisma.js';
import { fetchLeaderboardPlanningProgressRows, fetchLeaderboardScheduleHydratedRowsOrderedByIds } from '../leaderboard/leaderboard-shell-hydrate.service.js';
import type { LeaderboardPlanningProgressRowSql, LeaderboardScheduleRowSql } from '../leaderboard/leaderboard-schedule-row.types.js';
import { readGrindingPlanningBoardSnapshotGenerationToken } from '../leaderboard/leaderboard-shell-snapshot-generation.js';
import { buildResourceCategoryCondition } from '../production-schedule-query/filters.js';
import { fetchLeaderboardPlanningScopedParentRows } from '../leaderboard/leaderboard-row-selection.service.js';
import { getResourceCategoryPolicy, normalizeProductionScheduleResourceCd } from '../policies/resource-category-policy.service.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { normalizeGrindingPlanningBoardResourceCd } from '../grinding-planning-board-projection.js';
import type { GrindingPlanningBoardProgressRow } from '../grinding-planning-board-projection-input.types.js';
import { resolveLeaderboardMaterializedWinnersWithGenerationCache } from '../leaderboard/leaderboard-materialized-winner-cache.js';
import { dateValue, isCategoryResource, type planningPlantScope, type PlanningSource, type RowDetail, uniqueFseibans } from './shared.js';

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

type SeibanResource = { id: string; fseiban: string; resourceCd: string | null };

export function registeredSeibansForPlant(
  order: readonly string[],
  rows: readonly SeibanResource[],
  scope: ReturnType<typeof planningPlantScope>,
  policy: Awaited<ReturnType<typeof getResourceCategoryPolicy>>
): string[] {
  const withMachine = new Set<string>();
  const onPlant = new Set<string>();
  for (const { fseiban, resourceCd } of rows) {
    if (!resourceCd || !isCategoryResource(resourceCd, 'all', policy)) continue;
    withMachine.add(fseiban);
    if (scope.includes(resourceCd)) onPlant.add(fseiban);
  }
  return order.filter((value) => onPlant.has(value) || (scope.plant === 'mishima' && !withMachine.has(value)));
}

async function scopedWinners(client: Prisma.TransactionClient, registered: readonly string[]) {
  const ids = await fetchMaxProductNoWinnerRowIdsForDashboard({
    prisma: client,
    csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
    filter: Prisma.sql`BTRIM("r"."rowData"->>'FSEIBAN') = ANY(${[...registered]}::text[])`
  });
  return { winnerRowIds: new Set(ids),
    baseWhere: buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners(PRODUCTION_SCHEDULE_DASHBOARD_ID, ids) };
}

export async function readPlanningSource(params: {
  client?: Prisma.TransactionClient;
  policy?: Awaited<ReturnType<typeof getResourceCategoryPolicy>>;
  presence?: Awaited<ReturnType<typeof readScheduleRowPresence>>;
  deferPieces?: boolean;
  scopedWinners?: boolean;
  registeredFseibans?: readonly string[];
  siteKey: string;
  category: GrindingPlanningBoardCategory;
  fseibans: readonly string[];
  plantScope?: ReturnType<typeof planningPlantScope> | Promise<ReturnType<typeof planningPlantScope>>;
  leaderboardGenerationToken?: string;
}): Promise<PlanningSource> {
  const client = params.client ?? prisma;
  const generationToken = params.leaderboardGenerationToken ?? await readGrindingPlanningBoardSnapshotGenerationToken(client);
  const order = uniqueFseibans(params.fseibans);
  const registered = params.registeredFseibans ?? [];
  const [{ baseWhere, winnerRowIds }, { presence, policy }, plantScope] = await Promise.all([
    params.scopedWinners ? scopedWinners(client, registered) : resolveLeaderboardMaterializedWinnersWithGenerationCache(client, { generationToken, planningSnapshot: !!params.client }),
    (async () => ({
      presence: params.presence ?? await readScheduleRowPresence(client),
      policy: order.length || registered.length ? params.policy ?? await getResourceCategoryPolicy({ siteKey: params.siteKey }, client) : undefined
    }))(), params.plantScope
  ]);
  if (!policy) {
    return { baseWhere, generationToken, rows: [], details: new Map(), progressRows: [], plantRegisteredFseibans: [] };
  }
  const dashboardWhere = Prisma.sql`"CsvDashboardRow"."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
    AND ${buildScheduleRowPresenceCondition(presence.cutoff)}`;
  // The scoped rows alone cannot distinguish a seiban on the other plant from one without machine rows.
  // Match the seiban candidates (trimmed, not limited to the current schedule) and filter winners in JS like the scoped read.
  const [seibanResources, scopedRows] = await Promise.all([
    registered.length ? client.$queryRaw<SeibanResource[]>(Prisma.sql`
      SELECT "id", BTRIM("rowData"->>'FSEIBAN') AS "fseiban", "rowData"->>'FSIGENCD' AS "resourceCd"
      FROM "CsvDashboardRow"
      WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND BTRIM("rowData"->>'FSEIBAN') IN (${Prisma.join(registered)})
    `).then((rows) => rows.filter((row) => winnerRowIds.has(row.id))) : [],
    order.length ? fetchLeaderboardPlanningScopedParentRows({
      client,
      leaderboardMaterializedBaseWhere: dashboardWhere,
      winnerRowIds,
      queryWhere: Prisma.sql`${params.scopedWinners ? Prisma.sql`AND BTRIM("CsvDashboardRow"."rowData"->>'FSEIBAN') IN (${Prisma.join(order)})` : Prisma.empty}
        AND ("CsvDashboardRow"."rowData"->>'FSEIBAN') IN (${Prisma.join(order)})
        ${plantScope?.where() ?? Prisma.empty}`,
      categoryCondition: buildResourceCategoryCondition(params.category === 'all' ? undefined : params.category, policy),
      completionFilter: 'all'
    }) : []
  ]);
  // Two thirds of these seibans' rows are on machines of neither category. The projection drops them, so do not read
  // or keep them; test with its own rule because the SQL one trims differently. Progress still counts every row.
  const resourceById = new Map(params.category === 'all' ? seibanResources.map((row) => [row.id, row.resourceCd]) : []);
  const canBeBar = (id: string) => {
    const resourceCd = resourceById.get(id);
    return resourceCd === undefined || isCategoryResource(normalizeGrindingPlanningBoardResourceCd(resourceCd), 'all', policy);
  };
  const orderedRowIds = scopedRows.filter((row) => row.inCategory && canBeBar(row.id)).map((row) => row.id);
  // Keep the selector order for both populations. Progress SQL has no ORDER BY.
  const [plannedRows, progressRows] = await Promise.all([
    orderedRowIds.length ? fetchLeaderboardScheduleHydratedRowsOrderedByIds({
      client,
      orderedRowIds,
      locationKey: params.siteKey,
      siteScopedGlobalRankLocation: params.siteKey,
      leaderboardMaterializedBaseWhere: dashboardWhere,
      leaderboardShellListWhere: dashboardWhere,
      includePlanningDetails: true,
      includeRank: false,
      maxRows: orderedRowIds.length
    }) : [],
    scopedRows.length ? fetchLeaderboardPlanningProgressRows(scopedRows.map(row => row.id), dashboardWhere, client) : []
  ]);
  const byId = new Map(progressRows.map(row => [row.id, row]));
  const orderedProgress = scopedRows.flatMap(row => byId.get(row.id) ?? []);
  const pieceSets = params.deferPieces ? undefined : await readSessakuPieceSets(client, plannedRows);
  const incompleteLanes = new Set<string>();
  if (params.deferPieces) seibanResources.forEach(({ fseiban, resourceCd }) => {
    // The display category predicate trims only spaces, while lanes trim all JS whitespace.
    if (resourceCd && (/[^\x20-\x7e]/u.test(resourceCd.trim()) ||
        (params.category !== 'all' && resourceCd.trim() !== resourceCd.replace(/^ +| +$/g, '')))) {
      incompleteLanes.add(fseiban);
    }
  });
  const details = new Map(plannedRows.map((row) => [row.id, planningDetailToRowDetail(row)]));
  return {
    baseWhere,
    plantRegisteredFseibans: plantScope && registeredSeibansForPlant(registered, seibanResources, plantScope, policy),
    generationToken,
    ...(params.deferPieces ? { incompleteLanes } : {}),
    rows: plannedRows.map((row) => ({ id: row.id, rowData: row.rowData, updatedAt: row.updatedAt })),
    details,
    pieceSets,
    progressRows: buildPlanningProgressRows(orderedProgress, policy.cuttingExcludedResourceCds, plantScope)
  };
}

function buildPlanningProgressRows(
  rows: readonly LeaderboardPlanningProgressRowSql[],
  cuttingExcludedResourceCds: readonly string[],
  plantScope?: ReturnType<typeof planningPlantScope>
): GrindingPlanningBoardProgressRow[] {
  return rows.flatMap((row) => {
    const fhincd = (row.fhincd ?? '').trim().toUpperCase();
    const resourceCd = normalizeProductionScheduleResourceCd(row.resourceCd ?? '');
    if (plantScope && !plantScope.includes(resourceCd)) return [];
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
