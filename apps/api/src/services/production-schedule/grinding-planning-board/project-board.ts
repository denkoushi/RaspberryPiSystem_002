import { visibleMountResource } from './mount-write.js';
import { itemDecorator, type ProjectionCache } from './projection-cache.js';
import { activePlanningItem, resourceSeibanOrder } from './lane-revisions.js';
import { type MissingStandardHoursBoardRow } from '../missing-standard-hours-process.js';
import { getGrindingPlanningBoardResourceCapacity } from '../grinding-planning-board-resource-capacity.service.js';
import type { BoardDueSource } from '../d-schedule-minutes/resolve-board-due-date.js';
import type { GrindingPlanningBoardResourceMinutesResponse, GrindingPlanningBoardCategory, GrindingPlanningBoardItem, GrindingPlanningBoardView } from '@raspi-system/shared-types';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { buildGrindingPlanningBoardLogicalKey, projectGrindingPlanningBoard } from '../grinding-planning-board-projection.js';
import type { GrindingPlanningBoardProjectionInput } from '../grinding-planning-board-projection-input.types.js';
import { planningPlantScope, isCategoryResource, type CurrentProjection, type DbClient, type PlanningSource, type PlanningState } from './shared.js';
import { readOverrides, readRanks } from './source.js';
import { stateOrder } from './state.js';

export function includesCutting(category: GrindingPlanningBoardCategory): boolean {
  return category === 'cutting' || category === 'all';
}

export type SavedLaneProjection = Pick<CurrentProjection, 'state' | 'policy' | 'overrides' | 'ranks' | 'sendaiResourceCds' | 'resourceMinutes' | 'dueSource'>;

const withCompletion = itemDecorator();
const withMount = itemDecorator();

export async function projectCurrentBoard(params: { cachedOverrides?: Promise<GrindingPlanningBoardProjectionInput['overrides']>; policy?: SavedLaneProjection['policy']; saved?: SavedLaneProjection; missingStandardHoursRows?: readonly MissingStandardHoursBoardRow[]; resourceMinutes: GrindingPlanningBoardResourceMinutesResponse; includePieces?: boolean; dueSource?: BoardDueSource; client: DbClient; siteKey: string; category: GrindingPlanningBoardCategory; view: GrindingPlanningBoardView; state: PlanningState; selectedFseibans?: ReadonlySet<string>; machineNames?: ReadonlyMap<string, string | null>; source: PlanningSource; plantScope: ReturnType<typeof planningPlantScope> }, cache?: { main: ProjectionCache; pair: ProjectionCache }) {
  const { source, plantScope } = params;
  const rows = source.rows;
  const [policy, overrides, mounts] = await Promise.all([
    params.policy ?? params.saved?.policy ?? getResourceCategoryPolicy({ siteKey: params.siteKey }, params.client), params.saved?.overrides ?? params.cachedOverrides ?? readOverrides(params.client, params.siteKey),
    includesCutting(params.category) && rows.length ? params.client.productionScheduleGrindingPlanningBoardMount.findMany({
      select: { itemKey: true, sourceRowId: true, resourceCd: true, palletNo: true, siteKey: true, countingStartedAt: true }
    }) : []
  ]);
  const details = source.details;
  const [ranks, resourceCapacity] = await Promise.all([
    params.saved?.ranks ?? readRanks(params.client, rows.map(row => row.id), params.siteKey),
    params.includePieces ? getGrindingPlanningBoardResourceCapacity({ siteKey: params.siteKey }, params.client) : undefined
  ]);
  const input: GrindingPlanningBoardProjectionInput = {
    isItemActive: params.category === 'all' ? activePlanningItem(params.state, policy) : undefined,
    missingStandardHoursRows: params.missingStandardHoursRows, resourceCapacity, resourceMinutes: params.resourceMinutes, pieceSets: source.pieceSets, includePieces: params.includePieces, dueSource: params.dueSource, rows, details, ranks, overrides, progressRows: source.progressRows, category: params.category, view: params.view, seibanOrder: stateOrder(params.state), seibanOrderForResource: resourceSeibanOrder(params.state, policy), selectedFseibans: params.selectedFseibans, machineNameBySeiban: params.machineNames, isResourceInCategory: (resourceCd, category) => plantScope.includes(resourceCd) && isCategoryResource(resourceCd, category, policy) };
  const projection = projectGrindingPlanningBoard({ ...input, includeMovePreviewMinutes: true, cache: cache?.main });
  const replacements = new Map<GrindingPlanningBoardItem, GrindingPlanningBoardItem>();
  if (mounts.length) {
    const mountsByItem = new Map(mounts.map((mount) => [`${mount.sourceRowId}:${mount.itemKey}`, mount]));
    for (const item of projection.items) {
      const mount = mountsByItem.get(`${item.sourceRowId}:${item.itemId}`);
      if (mount && !item.isCompleted && visibleMountResource(item, mount.resourceCd)) {
        replacements.set(item, withMount(item, { mountedResourceCd: mount.resourceCd,
          ...(mount.siteKey === params.siteKey ? { countingStartedAt: mount.countingStartedAt?.toISOString() ?? null } : {}),
          ...(mount.palletNo != null ? { mountedPalletNo: mount.palletNo } : {}) }));
      }
    }
  }
  await attachCompletedAt(params.client, projection.items, source, replacements);
  const decorated = (item: GrindingPlanningBoardItem) => replacements.get(item) ?? item;
  // Even a row-only response needs the counterpart's piece arrivals.
  const splitRows = !params.includePieces && params.category !== 'cutting' && source.pieceSets?.size
    ? rows.filter((row) => source.pieceSets?.get(buildGrindingPlanningBoardLogicalKey(row.rowData))?.pieces.length)
    : [];
  const pairPieces = splitRows.length ? projectGrindingPlanningBoard({
    ...input, cache: cache?.pair, rows: splitRows, includePieces: true, missingStandardHoursRows: undefined
  }).items : undefined;
  const onPlant = (item: GrindingPlanningBoardItem) => !item.effectiveResourceCd || plantScope.includes(item.effectiveResourceCd);
  return { allItems: projection.allItems.filter(onPlant).map(decorated), items: projection.items.filter(onPlant).map(decorated), pairPieces: pairPieces?.filter(onPlant), progress: projection.progress, policy, splitRows };
}

async function attachCompletedAt(client: DbClient, items: GrindingPlanningBoardItem[], source: PlanningSource, replacements: Map<GrindingPlanningBoardItem, GrindingPlanningBoardItem>) {
  const completed = items.filter(item => item.isCompleted);
  if (!completed.length) return;
  const pieces = new Map([...(source.pieceSets?.values() ?? [])].flatMap(set => set.pieces.map(piece => [piece.id, piece] as const)));
  const rangePieceIds = new Set(completed.flatMap(item => item.pieceId && item.opRange && item.completionSource !== 'import'
    && item.ops?.length && item.ops.every(op => item.completedOpNos?.includes(op.opNo)) ? [item.pieceId] : []));
  const opCompletions = rangePieceIds.size ? await client.productionScheduleSessakuPieceOpCompletion.findMany({
    where: { pieceId: { in: [...rangePieceIds] } },
    select: { pieceId: true, opNo: true, completedAt: true }
  }) : [];
  const opTimes = new Map<string, Map<number, number>>();
  for (const { pieceId, opNo, completedAt } of opCompletions) {
    const times = opTimes.get(pieceId) ?? new Map<number, number>();
    times.set(opNo, completedAt.getTime());
    opTimes.set(pieceId, times);
  }
  for (const item of completed) {
    const detail = source.details.get(item.sourceRowId);
    const piece = item.pieceId ? pieces.get(item.pieceId) : undefined;
    const times = item.pieceId && item.opRange ? opTimes.get(item.pieceId) : undefined;
    const rangeTimes = item.ops?.map(op => times?.get(op.opNo));
    const rangeTime = rangeTimes?.length && rangeTimes.every(time => time !== undefined)
      ? new Date(Math.max(...rangeTimes)) : undefined;
    const date = item.completionSource === 'import' ? detail?.productionScheduleExternalCompletion?.updatedAt
      : item.kind === 'piece' ? rangeTime ?? piece?.completedAt : detail?.productionScheduleProgress?.updatedAt;
    // The source supplies an epoch sentinel when a row has no timestamp.
    const completedAt = date && date.getTime() !== 0 ? date.toISOString() : null;
    // Range timestamps come from a separate query. Other dates are fixed by the cached detail/piece.
    if (!item.opRange && item.completedAt === undefined) item.completedAt = completedAt;
    else if (item.completedAt !== completedAt) replacements.set(item, withCompletion(item, { completedAt }));
  }
}
