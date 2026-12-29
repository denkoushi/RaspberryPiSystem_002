import { Prisma } from '@prisma/client';
import { getSendaiResourceCds } from '../resource-master.service.js';
import { planningPlantScope } from '../grinding-planning-board/shared.js';
import {
  SelfInspectionService,
  createSelfInspectionDecorationCache,
  ensureSelfInspectionSessionsInCache,
  ensureSelfInspectionTemplatesForRows,
  type SelfInspectionDecorationCache
} from '../../part-measurement/self-inspection.service.js';
import {
  resolvePartMeasurementProcessGroupForApi,
} from '../policies/resource-category-policy.service.js';
import { enrichProductionScheduleRowsWithResolvedMachineName } from '../production-schedule-machine-name-enrichment.service.js';
import {
  filterSelfInspectionEligibleProductionScheduleRows,
  hasSelfInspectionCandidateListFilters
} from '../self-inspection-schedule-eligibility.js';
import { prepareProductionScheduleDashboardFilters } from './filters.js';
import { fetchProductionScheduleDashboardRowsRawPage, fetchSelfInspectionCandidates, type InspectionCandidate } from './raw-page.js';
import {
  type ProductionScheduleListParams,
  type ProductionScheduleListResult,
} from './types.js';

export async function enrichProductionScheduleRowsForSelfInspectionCandidate<
  T extends InspectionCandidate & { resolvedMachineName?: string | null }
>(
  rows: T[],
  siteKey: string | undefined,
  decorationCache: SelfInspectionDecorationCache,
  resolveMachineName = true
) {
  const rowsWithProcessGroup = rows.map((row) => {
    const rowData = (row.rowData ?? {}) as Record<string, unknown>;
    const resourceCd = typeof rowData.FSIGENCD === 'string' ? rowData.FSIGENCD.trim() : '';
    return {
      ...row,
      actualPerPieceMinutes: null,
      customerName: null,
      partMeasurementProcessGroup: resourceCd
        ? resolvePartMeasurementProcessGroupForApi(resourceCd, decorationCache.policy)
        : undefined
    };
  });

  const selfInspectionService = new SelfInspectionService();
  const decorateRows = async (rowsToDecorate: typeof rowsWithProcessGroup) => {
    const selfInspectionDecorations = await selfInspectionService.buildLeaderboardDecorations(
      rowsToDecorate.map((row) => ({
        id: row.id,
        rowData: row.rowData,
        plannedQuantity: row.plannedQuantity,
        machineName: row.resolvedMachineName
      })),
      { siteKey },
      decorationCache
    );
    const selfInspectionById = new Map(selfInspectionDecorations.map((row) => [row.id, row]));

    return rowsToDecorate.map((row) => {
      const decoration = selfInspectionById.get(row.id);
      return {
        ...row,
        plannedQuantity: decoration?.resolvedPlannedQuantity ?? row.plannedQuantity ?? null,
        hasSelfInspectionDrawing: decoration?.hasSelfInspectionDrawing ?? false,
        selfInspectionTemplateCandidates: decoration?.selfInspectionTemplateCandidates,
        selfInspectionTemplateId: decoration?.selfInspectionTemplateId ?? null,
        selfInspectionStatus: decoration?.selfInspectionStatus ?? null,
        selfInspectionEntryPath: decoration?.selfInspectionEntryPath ?? null,
        selfInspectionResourceCds: decoration?.selfInspectionResourceCds ?? [],
        selfInspectionResourceCd: decoration?.selfInspectionResourceCd ?? null
      };
    });
  };

  return decorateRows(resolveMachineName
    ? await enrichProductionScheduleRowsWithResolvedMachineName(rowsWithProcessGroup)
    : rowsWithProcessGroup);
}

const DECORATION_BATCH_SIZE = 200;

export async function listSelfInspectionEligibleProductionScheduleRows(
  params: Omit<ProductionScheduleListParams, 'responseProfile' | 'selfInspectionEligibleOnly'>
): Promise<ProductionScheduleListResult> {
  const page = Math.max(1, params.page);
  const pageSize = Math.max(1, Math.min(params.pageSize, 200));
  const skip = (page - 1) * pageSize;
  const needThrough = skip + pageSize;

  if (
    !hasSelfInspectionCandidateListFilters({
      queryText: params.queryText,
      resourceCds: params.resourceCds,
      productNos: params.productNos
    })
  ) {
    return {
      page,
      pageSize,
      rows: [],
      hasMore: false
    };
  }

  const filters = await prepareProductionScheduleDashboardFilters(params);
  if (filters.kind === 'blocked_empty_search') {
    return {
      page,
      pageSize,
      rows: [],
      hasMore: false
    };
  }

  const { baseWhere, queryWhere, siteScopedGlobalRankLocation } = filters;
  const sendai = params.plant ? await getSendaiResourceCds() : undefined;
  if (params.plant === 'sendai' && !sendai?.size) {
    return { page, pageSize, rows: [], hasMore: false };
  }
  const plantWhere = sendai ? planningPlantScope(sendai, params.plant).where() : Prisma.empty;
  const decorationCache = await createSelfInspectionDecorationCache({
    siteKey: params.siteKey,
    resourceCds: params.plant === 'sendai' ? [] : params.resourceCds,
    sendaiResourceCds: params.plant === 'sendai' ? sendai : undefined
  });
  const scopedWhere = Prisma.sql`${queryWhere} ${plantWhere}`;
  const candidates = await fetchSelfInspectionCandidates(baseWhere, scopedWhere);
  const eligibleIds = new Set<string>();
  for (let i = 0; i < candidates.length && eligibleIds.size <= needThrough; i += DECORATION_BATCH_SIZE) {
    const batch = candidates.slice(i, i + DECORATION_BATCH_SIZE);
    await ensureSelfInspectionTemplatesForRows(decorationCache, batch);
    await ensureSelfInspectionSessionsInCache(decorationCache, batch.map((row) => row.id));
    const decorated = await enrichProductionScheduleRowsForSelfInspectionCandidate(batch, params.siteKey, decorationCache, false);
    for (const row of filterSelfInspectionEligibleProductionScheduleRows(decorated)) {
      eligibleIds.add(row.id);
    }
  }

  const ids = [...eligibleIds].slice(skip, needThrough);
  if (!ids.length) return { page, pageSize, rows: [], hasMore: false };

  const details = await fetchProductionScheduleDashboardRowsRawPage({
    baseWhere,
    queryWhere: Prisma.sql`${scopedWhere} AND "CsvDashboardRow"."id" IN (${Prisma.join(ids)})`,
    locationKey: params.locationKey,
    siteScopedGlobalRankLocation,
    offset: 0,
    limit: ids.length
  });
  const byId = new Map(details.map((row) => [row.id, row]));
  const ordered = ids.flatMap((id) => byId.get(id) ?? []);
  // 候補を選んだ後に日程が変わった行は、詳細の値でもう一度確かめて外す。
  const rows = filterSelfInspectionEligibleProductionScheduleRows(
    await enrichProductionScheduleRowsForSelfInspectionCandidate(ordered, params.siteKey, decorationCache)
  );
  return { page, pageSize, rows, hasMore: eligibleIds.size > needThrough };
}

export function toSelfInspectionEligibleListParams(
  params: ProductionScheduleListParams
): Parameters<typeof listSelfInspectionEligibleProductionScheduleRows>[0] {
  const rest = { ...params };
  delete rest.selfInspectionEligibleOnly;
  delete rest.responseProfile;
  return rest;
}
