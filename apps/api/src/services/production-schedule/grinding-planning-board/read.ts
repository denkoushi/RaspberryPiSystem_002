import { getSendaiResourceCds } from '../resource-master.service.js';
import { boardLaneRevisions } from './lane-revisions.js';
import { readScheduleRowPresence } from '../schedule-row-presence.service.js';
import { readMissingStandardHoursBoardRows, type MissingStandardHoursBoardRow } from '../missing-standard-hours-process.js';
import { readPlanningTestBars } from './test-bars.js';
import { isLaterProcessOrder } from '../process-order.js';
import { findDepartmentMasterEntries } from '../../department-master/department-master-lookup.js';
import { findWaitingPlanningPairItemIds, planningPairPartners, readPlanningPairs } from './pairs.js';
import { getGrindingPlanningBoardResourceCapacity } from '../grinding-planning-board-resource-capacity.service.js';
import { readScheduleSourceExcludedFseibans, withScheduleSourceWhere } from './schedule-source.js';
import { getGrindingPlanningBoardResourceMinutes } from '../grinding-planning-board-resource-minutes.service.js';
import { Prisma } from '@prisma/client';
import { LSLH_SURFACE_PROCESS_CODES, PRODUCTION_SCHEDULE_DASHBOARD_ID, PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID } from '../constants.js';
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
import { getResourceCategoryPolicy, isProductionScheduleGrindingResourceCd } from '../policies/resource-category-policy.service.js';
import { buildGrindingPlanningBoardLogicalKey, projectGrindingPlanningBoard } from '../grinding-planning-board-projection.js';
import type { GrindingPlanningBoardProjectionInput } from '../grinding-planning-board-projection-input.types.js';
import { resolveLeaderboardMaterializedWinnersWithGenerationCache } from '../leaderboard/leaderboard-materialized-winner-cache.js';
import { buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners } from '../row-resolver/max-product-no-winner-materialization.js';
import { readGrindingPlanningBoardLoadSummary } from '../grinding-planning-board-load-summary.js';
import { resolveSeibanMachineDisplayNamesBatched } from '../seiban-machine-display-names.service.js';
import { planningPlantScope, type PlanningBoardPlant, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, asRowData, isCategoryResource, progressMapToRecord, type DbClient, type PlanningSnapshotPayload, type PlanningSource, type PlanningState, type ReusablePlanningPayload, type RowDetail, type WinnerRow, uniqueFseibans, valueAsString } from './shared.js';
import { attachPlanningBoardCompletionBlinks, readUndismissedMountSeibans } from './mount-write.js';
import { readOverrides, readPlanningResourceCandidates, readRanks } from './source.js';
import { readPlanningSource } from './planning-source.js';
import { MAX_REUSABLE_PLANNING_PAYLOADS, REUSABLE_PLANNING_PAYLOAD_TTL_MS, boardRevision, fallbackPlanningSnapshotStore, getOrCreateState, isPlanningSnapshotPayload, isPlanningStateAlignedWithGeneration, isSamePlanningGenerationIgnoringScheduleImport, readPlanningSnapshotGenerationDetails, readPlanningLoadGenerationToken, readPlanningSnapshotGenerationToken, reusablePlanningPayloads, stateAlternatePartKeys, stateUncheckedFseibans, stateOrder } from './state.js';


function includesCutting(category: GrindingPlanningBoardCategory): boolean {
  return category === 'cutting' || category === 'all';
}

async function projectCurrentBoard(params: { missingStandardHoursRows?: readonly MissingStandardHoursBoardRow[]; resourceMinutes: GrindingPlanningBoardResourceMinutesResponse; includePieces?: boolean; dueSource?: BoardDueSource; client: DbClient; siteKey: string; category: GrindingPlanningBoardCategory; view: GrindingPlanningBoardView; state: PlanningState; selectedFseibans?: ReadonlySet<string>; machineNames?: ReadonlyMap<string, string | null>; source: PlanningSource; plantScope: ReturnType<typeof planningPlantScope> }): Promise<{ allItems: GrindingPlanningBoardItem[]; items: GrindingPlanningBoardItem[]; pairPieces?: GrindingPlanningBoardItem[]; load: GrindingPlanningBoardLoad[]; unknownRequiredMinutesCount: number; progress: ReturnType<typeof projectGrindingPlanningBoard>['progress']; policy: Awaited<ReturnType<typeof getResourceCategoryPolicy>>; overrides: Map<string, ProductionScheduleGrindingPlanningBoardOverride>; sourceRows: WinnerRow[]; details: Map<string, RowDetail> }> {
  const { source, plantScope } = params;
  const rows = source.rows;
  const [policy, overrides, mounts] = await Promise.all([
    getResourceCategoryPolicy({ siteKey: params.siteKey }), readOverrides(params.client, params.siteKey),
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
    readRanks(params.client, displayRowIds, params.siteKey),
    params.includePieces ? getGrindingPlanningBoardResourceCapacity({ siteKey: params.siteKey }, params.client) : undefined
  ]);
  const input: GrindingPlanningBoardProjectionInput = { missingStandardHoursRows: params.missingStandardHoursRows, resourceCapacity, resourceMinutes: params.resourceMinutes, pieceSets: source.pieceSets, includePieces: params.includePieces, dueSource: params.dueSource, rows, details, ranks, overrides, progressRows: source.progressRows, category: params.category, view: params.view, seibanOrder: stateOrder(params.state), selectedFseibans: params.selectedFseibans, machineNameBySeiban: params.machineNames, isResourceInCategory: (resourceCd, category) => plantScope.includes(resourceCd) && isCategoryResource(resourceCd, category, policy) };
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
const inFlightPlanningPayloads = new WeakMap<LeaderboardShellSnapshotStore, Map<string, Promise<PlanningPayloadBuild>>>();

async function preparePlanningPayload(params: PlanningPayloadRequest, perf: ReturnType<typeof createGrindingPlanningBoardPerformance>) {
  // Capture the state returned by the ensure/read and then compare it with the
  // state fields in the generation token. A final token after the source/load
  // work still rejects state or override updates (not schedule-import drift).
  const stateForRead = await perf.measure('state', () => getOrCreateState(params.siteKey, prisma));
  const order = stateOrder(stateForRead);
  const requestedFseibans = params.fseibans && params.fseibans.length > 0 ? uniqueFseibans(params.fseibans) : undefined;
  const completionFilter = params.completionFilter ?? 'all';
  const includeLoad = params.includeLoad !== false;
  const includeMountedSeibans = params.includeMountedSeibans && includesCutting(params.category) && completionFilter === 'complete';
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
  const filterFingerprint = JSON.stringify({ plant: params.plant ?? 'mishima', scheduleSource: params.scheduleSource ?? 'both', excludedFseibans, dueSource: params.dueSource ?? 'excel', siteKey: params.siteKey, category: params.category, view: params.view, fseibans: selected, completionFilter, includeLoad, includePieces: params.includePieces ?? false, includeLaneRevisions, includeMountedSeibans: includeMountedSeibans === true });
  const store = params.snapshotStore ?? fallbackPlanningSnapshotStore;
  let reusablePayloads = reusablePlanningPayloads.get(store);
  if (!reusablePayloads) {
    reusablePayloads = new Map();
    reusablePlanningPayloads.set(store, reusablePayloads);
  }
  const request: ReusablePlanningPayload['request'] = { plant: params.plant ?? 'mishima', scheduleSource: params.scheduleSource ?? 'both', dueSource: params.dueSource ?? 'excel', category: params.category, view: params.view, requestedFseibans, completionFilter, includeLoad, includePieces: params.includePieces ?? false, includeMountedSeibans };
  return { mountScope, params, perf, stateForRead, generationBeforeRead, pieceScope, order, selected, excludedFseibans, completionFilter, includeLoad, includeLaneRevisions, filterFingerprint, store, reusablePayloads, request };
}

type PlanningPayloadContext = Awaited<ReturnType<typeof preparePlanningPayload>>;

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
  const [plantScope, source, { names, missingStandardHoursRows }] = await Promise.all([scope,
    perf.measure('source', () => readPlanningSource({ registeredFseibans: order, plantScope: scope, siteKey: params.siteKey, category: params.category, fseibans: selected, leaderboardGenerationToken: generationBeforeRead.leaderboardGenerationToken })),
    (async () => ({ names: await perf.measure('machineNames', () => resolveSeibanMachineDisplayNamesBatched(order)), missingStandardHoursRows: await perf.measure('missingStandardHours', () => readMissingStandardHoursBoardRows(prisma)) }))()
  ]);
  // The resource-minutes reader already fans out to three reads internally.
  const resourceMinutes = await getGrindingPlanningBoardResourceMinutes({ siteKey: params.siteKey });
  const projection = await perf.measure('projection', () => projectCurrentBoard({ plantScope, missingStandardHoursRows, resourceMinutes, includePieces: params.includePieces, dueSource: params.dueSource, client: prisma, siteKey: params.siteKey, category: params.category, view: params.view, state: stateForRead, selectedFseibans: new Set(selected), machineNames: new Map(Object.entries(names.machineNames)), source }));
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
  if (!isSamePlanningGenerationIgnoringScheduleImport(generationBeforeRead.generationToken, generation)) throw new ApiError(409, '一覧の元データが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_SNAPSHOT');
  const drifted = generation !== generationBeforeRead.generationToken;
  const orderedIds = filtered.map((item) => item.itemId);
  const testBars = tests.testBars.filter((item) => plantScope.includes(item.resourceCd) && isCategoryResource(item.resourceCd, params.category, projection.policy));
  const payload: PlanningSnapshotPayload = {
    plantRegisteredFseibans: source.plantRegisteredFseibans, testBars, laneRevisions: includeLaneRevisions ? boardLaneRevisions(resources, projection.allItems, testBars, order) : undefined,
    nextTestBarSequence: tests.nextTestBarSequence,
    items: projection.items,
    pairPieces: projection.pairPieces,
    load: loadSummary.load,
    unknownRequiredMinutesCount: loadSummary.unknownRequiredMinutesCount,
    seibanProgress: progressMapToRecord(projection.progress.bySeiban),
    machineNames: names.machineNames,
    resources,
    resourceCategories: Object.fromEntries([...new Set([...resources, ...filtered.flatMap((item) =>
      [item.originalResourceCd, item.effectiveResourceCd].filter((cd): cd is string => Boolean(cd)))])].map((cd) =>
      [cd, isProductionScheduleGrindingResourceCd(cd, projection.policy) ? 'grinding' : 'cutting']))
  };
  return { orderedIds, payload, drifted };
}

function retainPlanningPayload(entries: Map<string, ReusablePlanningPayload>, key: string, entry: ReusablePlanningPayload): void {
  entries.delete(key);
  entries.set(key, entry);
  if (entries.size > MAX_REUSABLE_PLANNING_PAYLOADS) entries.delete(entries.keys().next().value!);
}

async function getOrBuildPlanningPayload(context: PlanningPayloadContext, lastUsedAtMs = Date.now()): Promise<PlanningPayloadBuild> {
  const { store, filterFingerprint, generationBeforeRead, reusablePayloads, params, request } = context;
  const generationToken = generationBeforeRead.generationToken;
  const key = JSON.stringify([filterFingerprint, generationToken]);
  let builds = inFlightPlanningPayloads.get(store);
  if (!builds) {
    builds = new Map();
    inFlightPlanningPayloads.set(store, builds);
  }
  const pending = builds.get(key);
  if (pending) {
    try {
      return await pending;
    } catch {
      // A failed shared build must not prevent this caller from trying once.
    }
  }
  const build = buildPlanningPayload(context).then(({ orderedIds, payload, drifted }) => {
    // A build that saw schedule-import drift is served once but must not replace a newer reusable entry.
    if (!drifted) retainPlanningPayload(reusablePayloads, filterFingerprint, {
      siteKey: params.siteKey, generationToken, orderedRowIds: orderedIds, payload, request,
      expiresAtMs: Date.now() + REUSABLE_PLANNING_PAYLOAD_TTL_MS, lastUsedAtMs
    });
    return { orderedIds, payload, generationToken };
  }).finally(() => {
    if (builds.get(key) === build) builds.delete(key);
  });
  builds.set(key, build);
  return build;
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

// Literal values so the planner can use csv_dashboard_row_fkojunst_lslh_surface_idx (partial index).
const LSLH_SURFACE_INDEX_PREDICATE = Prisma.raw(
  `r."csvDashboardId" = '${PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID}'`
  + ` AND r."rowData"->>'FKOTEICD' IN (${LSLH_SURFACE_PROCESS_CODES.map((code) => `'${code}'`).join(', ')})`
);

/** True when every LSLH step of the order comes before this process, e.g. the regrind after the part comes back. */
function isAfterEverySurfaceProcess(processOrder: string, surfaceOrders: readonly string[] | undefined): boolean {
  return Boolean(surfaceOrders?.length) && surfaceOrders!.every((surface) => isLaterProcessOrder(processOrder, surface));
}

type SurfaceStep = { processOrder: string; code: string | null };

/** The first LSLH step after this process: where the part is sent out to. */
function nextSurfaceStep(processOrder: string, steps: readonly SurfaceStep[] | undefined): SurfaceStep | undefined {
  return steps?.filter((step) => isLaterProcessOrder(step.processOrder, processOrder))
    .reduce<SurfaceStep | undefined>((first, step) => !first || isLaterProcessOrder(first.processOrder, step.processOrder) ? step : first, undefined);
}

function surfaceFields(
  processOrder: string,
  steps: readonly SurfaceStep[] | undefined,
  destinations: ReadonlyMap<string, { name: string }>
): Pick<GrindingPlanningBoardItem, 'afterLslhSurface' | 'sendOutDestinationName'> {
  if (isAfterEverySurfaceProcess(processOrder, steps?.map((step) => step.processOrder))) return { afterLslhSurface: true };
  const code = nextSurfaceStep(processOrder, steps)?.code;
  const name = code ? destinations.get(code)?.name : undefined;
  return name ? { sendOutDestinationName: name } : {};
}

async function findLslhSurface(items: readonly GrindingPlanningBoardItem[]) {
  if (!items.length) return { productNos: new Set<string>(), fhincds: new Set<string>(), stepsByProductNo: new Map<string, SurfaceStep[]>() };
  const productNos = [...new Set(items.map((item) => item.productNo.trim()).filter(Boolean))];
  const fhincds = [...new Set(items.map((item) => item.fhincd))];
  const matches = await prisma.$queryRaw<Array<{ productNo: string | null; fhincd: string | null; processOrder: string | null; code?: string | null }>>(Prisma.sql`
    SELECT DISTINCT BTRIM(r."rowData"->>'FSEZONO') AS "productNo", NULL::text AS "fhincd", BTRIM(r."rowData"->>'FKOJUN') AS "processOrder",
      BTRIM(r."rowData"->>'FKOTEICD') AS "code"
    FROM "CsvDashboardRow" r
    WHERE ${LSLH_SURFACE_INDEX_PREDICATE}
      AND BTRIM(r."rowData"->>'FSEZONO') IN (${Prisma.join(productNos.length ? productNos : [''])})
    UNION ALL
    SELECT NULL::text AS "productNo", p."fhincd", NULL::text AS "processOrder", NULL::text AS "code"
    FROM "ProductionSchedulePartProcessingType" p
    WHERE p."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND p."processingType" = 'LSLH'
      AND p."fhincd" IN (${Prisma.join(fhincds)})
  `);
  return {
    productNos: new Set(matches.flatMap((row) => row.productNo == null ? [] : [row.productNo])),
    fhincds: new Set(matches.flatMap((row) => row.fhincd == null ? [] : [row.fhincd])),
    stepsByProductNo: matches.reduce((steps, row) => {
      if (row.productNo != null && row.processOrder) {
        steps.set(row.productNo, [...steps.get(row.productNo) ?? [], { processOrder: row.processOrder, code: row.code ?? null }]);
      }
      return steps;
    }, new Map<string, SurfaceStep[]>())
  };
}

async function findPlacementByProductNo(items: readonly GrindingPlanningBoardItem[]) {
  const productNos = [...new Set(items.map((item) => item.productNo.trim()).filter(Boolean))];
  const placements = new Map<string, NonNullable<GrindingPlanningBoardItem['placement']>>();
  if (!productNos.length) return placements;
  const states = await prisma.orderPlacementBranchState.findMany({
    where: { slipKind: 'manufacturing_order', manufacturingOrderBarcodeRaw: { in: productNos } },
    select: { manufacturingOrderBarcodeRaw: true, shelfCodeRaw: true, updatedAt: true },
    orderBy: { updatedAt: 'desc' }
  });
  if (!states.length) return placements;
  const shelves = await prisma.mobilePlacementShelf.findMany({
    where: { shelfCodeRaw: { in: [...new Set(states.map((state) => state.shelfCodeRaw))] } },
    select: { shelfCodeRaw: true, displayLabel: true }
  });
  const labels = new Map(shelves.map((shelf) => [shelf.shelfCodeRaw, shelf.displayLabel]));
  for (const state of states) {
    const placement = placements.get(state.manufacturingOrderBarcodeRaw) ?? { shelves: [] };
    if (!placement.shelves.some((shelf) => shelf.shelfCodeRaw === state.shelfCodeRaw)) {
      placement.shelves.push({ shelfCodeRaw: state.shelfCodeRaw, label: labels.get(state.shelfCodeRaw) || state.shelfCodeRaw,
        placedAt: state.updatedAt.toISOString() });
    }
    placements.set(state.manufacturingOrderBarcodeRaw, placement);
  }
  return placements;
}

// スマートフォンの照合で一致した製造オーダは社内で加工する品なので、最初の工程は来ているとみなす。
async function findLatestVerifyMatchByProductNo(productNos: readonly string[]) {
  if (!productNos.length) return new Map<string, Date>();
  const rows = await prisma.mobileSlipVerifyRecord.groupBy({
    by: ['transferOrderBarcodeRaw'],
    where: { outcome: 'match', transferOrderBarcodeRaw: { in: [...productNos] } },
    _max: { verifiedAt: true }
  });
  return new Map(rows.flatMap((row) => row._max.verifiedAt ? [[row.transferOrderBarcodeRaw, row._max.verifiedAt] as const] : []));
}

export async function readPlanningItemsWithArrival(page: readonly GrindingPlanningBoardItem[], siteKey: string, perf: ReturnType<typeof createGrindingPlanningBoardPerformance>) {
  if (!page.length) return [];
  // 材料の入荷状況は購買CSVの取込で変わるため、スナップショットや itemRevision に含めず応答のたびに付ける。
  const materialArrivalByPart = await perf.measure('materialArrival', () => findMaterialArrivalStatusByPart(page));
  const outsourcedByItemId = await perf.measure('outsourcedRouting', () => findOutsourcedRoutingArrivalByItemId(page));
  // 配膳先も随時変わるため、保存済みの projection を変更せず応答にだけ付ける。
  const placementByProductNo = await perf.measure('placement', () => findPlacementByProductNo(page));
  const arrivalRows = await perf.measure('processArrival', () => enrichRowsWithProcessArrival(page.map((item) => ({
    id: item.itemId, sourceRowId: item.sourceRowId,
    rowData: { FSEIBAN: item.fseiban, FHINCD: item.fhincd, ProductNo: item.productNo, FKOJUN: item.processOrder }
  })), { siteKey: siteKey, locationKey: siteKey, includeFirstProcess: true, placedProductNos: new Set(placementByProductNo.keys()) }));
  const arrivalKeys = [...new Set(page.flatMap((item) => item.parentItemId ? [item.itemId, item.parentItemId] : [item.itemId]))];
  const manualArrivals = page.length ? await perf.measure('manualArrival', () => prisma.productionScheduleGrindingPlanningBoardArrival.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: siteKey,
      itemKey: { in: arrivalKeys } },
    select: { itemKey: true, arrivalDate: true }
  })) : [];
  const firstProcessArrivals = page.length ? await perf.measure('firstProcessArrival', () => prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: siteKey,
      itemKey: { in: arrivalKeys } },
    select: { itemKey: true, state: true, recordedAt: true }
  })) : [];
  const verifyMatchByProductNo = page.length ? await perf.measure('verifyMatch', () => findLatestVerifyMatchByProductNo(
    [...new Set(arrivalRows.filter((row) => row.isFirstProcess).map((row) => String(row.rowData.ProductNo ?? '').trim()).filter(Boolean))])) : new Map<string, Date>();
  const firstProcessByKey = new Map(firstProcessArrivals.map((arrival) => [arrival.itemKey, arrival]));
  const manualArrivalDates = new Map<string, string>();
  for (const arrival of manualArrivals) {
    const date = arrival.arrivalDate.toISOString().slice(0, 10);
    if (date > (manualArrivalDates.get(arrival.itemKey) ?? '')) manualArrivalDates.set(arrival.itemKey, date);
  }
  const arrivalById = new Map(arrivalRows.map((row) => [row.id, row]));
  const lslhSurface = await perf.measure('lslhSurface', () => findLslhSurface(page));
  const destinationCodes = [...new Set([...lslhSurface.stepsByProductNo.values()].flat().flatMap((step) => step.code ? [step.code] : []))];
  const destinations = destinationCodes.length ? await findDepartmentMasterEntries(destinationCodes, new Date()) : new Map<string, { name: string }>();
  return page.map((item) => {
    const arrival = materialArrivalByPart.get(materialArrivalLookupKey(item.fseiban, item.fhincd));
    const placement = placementByProductNo.get(item.productNo.trim());
    const isFirstProcess = arrivalById.get(item.itemId)?.isFirstProcess ?? false;
    const ownManual = isFirstProcess ? firstProcessByKey.get(item.itemId) : undefined;
    const parentManual = isFirstProcess && item.parentItemId ? firstProcessByKey.get(item.parentItemId) : undefined;
    const manual = ownManual && parentManual && parentManual.recordedAt > ownManual.recordedAt ? parentManual : ownManual ?? parentManual;
    const verifiedAt = verifyMatchByProductNo.get(item.productNo.trim());
    const newerPlacement = manual && (placement?.shelves.some((shelf) => new Date(shelf.placedAt).getTime() > manual.recordedAt.getTime())
      || (verifiedAt != null && verifiedAt.getTime() > manual.recordedAt.getTime()));
    const firstProcessState = manual?.state === 'arrived' ? 'arrived' as const
      : manual?.state === 'excluded' && !newerPlacement ? 'excluded' as const : null;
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

export async function getGrindingPlanningBoard(params: PlanningPayloadRequest & { cursor?: number; pageSize?: number; snapshotId?: string }): Promise<GrindingPlanningBoardResponse> {
  if ((params.cursor ?? 0) > 0 && !params.snapshotId) throw new ApiError(400, '続きの cursor には snapshotId が必要です', undefined, 'INVALID_PLANNING_BOARD_CURSOR');
  const perf = createGrindingPlanningBoardPerformance('grinding-planning-board');
  const context = await preparePlanningPayload(params, perf);
  const { stateForRead, generationBeforeRead, order, selected, includeLoad, filterFingerprint, store, reusablePayloads } = context;
  let snapshotId = params.snapshotId ?? '';
  let reusablePayload: ReusablePlanningPayload | undefined;
  if (!snapshotId) {
    reusablePayload = await findReusablePlanningPayload(context);
    if (!reusablePayload) reusablePayloads.delete(filterFingerprint);
  }
  let orderedIds: readonly string[];
  let payload: PlanningSnapshotPayload;
  if (snapshotId) {
    const snapshot = store.get(snapshotId);
    const sameScope = snapshot != null && snapshot.siteKey === params.siteKey && snapshot.locationKey === params.siteKey && snapshot.filterFingerprint === filterFingerprint;
    const generation = generationBeforeRead.generationToken;
    if (!snapshot || !sameScope || !isSamePlanningGenerationIgnoringScheduleImport(snapshot.generationToken, generation) || snapshot.partialOrdering || !isPlanningSnapshotPayload(snapshot.payload)) {
      // A binding mismatch may refer to another terminal/site/filter. Do not
      // let one caller delete a valid snapshot owned by that scope.
      if (sameScope) store.delete(snapshotId);
      throw new ApiError(409, '一覧が更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_SNAPSHOT');
    }
    orderedIds = snapshot.orderedRowIds;
    payload = snapshot.payload;
  } else if (reusablePayload) {
    orderedIds = reusablePayload.orderedRowIds;
    payload = reusablePayload.payload;
  } else {
    ({ orderedIds, payload } = await getOrBuildPlanningPayload(context));
  }
  if (!params.snapshotId) {
    // Give every first-page request a full cursor lifetime, even when its
    // payload was reused. Keep previous IDs valid for readers already paging.
    snapshotId = store.create({ orderedRowIds: orderedIds, partialOrdering: false, filterFingerprint, generationToken: generationBeforeRead.generationToken, locationKey: params.siteKey, siteKey: params.siteKey, payload });
    // Refresh recency without extending the completed payload's fixed age.
    const completed = reusablePayloads.get(filterFingerprint);
    if (completed?.generationToken === generationBeforeRead.generationToken) {
      completed.lastUsedAtMs = Date.now();
      completed.request = context.request;
      retainPlanningPayload(reusablePayloads, filterFingerprint, completed);
    }
  }
  if (!payload.resourceCategories) {
    const policy = await getResourceCategoryPolicy({ siteKey: params.siteKey });
    payload.resourceCategories = Object.fromEntries([...new Set([...payload.resources, ...payload.items.flatMap((item) =>
      [item.originalResourceCd, item.effectiveResourceCd].filter((cd): cd is string => Boolean(cd)))])].map((cd) =>
      [cd, isProductionScheduleGrindingResourceCd(cd, policy) ? 'grinding' : 'cutting']));
  }
  const byId = new Map(payload.items.map((item) => [item.itemId, item]));
  const orderedItems = orderedIds.map((id) => byId.get(id)).filter((item): item is GrindingPlanningBoardItem => item != null);
  const cursor = Math.max(params.cursor ?? 0, 0);
  const pageSize = Math.min(Math.max(params.pageSize ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
  const partners = params.category !== 'cutting' && orderedItems.length
    ? planningPairPartners(await perf.measure('pairs', () => readPlanningPairs(params.siteKey)))
    : new Map<string, string>();
  const isPairMember = (item: GrindingPlanningBoardItem) =>
    !item.standardHoursMissing && item.processOrder.trim() !== '' && partners.has(item.fhincd.trim())
    && Boolean(item.originalResourceCd && payload.resourceCategories?.[item.originalResourceCd] === 'grinding');
  const pairItems = partners.size ? payload.items.filter(isPairMember) : [];
  const splitCounterparts = payload.pairPieces?.filter(isPairMember) ?? [];
  const splitRowIds = new Set(splitCounterparts.map((item) => item.sourceRowId));
  const counterpartItems = [...pairItems.filter((item) => !splitRowIds.has(item.sourceRowId)), ...splitCounterparts];
  const toEnrich = [...pairItems, ...splitCounterparts];
  const enriched = new Map<string, Awaited<ReturnType<typeof readPlanningItemsWithArrival>>[number]>();
  // Arrival inputs change independently of the projection snapshot.
  for (let offset = 0; offset < toEnrich.length; offset += MAX_PAGE_SIZE) {
    const items = await readPlanningItemsWithArrival(toEnrich.slice(offset, offset + MAX_PAGE_SIZE), params.siteKey, perf);
    for (const item of items) enriched.set(item.itemId, item);
  }
  const waiting = findWaitingPlanningPairItemIds(pairItems.map((item) => enriched.get(item.itemId)!),
    counterpartItems.map((item) => enriched.get(item.itemId)!), partners);
  const page = orderedItems.slice(cursor, cursor + pageSize);
  const remaining = await readPlanningItemsWithArrival(page.filter((item) => !enriched.has(item.itemId)), params.siteKey, perf);
  for (const item of remaining) enriched.set(item.itemId, item);
  const pageWithMaterialArrival = page.map((item) => ({ ...enriched.get(item.itemId)!, waitingForPair: waiting.has(item.itemId) }));
  const minutes = await prisma.productionScheduleDScheduleMinutes.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: { in: order } },
    select: { fseiban: true, assignees: true, assigneesKnown: true }
  });
  const nonMachine = new Set(minutes.filter((row) => row.assigneesKnown && !isMachineSectionAssigned(row.assignees)).map((row) => row.fseiban));
  const excelNonMachineFseibans = order.filter((fseiban) => nonMachine.has(fseiban));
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
    uncheckedFseibans: stateUncheckedFseibans(stateForRead, excelNonMachineFseibans),
    ...(stateForRead.alternatePartKeys != null ? { alternatePartKeys: stateAlternatePartKeys(stateForRead) } : {}),
    seibanOrder: selected,
    resources: payload.resources,
    resourceCategories: payload.resourceCategories,
    dueSource: params.dueSource ?? 'excel',
    items: pageWithMaterialArrival,
    laneRevisions: payload.laneRevisions, testBars: payload.testBars ?? [],
    nextTestBarSequence: payload.nextTestBarSequence ?? 1,
    ...(params.category === 'cutting' ? { enteredOrderSupported: true as const } : {}),
    ...(includeLoad ? {} : { loadDeferred: true }),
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
