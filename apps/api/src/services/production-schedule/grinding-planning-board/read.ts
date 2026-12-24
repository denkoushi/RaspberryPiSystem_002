import { surfaceFields, findLslhSurface, findPlacementByProductNo, findLatestVerifyMatchByProductNo } from './arrival-lookups.js';
import { getSendaiResourceCds } from '../resource-master.service.js';
import { activePlanningItem, boardLaneRevisions, resourceProcess, resourceSeibanOrder } from './lane-revisions.js';
import { readScheduleRowPresence } from '../schedule-row-presence.service.js';
import { readMissingStandardHoursBoardRows, type MissingStandardHoursBoardRow } from '../missing-standard-hours-process.js';
import { readPlanningTestBars } from './test-bars.js';
import { findDepartmentMasterEntries } from '../../department-master/department-master-lookup.js';
import { findWaitingPlanningPairItemIds, planningPairPartners, readPlanningPairs } from './pairs.js';
import { getGrindingPlanningBoardResourceCapacity } from '../grinding-planning-board-resource-capacity.service.js';
import { readScheduleSourceExcludedFseibans, withScheduleSourceWhere } from './schedule-source.js';
import { getGrindingPlanningBoardResourceMinutes } from '../grinding-planning-board-resource-minutes.service.js';
import { Prisma } from '@prisma/client';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { findOutsourcedRoutingArrivalByItemId } from '../outsourced-routing-arrival.service.js';
import { enrichRowsWithProcessArrival } from '../process-arrival.service.js';
import { isMachineSectionAssigned } from '../d-schedule-minutes/machine-section-assignee.js';
import type { BoardDueSource } from '../d-schedule-minutes/resolve-board-due-date.js';
import { type ProductionScheduleGrindingPlanningBoardOverride } from '@prisma/client';
import type { GrindingPlanningBoardResourceMinutesResponse, GrindingPlanningBoardScheduleSource, GrindingPlanningBoardCategory, GrindingPlanningBoardItem, GrindingPlanningBoardLoad, GrindingPlanningBoardLoadResponse, GrindingPlanningBoardResponse, GrindingPlanningBoardView } from '@raspi-system/shared-types';
import { PRODUCTION_SCHEDULE_PLANTS } from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { logger } from '../../../lib/logger.js';
import { createGrindingPlanningBoardPerformance } from '../grinding-planning-board-performance.js';
import type { LeaderboardShellSnapshotStore } from '../leaderboard/leaderboard-shell-snapshot.store.js';
import { findMaterialArrivalStatusByPart, materialArrivalLookupKey } from '../../purchase-order-lookup/material-arrival-status.service.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { buildGrindingPlanningBoardLogicalKey, projectGrindingPlanningBoard } from '../grinding-planning-board-projection.js';
import type { GrindingPlanningBoardProjectionInput } from '../grinding-planning-board-projection-input.types.js';
import { resolveLeaderboardMaterializedWinnersWithGenerationCache } from '../leaderboard/leaderboard-materialized-winner-cache.js';
import { buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners } from '../row-resolver/max-product-no-winner-materialization.js';
import { readGrindingPlanningBoardLoadSummary } from '../grinding-planning-board-load-summary.js';
import { resolveSeibanMachineDisplayNamesBatched } from '../seiban-machine-display-names.service.js';
import { planningPlantScope, resolveFirstProcessState, type PlanningBoardPlant, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, asRowData, isCategoryResource, progressMapToRecord, type CurrentProjection, type DbClient, type PlanningSnapshotPayload, type PlanningSource, type PlanningState, type ReusablePlanningPayload, type RowDetail, type WinnerRow, uniqueFseibans, valueAsString } from './shared.js';
import { attachPlanningBoardCompletionBlinks, readUndismissedMountSeibans } from './mount-write.js';
import { readOverrides, readPlanningResourceCandidates, readRanks } from './source.js';
import { preparePlanningSource, readMovedSource, canReuseRowsAcross } from './planning-source-cache.js';
import { planningGenerationKeyIgnoringScheduleImport } from './generation-compare.js';
import { createBuildLimiter, createPayloadBuildQueue } from './payload-build-queue.js';
import { MAX_REUSABLE_PLANNING_PAYLOADS, REUSABLE_PLANNING_PAYLOAD_TTL_MS, boardRevision, fallbackPlanningSnapshotStore, getOrCreateState, isPlanningSnapshotPayload, isPlanningStateAlignedWithGeneration, isSamePlanningGenerationIgnoringScheduleImport, readPlanningSnapshotGenerationDetails, readPlanningLoadGenerationToken, readPlanningSnapshotGenerationToken, reusablePlanningPayloads, stateOrder } from './state.js';


function includesCutting(category: GrindingPlanningBoardCategory): boolean {
  return category === 'cutting' || category === 'all';
}

type SavedLaneProjection = Pick<CurrentProjection, 'state' | 'policy' | 'overrides' | 'ranks' | 'sendaiResourceCds' | 'resourceMinutes' | 'dueSource'>;

async function projectCurrentBoard(params: { policy?: SavedLaneProjection['policy']; saved?: SavedLaneProjection; missingStandardHoursRows?: readonly MissingStandardHoursBoardRow[]; resourceMinutes: GrindingPlanningBoardResourceMinutesResponse; includePieces?: boolean; dueSource?: BoardDueSource; client: DbClient; siteKey: string; category: GrindingPlanningBoardCategory; view: GrindingPlanningBoardView; state: PlanningState; selectedFseibans?: ReadonlySet<string>; machineNames?: ReadonlyMap<string, string | null>; source: PlanningSource; plantScope: ReturnType<typeof planningPlantScope> }): Promise<{ allItems: GrindingPlanningBoardItem[]; items: GrindingPlanningBoardItem[]; pairPieces?: GrindingPlanningBoardItem[]; load: GrindingPlanningBoardLoad[]; unknownRequiredMinutesCount: number; progress: ReturnType<typeof projectGrindingPlanningBoard>['progress']; policy: Awaited<ReturnType<typeof getResourceCategoryPolicy>>; overrides: Map<string, ProductionScheduleGrindingPlanningBoardOverride>; sourceRows: WinnerRow[]; details: Map<string, RowDetail> }> {
  const { source, plantScope } = params;
  const rows = source.rows;
  const [policy, overrides, mounts] = await Promise.all([
    params.policy ?? params.saved?.policy ?? getResourceCategoryPolicy({ siteKey: params.siteKey }), params.saved?.overrides ?? readOverrides(params.client, params.siteKey),
    includesCutting(params.category) && rows.length ? params.client.productionScheduleGrindingPlanningBoardMount.findMany({
      select: { itemKey: true, sourceRowId: true, resourceCd: true, palletNo: true, siteKey: true, countingStartedAt: true }
    }) : []
  ]);
  const details = source.details;
  const displayRowIds = rows.filter((row) => {
    if (!params.selectedFseibans) return true;
    return params.selectedFseibans.has(valueAsString(asRowData(row.rowData), 'FSEIBAN'));
  }).map((row) => row.id);
  const [ranks, resourceCapacity] = await Promise.all([
    params.saved?.ranks ?? readRanks(params.client, displayRowIds, params.siteKey),
    params.includePieces ? getGrindingPlanningBoardResourceCapacity({ siteKey: params.siteKey }, params.client) : undefined
  ]);
  const input: GrindingPlanningBoardProjectionInput = {
    isItemActive: params.category === 'all' ? activePlanningItem(params.state, policy) : undefined,
    missingStandardHoursRows: params.missingStandardHoursRows, resourceCapacity, resourceMinutes: params.resourceMinutes, pieceSets: source.pieceSets, includePieces: params.includePieces, dueSource: params.dueSource, rows, details, ranks, overrides, progressRows: source.progressRows, category: params.category, view: params.view, seibanOrder: stateOrder(params.state), seibanOrderForResource: resourceSeibanOrder(params.state, policy), selectedFseibans: params.selectedFseibans, machineNameBySeiban: params.machineNames, isResourceInCategory: (resourceCd, category) => plantScope.includes(resourceCd) && isCategoryResource(resourceCd, category, policy) };
  const projection = projectGrindingPlanningBoard({ ...input, includeMovePreviewMinutes: true });
  if (mounts.length) {
    const mountsByItem = new Map(mounts.map((mount) => [`${mount.sourceRowId}:${mount.itemKey}`, mount]));
    for (const item of projection.items) {
      const mount = mountsByItem.get(`${item.sourceRowId}:${item.itemId}`);
      if (mount && !item.isCompleted && mount.resourceCd === item.effectiveResourceCd) {
        item.mountedResourceCd = mount.resourceCd;
        if (mount.siteKey === params.siteKey) item.countingStartedAt = mount.countingStartedAt?.toISOString() ?? null;
        if (mount.palletNo != null) item.mountedPalletNo = mount.palletNo;
      }
    }
  }
  await attachCompletedAt(params.client, projection.items, source);
  // Even a row-only response needs the counterpart's piece arrivals.
  const splitRows = !params.includePieces && params.category !== 'cutting' && source.pieceSets?.size
    ? rows.filter((row) => source.pieceSets?.get(buildGrindingPlanningBoardLogicalKey(row.rowData))?.pieces.length)
    : [];
  const pairPieces = splitRows.length ? projectGrindingPlanningBoard({
    ...input, rows: splitRows, includePieces: true, missingStandardHoursRows: undefined
  }).items : undefined;
  const onPlant = (item: GrindingPlanningBoardItem) => !item.effectiveResourceCd || plantScope.includes(item.effectiveResourceCd);
  return { allItems: projection.allItems.filter(onPlant), items: projection.items.filter(onPlant), pairPieces: pairPieces?.filter(onPlant), load: projection.load, unknownRequiredMinutesCount: projection.unknownRequiredMinutesCount, progress: projection.progress, policy, overrides, sourceRows: rows, details };
}

async function attachCompletedAt(client: DbClient, items: GrindingPlanningBoardItem[], source: PlanningSource) {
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
    item.completedAt = date && date.getTime() !== 0 ? date.toISOString() : null;
  }
}

type PlanningPayloadRequest = { plant?: PlanningBoardPlant; scheduleSource?: GrindingPlanningBoardScheduleSource; includePieces?: boolean; dueSource?: BoardDueSource; siteKey: string; category: GrindingPlanningBoardCategory; view: GrindingPlanningBoardView; fseibans?: string[]; completionFilter?: 'all' | 'complete' | 'incomplete'; includeLoad?: boolean; includeMountedSeibans?: boolean; snapshotStore?: LeaderboardShellSnapshotStore };
type PlanningPayloadBuild = { orderedIds: readonly string[]; payload: PlanningSnapshotPayload; generationToken: string };

let planningReadSequence = 0;

/** Everything a continuation repeats from its first page. It needs no current board state. */
type PlanningContinuation = { requestKey: string; state: PlanningState; order: string[]; selected: string[] };

function planningRequest(params: PlanningPayloadRequest): ReusablePlanningPayload['request'] {
  const completionFilter = params.completionFilter ?? 'all';
  return {
    plant: params.plant ?? 'mishima', scheduleSource: params.scheduleSource ?? 'both', dueSource: params.dueSource ?? 'excel',
    category: params.category, view: params.view,
    requestedFseibans: params.fseibans && params.fseibans.length > 0 ? uniqueFseibans(params.fseibans) : undefined,
    completionFilter, includeLoad: params.includeLoad !== false, includePieces: params.includePieces ?? false,
    includeMountedSeibans: Boolean(params.includeMountedSeibans) && includesCutting(params.category) && completionFilter === 'complete'
  };
}

function planningRequestKey(siteKey: string, request: ReusablePlanningPayload['request'], resolved: Record<string, unknown> = {}): string {
  return JSON.stringify({ siteKey, ...request, ...resolved });
}

async function preparePlanningPayload(params: PlanningPayloadRequest, perf: ReturnType<typeof createGrindingPlanningBoardPerformance>) {
  const readOrder = ++planningReadSequence;
  // Capture the state returned by the ensure/read and then compare it with the
  // state fields in the generation token. A final token after the source/load
  // work still rejects state or override updates (not schedule-import drift).
  const stateForRead = await perf.measure('state', () => getOrCreateState(params.siteKey, prisma, params.category));
  const order = stateOrder(stateForRead);
  const request = planningRequest(params);
  const { requestedFseibans, completionFilter, includeLoad, includeMountedSeibans } = request;
  const mountScope = includeMountedSeibans && order.length ? readPlanningResourceCandidates(prisma, params.plant) : undefined;
  // Capture the other source generations while resolving the selected piece parents,
  // so a schedule-source update during selection still invalidates the final token.
  const selection = Promise.all([mountScope?.then(readUndismissedMountSeibans) ?? [], readScheduleSourceExcludedFseibans(params.scheduleSource, includeLoad ? undefined : order)]).then(([mounts, excludedFseibans]) => {
    const excluded = new Set(excludedFseibans);
    const requested = includeMountedSeibans || requestedFseibans ? new Set([...(requestedFseibans ?? []), ...mounts.map(({ fseiban }) => fseiban)]) : undefined;
    const selected = order.filter((value) => (!requested || requested.has(value)) && !excluded.has(value));
    return { excludedFseibans, selected, pieceScope: includeLoad ? undefined : { fseibans: selected } };
  });
  const generationBeforeRead = await perf.measure('generationBefore', () => readPlanningSnapshotGenerationDetails(params.siteKey, selection.then(({ pieceScope }) => pieceScope)));
  const { excludedFseibans, selected, pieceScope } = await selection;
  if (!isPlanningStateAlignedWithGeneration(stateForRead, generationBeforeRead)) {
    throw new ApiError(409, '一覧の元データが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_SNAPSHOT');
  }
  const includeLaneRevisions = !requestedFseibans && !includeMountedSeibans && params.includePieces === true && (params.scheduleSource == null || params.scheduleSource === 'both');
  // The resolved selection replaces the requested one: different requests with the same rows share a payload.
  const filterFingerprint = planningRequestKey(params.siteKey, { ...request, requestedFseibans: undefined }, { fseibans: selected, excludedFseibans, includeLaneRevisions });
  const store = params.snapshotStore ?? fallbackPlanningSnapshotStore;
  let reusablePayloads = reusablePlanningPayloads.get(store);
  if (!reusablePayloads) {
    reusablePayloads = new Map();
    reusablePlanningPayloads.set(store, reusablePayloads);
  }
  return { readOrder, mountScope, params, perf, stateForRead, generationBeforeRead, pieceScope, order, selected, excludedFseibans, completionFilter, includeLoad, includeLaneRevisions, filterFingerprint, store, reusablePayloads, request };
}

type PlanningPayloadContext = Awaited<ReturnType<typeof preparePlanningPayload>>;
type PlanningPayloadBuildRequest = { context: PlanningPayloadContext; lastUsedAtMs: number };
// Shared by every snapshot store, so this is the limit of the whole API process.
const planningPayloadBuildLimiter = createBuildLimiter(2);
// Every generation leaves a full board behind its cursor. Readers page back to back with a 15 s request timeout,
// so a cursor idle this long is abandoned; a slower reader gets the usual 409 and starts over.
const PLANNING_SNAPSHOT_IDLE_TTL_MS = 60_000;
const planningPayloadBuildQueues = new WeakMap<LeaderboardShellSnapshotStore, ReturnType<typeof createPayloadBuildQueue<PlanningPayloadBuildRequest, PlanningPayloadBuild>>>();

async function findReusablePlanningPayload(context: PlanningPayloadContext): Promise<ReusablePlanningPayload | undefined> {
  const { params, reusablePayloads, filterFingerprint, generationBeforeRead } = context;
  const candidate = reusablePayloads.get(filterFingerprint);
  // generationBeforeRead was read at the start of this request, so the payload is current as of that read.
  // A second read only narrowed the window of that read (about 300ms in production) and turned it into a 409.
  return candidate && candidate.siteKey === params.siteKey && candidate.expiresAtMs > Date.now() &&
    candidate.generationToken === generationBeforeRead.generationToken ? candidate : undefined;
}

async function buildPlanningPayload(context: PlanningPayloadContext): Promise<{ orderedIds: readonly string[]; payload: PlanningSnapshotPayload; drifted: boolean }> {
  const { params, perf, stateForRead, generationBeforeRead, order, selected, excludedFseibans, completionFilter, includeLoad, includeLaneRevisions, pieceScope } = context;
  const scope = context.mountScope ?? perf.measure('resources', () => readPlanningResourceCandidates(prisma, params.plant));
  const [plantScope, prepared, missingStandardHoursRows] = await Promise.all([scope,
    perf.measure('source', () => preparePlanningSource({
      siteKey: params.siteKey, category: params.category, plant: params.plant, plantScope: scope,
      generation: generationBeforeRead.components, readOrder: context.readOrder, order, selected, includeLoad
    })),
    perf.measure('missingStandardHours', () => readMissingStandardHoursBoardRows(prisma))
  ]);
  const { source, names } = prepared;
  // The resource-minutes reader already fans out to three reads internally.
  const resourceMinutes = await getGrindingPlanningBoardResourceMinutes({ siteKey: params.siteKey });
  const projection = await perf.measure('projection', () => projectCurrentBoard({ policy: prepared.policy, plantScope, missingStandardHoursRows, resourceMinutes, includePieces: params.includePieces, dueSource: params.dueSource, client: prisma, siteKey: params.siteKey, category: params.category, view: params.view, state: stateForRead, selectedFseibans: new Set(selected), machineNames: new Map(Object.entries(names)), source }));
  const filtered = completionFilter === 'complete' ? projection.items.filter((item) => item.isCompleted || item.quantityWarning) : completionFilter === 'incomplete' ? projection.items.filter((item) => !item.isCompleted || item.quantityWarning) : projection.items;
  if (includesCutting(params.category)) await attachPlanningBoardCompletionBlinks(prisma, filtered);
  // includeLoad always aggregates pieces, regardless of the board projection includePieces flag.
  const [loadPresence, loadWinners] = includeLoad ? await Promise.all([readScheduleRowPresence(), resolveLeaderboardMaterializedWinnersWithGenerationCache(prisma, { generationToken: source.generationToken })]) : [];
  const [tests, loadSummary] = await Promise.all([readPlanningTestBars(prisma, params.siteKey), includeLoad ? perf.measure('loadSummary', () => readGrindingPlanningBoardLoadSummary({
    resourceMinutes,
    missingStandardHoursRows,
    rowPresenceCutoff: loadPresence?.cutoff,
    client: prisma,
    leaderboardMaterializedBaseWhere: Prisma.sql`${withScheduleSourceWhere(buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners(PRODUCTION_SCHEDULE_DASHBOARD_ID, [...loadWinners!.winnerRowIds], { useCCollation: true }), excludedFseibans)} ${plantScope.where()}`,
    excludedFseibans,
    siteKey: params.siteKey,
    category: params.category,
    isResourceInPlant: plantScope.includes,
    isResourceInCategory: (resourceCd, category) => plantScope.includes(resourceCd) && isCategoryResource(resourceCd, category, projection.policy),
    cache: {
      plant: params.plant ?? 'mishima',
      scheduleSource: params.scheduleSource ?? 'both',
      generationToken: generationBeforeRead.loadGenerationToken,
      readGenerationToken: () => readPlanningLoadGenerationToken(params.siteKey, pieceScope),
      performance: perf
    }
  })) : { load: [], unknownRequiredMinutesCount: 0 }]);
  const resources = plantScope.resources(params.category, projection.policy);
  const generation = await perf.measure('generationAfter', () => readPlanningSnapshotGenerationToken(params.siteKey, pieceScope));
  // Keep the rows even when this build is rejected: a split or move that landed meanwhile did not touch them.
  if (canReuseRowsAcross(generationBeforeRead.generationToken, generation)) prepared.retain();
  if (!isSamePlanningGenerationIgnoringScheduleImport(generationBeforeRead.generationToken, generation)) throw new ApiError(409, '一覧の元データが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_SNAPSHOT');
  const drifted = generation !== generationBeforeRead.generationToken;
  const orderedIds = filtered.map((item) => item.itemId);
  const testBars = tests.testBars.filter((item) => plantScope.includes(item.resourceCd) && isCategoryResource(item.resourceCd, params.category, projection.policy));
  const payload: PlanningSnapshotPayload = {
    plantRegisteredFseibans: source.plantRegisteredFseibans, testBars, laneRevisions: includeLaneRevisions ? boardLaneRevisions(resources, projection.allItems, testBars, resourceSeibanOrder(stateForRead, projection.policy)) : undefined,
    nextTestBarSequence: tests.nextTestBarSequence,
    items: projection.items,
    pairPieces: projection.pairPieces,
    load: loadSummary.load,
    unknownRequiredMinutesCount: loadSummary.unknownRequiredMinutesCount,
    seibanProgress: progressMapToRecord(projection.progress.bySeiban),
    machineNames: names,
    resources,
    resourceCategories: Object.fromEntries([...new Set([...resources, ...filtered.flatMap((item) =>
      [item.originalResourceCd, item.effectiveResourceCd].filter((cd): cd is string => Boolean(cd)))])].flatMap((cd) => {
      const process = resourceProcess(cd, projection.policy);
      return process ? [[cd, process]] : [];
    }))
  };
  return { orderedIds, payload, drifted };
}

function retainPlanningPayload(entries: Map<string, ReusablePlanningPayload>, key: string, entry: ReusablePlanningPayload): void {
  entries.delete(key);
  entries.set(key, entry);
  if (entries.size > MAX_REUSABLE_PLANNING_PAYLOADS) entries.delete(entries.keys().next().value!);
}

async function buildReusablePlanningPayload({ context, lastUsedAtMs }: PlanningPayloadBuildRequest): Promise<PlanningPayloadBuild> {
  const { filterFingerprint, reusablePayloads, params, request } = context;
  const generationToken = context.generationBeforeRead.generationToken;
  const { orderedIds, payload, drifted } = await buildPlanningPayload(context);
  // A build that saw schedule-import drift is served once but must not replace a newer reusable entry.
  if (!drifted) retainPlanningPayload(reusablePayloads, filterFingerprint, {
    siteKey: params.siteKey, generationToken, orderedRowIds: orderedIds, payload, request,
    expiresAtMs: Date.now() + REUSABLE_PLANNING_PAYLOAD_TTL_MS, lastUsedAtMs
  });
  return { orderedIds, payload, generationToken };
}

async function getOrBuildPlanningPayload(context: PlanningPayloadContext, lastUsedAtMs = Date.now()): Promise<PlanningPayloadBuild> {
  const { store, filterFingerprint, generationBeforeRead: { generationToken } } = context;
  let enqueue = planningPayloadBuildQueues.get(store);
  if (!enqueue) {
    enqueue = createPayloadBuildQueue(planningPayloadBuildLimiter);
    planningPayloadBuildQueues.set(store, enqueue);
  }
  // Board edits get their own key: a caller must not receive a build of another board state.
  const key = JSON.stringify([filterFingerprint, planningGenerationKeyIgnoringScheduleImport(generationToken)]);
  const request = { order: context.readOrder, token: generationToken, context: { context, lastUsedAtMs } };
  const build = enqueue(key, request, buildReusablePlanningPayload);
  if (!build.shared) return build.promise;
  try {
    return await build.promise;
  } catch (error) {
    // The board moved on while it was built, so this caller's context is stale as well: let it read again.
    if (error instanceof ApiError && error.code === 'STALE_PLANNING_BOARD_SNAPSHOT') throw error;
    // Another failed shared build must not prevent this caller from trying once. The callers share that retry too.
    return enqueue(key, request, buildReusablePlanningPayload).promise;
  }
}

const MAX_PLANNING_REWARM_ENTRIES = 3;
type PlanningRewarm = { promise: Promise<void>; timer?: ReturnType<typeof setTimeout>; running: boolean; rerun: boolean; finish: () => void };
const planningRewarms = new WeakMap<LeaderboardShellSnapshotStore, Map<string, PlanningRewarm>>();

export async function warmGrindingPlanningBoardPayload(params: PlanningPayloadRequest): Promise<void> {
  const context = await preparePlanningPayload(params, createGrindingPlanningBoardPerformance('grinding-planning-board/startup-warmup'));
  if (!await findReusablePlanningPayload(context)) await getOrBuildPlanningPayload(context);
}

const isCompletedList = (entry: ReusablePlanningPayload) => entry.request.completionFilter === 'complete';

async function rewarmPlanningPayloads(siteKey: string, store: LeaderboardShellSnapshotStore): Promise<void> {
  const candidates = [...(reusablePlanningPayloads.get(store)?.entries() ?? [])]
    .filter(([, entry]) => entry.siteKey === siteKey && entry.expiresAtMs > Date.now())
    .sort((a, b) => b[1].lastUsedAtMs - a[1].lastUsedAtMs);
  // The startup warmup alone fills the board slots, so the last used single-seiban completed list gets its own.
  // Each plant has its own slots, so terminals on one plant do not push the other plant's boards out.
  const entries = PRODUCTION_SCHEDULE_PLANTS.flatMap((plant) => {
    const onPlant = candidates.filter(([, entry]) => entry.request.plant === plant);
    return [
      ...onPlant.filter(([, entry]) => !isCompletedList(entry)).slice(0, MAX_PLANNING_REWARM_ENTRIES),
      ...onPlant.filter(([, entry]) => isCompletedList(entry) && entry.request.requestedFseibans?.length === 1).slice(0, 1)
    ];
  });
  for (const [previousFingerprint, entry] of entries) {
    try {
      const { requestedFseibans, ...request } = entry.request;
      const context = await preparePlanningPayload({ siteKey, ...request, fseibans: requestedFseibans, snapshotStore: store }, createGrindingPlanningBoardPerformance('grinding-planning-board/rewarm'));
      if (!await findReusablePlanningPayload(context)) await getOrBuildPlanningPayload(context, entry.lastUsedAtMs);
      if (previousFingerprint !== context.filterFingerprint && context.reusablePayloads.get(previousFingerprint) === entry) {
        context.reusablePayloads.delete(previousFingerprint);
      }
    } catch (error) {
      logger.debug({ err: error, siteKey }, 'Grinding planning board rewarm failed');
    }
  }
}

export function scheduleGrindingPlanningBoardRewarm(params: { siteKey: string; snapshotStore?: LeaderboardShellSnapshotStore; delayMs?: number }): Promise<void> {
  const store = params.snapshotStore ?? fallbackPlanningSnapshotStore;
  let sites = planningRewarms.get(store);
  if (!sites) {
    sites = new Map();
    planningRewarms.set(store, sites);
  }
  const existing = sites.get(params.siteKey);
  if (existing?.running) {
    existing.rerun = true;
    return existing.promise;
  }
  if (existing?.timer) clearTimeout(existing.timer);
  let finish!: () => void;
  const pending = existing ?? { promise: new Promise<void>((resolve) => { finish = resolve; }), running: false, rerun: false, finish };
  // A rescheduled timer uses the same completion promise, including follow-up runs.
  const run = async () => {
    pending.running = true;
    try {
      do {
        pending.rerun = false;
        await rewarmPlanningPayloads(params.siteKey, store);
      } while (pending.rerun);
    } catch (error) {
      logger.debug({ err: error, siteKey: params.siteKey }, 'Grinding planning board rewarm failed');
    } finally {
      sites.delete(params.siteKey);
      pending.finish();
    }
  };
  pending.timer = setTimeout(() => { void run(); }, params.delayMs ?? 200);
  sites.set(params.siteKey, pending);
  return pending.promise;
}

export async function readPlanningItemsWithArrival(page: readonly GrindingPlanningBoardItem[], siteKey: string, perf: ReturnType<typeof createGrindingPlanningBoardPerformance>) {
  if (!page.length) return [];
  const arrivalKeys = [...new Set(page.flatMap((item) => item.parentItemId ? [item.itemId, item.parentItemId] : [item.itemId]))];
  const arrivalWhere = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, itemKey: { in: arrivalKeys } };
  // 材料の入荷状況は購買CSVの取込で変わるため、スナップショットや itemRevision に含めず応答のたびに付ける。
  // 一番重い工程の入荷と、残りの読み取りの2列だけを同時に進める。DB 接続を使い切って完了操作などを待たせないため、列は増やさない。
  const [{ placementByProductNo, arrivalRows, verifyMatchByProductNo }, { materialArrivalByPart, outsourcedByItemId, manualArrivals, firstProcessArrivals, lslhSurface, destinations }] = await Promise.all([
    (async () => {
      // 配膳先も随時変わるため、保存済みの projection を変更せず応答にだけ付ける。
      const placementByProductNo = await perf.measure('placement', () => findPlacementByProductNo(page));
      const arrivalRows = await perf.measure('processArrival', () => enrichRowsWithProcessArrival(page.map((item) => ({
        id: item.itemId, sourceRowId: item.sourceRowId,
        rowData: { FSEIBAN: item.fseiban, FHINCD: item.fhincd, ProductNo: item.productNo, FKOJUN: item.processOrder }
      })), { siteKey: siteKey, locationKey: siteKey, includeFirstProcess: true, placedProductNos: new Set(placementByProductNo.keys()) }));
      const verifyMatchByProductNo = await perf.measure('verifyMatch', () => findLatestVerifyMatchByProductNo(
        [...new Set(arrivalRows.filter((row) => row.isFirstProcess).map((row) => String(row.rowData.ProductNo ?? '').trim()).filter(Boolean))]));
      return { placementByProductNo, arrivalRows, verifyMatchByProductNo };
    })(),
    (async () => {
      const materialArrivalByPart = await perf.measure('materialArrival', () => findMaterialArrivalStatusByPart(page));
      const outsourcedByItemId = await perf.measure('outsourcedRouting', () => findOutsourcedRoutingArrivalByItemId(page));
      const manualArrivals = await perf.measure('manualArrival', () => prisma.productionScheduleGrindingPlanningBoardArrival.findMany({
        where: arrivalWhere, select: { itemKey: true, arrivalDate: true }
      }));
      const firstProcessArrivals = await perf.measure('firstProcessArrival', () => prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany({
        where: arrivalWhere, select: { itemKey: true, state: true, recordedAt: true }
      }));
      const lslhSurface = await perf.measure('lslhSurface', () => findLslhSurface(page));
      const destinationCodes = [...new Set([...lslhSurface.stepsByProductNo.values()].flat().flatMap((step) => step.code ? [step.code] : []))];
      const destinations = destinationCodes.length ? await findDepartmentMasterEntries(destinationCodes, new Date()) : new Map<string, { name: string }>();
      return { materialArrivalByPart, outsourcedByItemId, manualArrivals, firstProcessArrivals, lslhSurface, destinations };
    })()
  ]);
  const firstProcessByKey = new Map(firstProcessArrivals.map((arrival) => [arrival.itemKey, arrival]));
  const manualArrivalDates = new Map<string, string>();
  for (const arrival of manualArrivals) {
    const date = arrival.arrivalDate.toISOString().slice(0, 10);
    if (date > (manualArrivalDates.get(arrival.itemKey) ?? '')) manualArrivalDates.set(arrival.itemKey, date);
  }
  const arrivalById = new Map(arrivalRows.map((row) => [row.id, row]));
  return page.map((item) => {
    const arrival = materialArrivalByPart.get(materialArrivalLookupKey(item.fseiban, item.fhincd));
    const placement = placementByProductNo.get(item.productNo.trim());
    const isFirstProcess = arrivalById.get(item.itemId)?.isFirstProcess ?? false;
    const ownManual = isFirstProcess ? firstProcessByKey.get(item.itemId) : undefined;
    const parentManual = isFirstProcess && item.parentItemId ? firstProcessByKey.get(item.parentItemId) : undefined;
    const manual = ownManual && parentManual && parentManual.recordedAt > ownManual.recordedAt ? parentManual : ownManual ?? parentManual;
    const verifiedAt = verifyMatchByProductNo.get(item.productNo.trim());
    const latestPlacedAt = placement?.shelves.reduce<Date | null>((latest, s) => { const d = new Date(s.placedAt); return !latest || d > latest ? d : latest; }, null);
    const firstProcessState = resolveFirstProcessState(manual, latestPlacedAt, verifiedAt);
    const firstProcessArrived = firstProcessState === 'arrived' ? true : firstProcessState === 'excluded' ? false
      : Boolean(placement) || verifiedAt != null || (arrival?.status !== 'unordered' && arrival?.status !== 'ordered');
    const outsourced = outsourcedByItemId.get(item.itemId) ?? 'none';
    const ownArrivalDate = manualArrivalDates.get(item.itemId) ?? '';
    const parentArrivalDate = (item.parentItemId && manualArrivalDates.get(item.parentItemId)) || '';
    const manualArrivalDate = (ownArrivalDate > parentArrivalDate ? ownArrivalDate : parentArrivalDate) || null;
    const manuallyArrived = isFirstProcess ? firstProcessState === 'arrived' : manualArrivalDate !== null;
    const arrivedWithoutManual = outsourced === 'pending' ? Boolean(placement) : (arrivalById.get(item.itemId)?.arrived ?? true);
    let arrived = isFirstProcess ? firstProcessArrived : manuallyArrived || arrivedWithoutManual;
    if (outsourced === 'pending') {
      arrived = manuallyArrived || Boolean(placement) || (isFirstProcess && verifiedAt != null);
    } else if (outsourced === 'done' && isFirstProcess) {
      arrived = firstProcessState !== 'excluded';
    }
    return {
      ...item,
      isFirstProcess,
      firstProcessState,
      lslhSurface: lslhSurface.productNos.has(item.productNo.trim()) || lslhSurface.fhincds.has(item.fhincd),
      ...surfaceFields(item.processOrder, lslhSurface.stepsByProductNo.get(item.productNo.trim()), destinations),
      arrived, manualArrivalDate, ...(isFirstProcess ? {} : { arrivedWithoutManual }), // lets the kiosk show a cancel before the next read
      ...(arrival ? { materialArrivalStatus: arrival.status,
        ...(arrival.basis === 'part' ? { materialArrivalBasis: arrival.basis } : {}) } : {}),
      ...(placement ? { placement } : {})
    };
  });
}

async function boardPageItems(siteKey: string, page: GrindingPlanningBoardItem[], items: GrindingPlanningBoardItem[],
  pairPieces: GrindingPlanningBoardItem[] | undefined, partners: ReadonlyMap<string, string>, isGrinding: (cd: string) => boolean,
  perf: ReturnType<typeof createGrindingPlanningBoardPerformance>) {
  const isPairMember = (item: GrindingPlanningBoardItem) =>
    !item.standardHoursMissing && item.processOrder.trim() !== '' && partners.has(item.fhincd.trim())
    && Boolean(item.originalResourceCd && isGrinding(item.originalResourceCd));
  const pairItems = partners.size ? items.filter(isPairMember) : [];
  const splitCounterparts = pairPieces?.filter(isPairMember) ?? [];
  const splitRowIds = new Set(splitCounterparts.map((item) => item.sourceRowId));
  const counterpartItems = [...pairItems.filter((item) => !splitRowIds.has(item.sourceRowId)), ...splitCounterparts];
  const toEnrich = [...pairItems, ...splitCounterparts];
  const enriched = new Map<string, Awaited<ReturnType<typeof readPlanningItemsWithArrival>>[number]>();
  // Arrival inputs change independently of the projection snapshot.
  for (let offset = 0; offset < toEnrich.length; offset += MAX_PAGE_SIZE) {
    const batch = await readPlanningItemsWithArrival(toEnrich.slice(offset, offset + MAX_PAGE_SIZE), siteKey, perf);
    for (const item of batch) enriched.set(item.itemId, item);
  }
  const waiting = findWaitingPlanningPairItemIds(pairItems.map((item) => enriched.get(item.itemId)!),
    counterpartItems.map((item) => enriched.get(item.itemId)!), partners);
  const remaining = await readPlanningItemsWithArrival(page.filter((item) => !enriched.has(item.itemId)), siteKey, perf);
  for (const item of remaining) enriched.set(item.itemId, item);
  return page.map((item) => ({ ...enriched.get(item.itemId)!, waitingForPair: waiting.has(item.itemId) }));
}

/** Keep the saved overrides and ranks even if another write starts while we resolve display-only fields. */
export async function readMovedLaneItems(client: DbClient, siteKey: string, category: GrindingPlanningBoardCategory,
  saved: SavedLaneProjection, resource: string, rows: GrindingPlanningBoardItem[]): Promise<GrindingPlanningBoardItem[] | undefined> {
  const perf = createGrindingPlanningBoardPerformance('grinding-planning-board/resource-move');
  const plantScope = planningPlantScope(saved.sendaiResourceCds, saved.sendaiResourceCds.has(resource) ? 'sendai' : 'mishima');
  const fseibans = [...new Set(rows.map(item => item.fseiban))];
  const [source, names, pairs] = await Promise.all([
    readMovedSource(siteKey, category, fseibans, plantScope, saved.policy),
    resolveSeibanMachineDisplayNamesBatched(fseibans),
    category === 'cutting' ? [] : readPlanningPairs(siteKey)
  ]);
  // Progress uses all processes of these parts. A grinding partner can be on a third machine.
  const partners = planningPairPartners(pairs);
  const ids = new Set(rows.map(item => item.sourceRowId));
  const counterparts = new Set(rows.map(item => partners.get(item.fhincd.trim())).filter(Boolean));
  const projection = await projectCurrentBoard({ client, siteKey, category, view: 'resource', plantScope, saved,
    state: saved.state, resourceMinutes: saved.resourceMinutes, dueSource: saved.dueSource, includePieces: true,
    machineNames: new Map(Object.entries(names.machineNames)),
    source: { ...source, rows: source.rows.filter(row => ids.has(row.id) ||
      counterparts.has(valueAsString(asRowData(row.rowData), 'FHINCD').trim())) } });
  const byId = new Map(projection.items.map(item => [item.itemId, item]));
  // A source or piece change during the read requires the normal board refresh.
  if (rows.some(row => byId.get(row.itemId)?.itemRevision !== row.itemRevision)) return;
  const page = rows.map(row => byId.get(row.itemId)!);
  if (includesCutting(category)) await attachPlanningBoardCompletionBlinks(client, page);
  return boardPageItems(siteKey, page, projection.items, undefined, partners,
    cd => resourceProcess(cd, saved.policy) === 'grinding', perf);
}

type PlanningSnapshotPage = { snapshotId: string; orderedIds: readonly string[]; payload: PlanningSnapshotPayload; continuation: PlanningContinuation };

/**
 * Serve the list the reader started with, even if the board changed since. A reader that must match the
 * current generation on every page never finishes while other terminals or the background split keep writing.
 * Saves still compare revisions, and the next first page reads the new generation.
 */
function continuePlanningSnapshot(params: PlanningPayloadRequest, snapshotId: string): PlanningSnapshotPage {
  const snapshot = (params.snapshotStore ?? fallbackPlanningSnapshotStore).get(snapshotId);
  const continuation = snapshot?.continuation as PlanningContinuation | undefined;
  // A missing snapshot has expired or belongs to another process. A different request must not read this one.
  if (!snapshot || continuation?.requestKey !== planningRequestKey(params.siteKey, planningRequest(params)) ||
      snapshot.partialOrdering || !isPlanningSnapshotPayload(snapshot.payload)) {
    throw new ApiError(409, '一覧が更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_SNAPSHOT');
  }
  return { snapshotId, orderedIds: snapshot.orderedRowIds, payload: snapshot.payload, continuation };
}

async function startPlanningSnapshot(params: PlanningPayloadRequest, perf: ReturnType<typeof createGrindingPlanningBoardPerformance>): Promise<PlanningSnapshotPage> {
  const context = await preparePlanningPayload(params, perf);
  const { stateForRead, generationBeforeRead: { generationToken }, order, selected, filterFingerprint, store, reusablePayloads, request } = context;
  const reusable = await findReusablePlanningPayload(context);
  if (!reusable) reusablePayloads.delete(filterFingerprint);
  const { orderedIds, payload } = reusable ? { orderedIds: reusable.orderedRowIds, payload: reusable.payload } : await getOrBuildPlanningPayload(context);
  const continuation: PlanningContinuation = { requestKey: planningRequestKey(params.siteKey, request), state: stateForRead, order, selected };
  // Give every first-page request a full cursor lifetime, even when its
  // payload was reused. Keep previous IDs valid for readers already paging.
  const snapshotId = store.create({ orderedRowIds: orderedIds, partialOrdering: false, filterFingerprint, generationToken, locationKey: params.siteKey, siteKey: params.siteKey, payload, continuation, idleTtlMs: PLANNING_SNAPSHOT_IDLE_TTL_MS });
  // Refresh recency without extending the completed payload's fixed age.
  const completed = reusablePayloads.get(filterFingerprint);
  if (completed?.generationToken === generationToken) {
    completed.lastUsedAtMs = Date.now();
    completed.request = request;
    retainPlanningPayload(reusablePayloads, filterFingerprint, completed);
  }
  return { snapshotId, orderedIds, payload, continuation };
}

export async function getGrindingPlanningBoard(params: PlanningPayloadRequest & { cursor?: number; pageSize?: number; snapshotId?: string }): Promise<GrindingPlanningBoardResponse> {
  if ((params.cursor ?? 0) > 0 && !params.snapshotId) throw new ApiError(400, '続きの cursor には snapshotId が必要です', undefined, 'INVALID_PLANNING_BOARD_CURSOR');
  const perf = createGrindingPlanningBoardPerformance('grinding-planning-board');
  const { snapshotId, orderedIds, payload, continuation: { state: stateForRead, order, selected } } = params.snapshotId
    ? continuePlanningSnapshot(params, params.snapshotId) : await startPlanningSnapshot(params, perf);
  if (!payload.resourceCategories) {
    const policy = await getResourceCategoryPolicy({ siteKey: params.siteKey });
    payload.resourceCategories = Object.fromEntries([...new Set([...payload.resources, ...payload.items.flatMap((item) =>
      [item.originalResourceCd, item.effectiveResourceCd].filter((cd): cd is string => Boolean(cd)))])].flatMap((cd) => {
      const process = resourceProcess(cd, policy);
      return process ? [[cd, process]] : [];
    }));
  }
  const byId = new Map(payload.items.map((item) => [item.itemId, item]));
  const orderedItems = orderedIds.map((id) => byId.get(id)).filter((item): item is GrindingPlanningBoardItem => item != null);
  const cursor = Math.max(params.cursor ?? 0, 0);
  const pageSize = Math.min(Math.max(params.pageSize ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
  const partners = params.category !== 'cutting' && orderedItems.length
    ? planningPairPartners(await perf.measure('pairs', () => readPlanningPairs(params.siteKey)))
    : new Map<string, string>();
  const page = orderedItems.slice(cursor, cursor + pageSize);
  const pageWithMaterialArrival = await boardPageItems(params.siteKey, page, payload.items, payload.pairPieces, partners,
    cd => payload.resourceCategories?.[cd] === 'grinding', perf);
  const minutes = await prisma.productionScheduleDScheduleMinutes.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: { in: order } },
    select: { fseiban: true, assignees: true, assigneesKnown: true }
  });
  const nonMachine = new Set(minutes.filter((row) => row.assigneesKnown && !isMachineSectionAssigned(row.assignees)).map((row) => row.fseiban));
  const excelNonMachineFseibans = order.filter((fseiban) => nonMachine.has(fseiban));
  const processView = ({ seibanOrder, uncheckedFseibans, alternatePartKeys, alternateRows }: PlanningState['processStates']['grinding']) =>
    ({ registeredFseibans: seibanOrder, uncheckedFseibans, alternatePartKeys, alternateRows });
  perf.flush({ snapshotReused: Boolean(params.snapshotId), itemCount: orderedItems.length, fseibanCount: selected.length });
  return {
    ...(params.includePieces ? { pieceCapabilities: { createEnabled: process.env.SESSAKU_PIECES_CREATE_ENABLED === 'true', includePieces: true } } : {}),
    siteKey: params.siteKey,
    category: params.category,
    view: params.view,
    sourceRevision: boardRevision(stateForRead),
    boardVersion: stateForRead.version,
    registeredFseibans: order,
    plantRegisteredFseibans: payload.plantRegisteredFseibans, excelNonMachineFseibans,
    uncheckedFseibans: stateForRead.uncheckedFseibans,
    alternatePartKeys: stateForRead.alternatePartKeys,
    alternateRows: stateForRead.alternateRows,
    processStates: {
      grinding: processView(stateForRead.processStates.grinding),
      cutting: processView(stateForRead.processStates.cutting)
    },
    seibanOrder: selected,
    resources: payload.resources,
    resourceCategories: payload.resourceCategories,
    dueSource: params.dueSource ?? 'excel',
    items: pageWithMaterialArrival,
    laneRevisions: payload.laneRevisions, testBars: payload.testBars ?? [],
    nextTestBarSequence: payload.nextTestBarSequence ?? 1,
    ...(params.category === 'cutting' ? { enteredOrderSupported: true as const } : {}),
    ...(params.includeLoad !== false ? {} : { loadDeferred: true }),
    load: payload.load,
    unknownRequiredMinutesCount: payload.unknownRequiredMinutesCount,
    seibanProgress: payload.seibanProgress,
    machineNames: payload.machineNames ?? {},
    snapshotId,
    nextCursor: cursor + page.length < orderedItems.length ? String(cursor + page.length) : null
  };
}

export async function getGrindingPlanningBoardLoad(params: {
  plant?: PlanningBoardPlant;
  scheduleSource?: GrindingPlanningBoardScheduleSource;
  siteKey: string;
  category: GrindingPlanningBoardCategory;
}): Promise<GrindingPlanningBoardLoadResponse> {
  const perf = createGrindingPlanningBoardPerformance('grinding-planning-board/load');
  const generationBeforeRead = await perf.measure('generationBefore', () => readPlanningSnapshotGenerationDetails(params.siteKey));
  const generationBefore = generationBeforeRead.loadGenerationToken;
  const [winners, policy, sendai] = await perf.measure('baseWhereAndPolicy', () => Promise.all([
    resolveLeaderboardMaterializedWinnersWithGenerationCache(prisma, { generationToken: generationBeforeRead.leaderboardGenerationToken }),
    getResourceCategoryPolicy({ siteKey: params.siteKey }), getSendaiResourceCds()
  ]));
  const [plantScope, excludedFseibans] = [planningPlantScope(sendai, params.plant), await readScheduleSourceExcludedFseibans(params.scheduleSource)];
  const loadPresence = await readScheduleRowPresence();
  const summary = await perf.measure('loadSummary', () => readGrindingPlanningBoardLoadSummary({
    rowPresenceCutoff: loadPresence.cutoff,
    client: prisma,
    leaderboardMaterializedBaseWhere: Prisma.sql`${withScheduleSourceWhere(buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners(PRODUCTION_SCHEDULE_DASHBOARD_ID, [...winners.winnerRowIds], { useCCollation: true }), excludedFseibans)} ${plantScope.where()}`,
    excludedFseibans,
    siteKey: params.siteKey,
    category: params.category,
    isResourceInPlant: plantScope.includes,
    isResourceInCategory: (resourceCd, category) => plantScope.includes(resourceCd) && isCategoryResource(resourceCd, category, policy),
    cache: {
      plant: params.plant ?? 'mishima',
      scheduleSource: params.scheduleSource ?? 'both',
      generationToken: generationBefore,
      readGenerationToken: () => readPlanningLoadGenerationToken(params.siteKey),
      performance: perf
    }
  }));
  const generationAfter = await perf.measure('generationAfter', () => readPlanningLoadGenerationToken(params.siteKey));
  if (!isSamePlanningGenerationIgnoringScheduleImport(generationBefore, generationAfter)) {
    throw new ApiError(409, '一覧の元データが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_SNAPSHOT');
  }
  perf.flush();
  return summary;
}
