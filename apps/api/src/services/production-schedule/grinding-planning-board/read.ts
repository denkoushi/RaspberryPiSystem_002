import { ProjectionCache } from './projection-cache.js';
import { isSourceUnchanged, readSourceSnapshot } from './planning-source-delta.js';
import { surfaceFields, findLslhSurface, findPlacementByProductNo, findLatestVerifyMatchByProductNo } from './arrival-lookups.js';
import { boardLaneRevisions, resourceProcess, resourceSeibanOrder } from './lane-revisions.js';
import { readScheduleRowPresence } from '../schedule-row-presence.service.js';
import { readMissingStandardHoursBoardRows } from '../missing-standard-hours-process.js';
import { readPlanningTestBars } from './test-bars.js';
import { findDepartmentMasterEntries } from '../../department-master/department-master-lookup.js';
import { findWaitingPlanningPairItemIds, planningPairPartners, readPlanningPairs } from './pairs.js';
import { readScheduleSourceExcludedFseibans, withScheduleSourceWhere } from './schedule-source.js';
import { getGrindingPlanningBoardResourceMinutes } from '../grinding-planning-board-resource-minutes.service.js';
import { Prisma } from '@prisma/client';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { findOutsourcedRoutingArrivalByItemId } from '../outsourced-routing-arrival.service.js';
import { prepareArrivalCache } from './arrival-cache.js';
import { enrichRowsWithProcessArrival } from '../process-arrival.service.js';
import { isMachineSectionAssigned } from '../d-schedule-minutes/machine-section-assignee.js';
import type { BoardDueSource } from '../d-schedule-minutes/resolve-board-due-date.js';
import { planningPieceGeneration } from './planning-piece-generation.js';
import { planningOverrides } from './planning-overrides.js';
import { PRODUCTION_SCHEDULE_PLANTS, type GrindingPlanningBoardScheduleSource, type GrindingPlanningBoardCategory, type GrindingPlanningBoardItem, type GrindingPlanningBoardResponse, type GrindingPlanningBoardView } from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { logger } from '../../../lib/logger.js';
import { createGrindingPlanningBoardPerformance } from '../grinding-planning-board-performance.js';
import type { LeaderboardShellSnapshotStore } from '../leaderboard/leaderboard-shell-snapshot.store.js';
import { findMaterialArrivalStatusByPart, materialArrivalLookupKey } from '../../purchase-order-lookup/material-arrival-status.service.js';
import { resolveLeaderboardMaterializedWinnersWithGenerationCache } from '../leaderboard/leaderboard-materialized-winner-cache.js';
import { buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners } from '../row-resolver/max-product-no-winner-materialization.js';
import { readGrindingPlanningBoardLoadSummary } from '../grinding-planning-board-load-summary.js';
import { resolveSeibanMachineDisplayNamesBatched } from '../seiban-machine-display-names.service.js';
import { planningPlantScope, resolveFirstProcessState, type PlanningBoardPlant, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, asRowData, isCategoryResource, progressMapToRecord, type DbClient, type PlanningSnapshotPayload, type PlanningState, type ReusablePlanningPayload, uniqueFseibans, valueAsString } from './shared.js';
import { attachPlanningBoardCompletionBlinks, readUndismissedMountSeibans } from './mount-write.js';
import { readPlanningResourceCandidates } from './source.js';
import { preparePlanningSource, readMovedSource } from './planning-source-cache.js';
import { planningGenerationKeyIgnoringScheduleImport } from './generation-compare.js';
import { createBuildLimiter, createPayloadBuildQueue, needsFullBoard } from './payload-build-queue.js';
import { MAX_REUSABLE_PLANNING_PAYLOADS, REUSABLE_PLANNING_PAYLOAD_TTL_MS, boardRevision, fallbackPlanningSnapshotStore, ensurePlanningBoardState, readState, isPlanningSnapshotPayload, readPlanningSnapshotGenerationDetails, reusablePlanningPayloads, stateOrder } from './state.js';
import { readAsOf } from './read-as-of.js';
import { includesCutting, projectCurrentBoard, type SavedLaneProjection } from './project-board.js';

export { getGrindingPlanningBoardLoad } from './read-load.js';

type PlanningPayloadRequest = { plant?: PlanningBoardPlant; scheduleSource?: GrindingPlanningBoardScheduleSource; includePieces?: boolean; dueSource?: BoardDueSource; siteKey: string; category: GrindingPlanningBoardCategory; view: GrindingPlanningBoardView; fseibans?: string[]; completionFilter?: 'all' | 'complete' | 'incomplete'; includeLoad?: boolean; includeMountedSeibans?: boolean; snapshotStore?: LeaderboardShellSnapshotStore };
type PlanningPayloadBuild = { orderedIds: readonly string[]; payload: PlanningSnapshotPayload; context: PlanningPayloadContext };

let planningReadSequence = 0;

/** Everything a continuation repeats from its first page. It needs no current board state. */
type PlanningContinuation = { resourceCategories?: PlanningSnapshotPayload['resourceCategories']; requestKey: string; state: PlanningState; order: string[]; selected: string[] };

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

async function preparePlanningPayload(client: Prisma.TransactionClient, params: PlanningPayloadRequest, perf: ReturnType<typeof createGrindingPlanningBoardPerformance>) {
  const readOrder = ++planningReadSequence;
  const snapshot = await readSourceSnapshot(client);
  const stateForRead = await perf.measure('state', () => readState(client, params.siteKey, params.category));
  const order = stateOrder(stateForRead);
  const request = planningRequest(params);
  const { requestedFseibans, completionFilter, includeLoad, includeMountedSeibans } = request;
  const includeLaneRevisions = !requestedFseibans && !includeMountedSeibans && params.includePieces === true;
  const mountScope = includeMountedSeibans && order.length ? readPlanningResourceCandidates(client, params.plant) : undefined;
  const selection = Promise.all([mountScope?.then(scope => readUndismissedMountSeibans(scope, client)) ?? [], readScheduleSourceExcludedFseibans(params.scheduleSource, includeLoad ? undefined : order, client)]).then(([mounts, excludedFseibans]) => {
    const excluded = new Set(excludedFseibans);
    const requested = includeMountedSeibans || requestedFseibans ? new Set([...(requestedFseibans ?? []), ...mounts.map(({ fseiban }) => fseiban)]) : undefined;
    const selected = order.filter((value) => (!requested || requested.has(value)) && !excluded.has(value));
    return { excludedFseibans, selected, pieceScope: includeLoad ? undefined : { fseibans: includeLaneRevisions ? order : selected } };
  });
  const generationBeforeRead = await perf.measure('generationBefore', () => readPlanningSnapshotGenerationDetails(params.siteKey, selection.then(({ pieceScope }) => pieceScope), client, true, snapshot));
  const { excludedFseibans, selected } = await selection;
  const token = generationBeforeRead.generationToken;
  const fullRequest: typeof request = { ...request, requestedFseibans: undefined,
    scheduleSource: 'both', completionFilter: 'all', includeMountedSeibans: false };
  const fullKey = planningRequestKey(params.siteKey, fullRequest);
  // The resolved selection replaces the requested one: different requests with the same rows share a payload.
  const filterFingerprint = planningRequestKey(params.siteKey, { ...request, requestedFseibans: undefined }, { fseibans: selected, excludedFseibans, includeLaneRevisions });
  const store = params.snapshotStore ?? fallbackPlanningSnapshotStore;
  let reusablePayloads = reusablePlanningPayloads.get(store);
  if (!reusablePayloads) {
    reusablePayloads = new Map();
    reusablePlanningPayloads.set(store, reusablePayloads);
  }
  return { snapshot, snapshotToken: token, token, fullRequest, fullKey, cacheKey: filterFingerprint, readOrder, mountScope, params, perf, stateForRead, generationBeforeRead, order, selected, excludedFseibans, completionFilter, includeLoad, includeLaneRevisions, filterFingerprint, store, reusablePayloads, request };
}

type PlanningPayloadContext = Awaited<ReturnType<typeof preparePlanningPayload>>;
type PlanningPayloadBuildRequest = { context: PlanningPayloadContext; lastUsedAtMs: number };
// Shared by every snapshot store, so this is the limit of the whole API process.
const planningPayloadBuildLimiter = createBuildLimiter(2);
// Every generation leaves a full board behind its cursor. Readers page back to back with a 15 s request timeout,
// so a cursor idle this long is abandoned; a slower reader gets the usual 409 and starts over.
const PLANNING_SNAPSHOT_IDLE_TTL_MS = 60_000;
const planningPayloadBuildQueues = new WeakMap<LeaderboardShellSnapshotStore, ReturnType<typeof createPayloadBuildQueue<PlanningPayloadBuildRequest, PlanningPayloadBuild>>>();

async function findReusablePlanningPayload(client: Prisma.TransactionClient, context: PlanningPayloadContext): Promise<ReusablePlanningPayload | undefined> {
  const { params, reusablePayloads, cacheKey, generationBeforeRead } = context;
  const candidate: OrderedPayload | undefined = reusablePayloads.get(cacheKey);
  if (!candidate || candidate.siteKey !== params.siteKey || candidate.expiresAtMs <= Date.now() ||
    candidate.generationToken !== (cacheKey === context.fullKey ? context.token : context.snapshotToken) ||
    !await isSourceUnchanged(client, candidate.snapshot, generationBeforeRead.components.rowPresenceKey)) return;
  // Still current as of this request, so the next one need not compare the same records again.
  candidate.snapshot = context.snapshot;
  return candidate;
}

async function readFullGeneration(client: Prisma.TransactionClient, context: PlanningPayloadContext) {
  const { generationBeforeRead, order, selected, includeLoad, includeLaneRevisions } = context;
  if (includeLoad || includeLaneRevisions || selected.length === order.length) return;
  // Keep snapshotToken scoped to the selection even when joining a full build.
  generationBeforeRead.pieceIndex = undefined;
  generationBeforeRead.components.pieceSetFingerprint = await planningPieceGeneration(
    client, { fseibans: order }, context.snapshot, index => { generationBeforeRead.pieceIndex = index; }
  );
  context.token = generationBeforeRead.generationToken = JSON.stringify(generationBeforeRead.components);
}

const withoutBlink = new WeakMap<GrindingPlanningBoardItem, GrindingPlanningBoardItem>();
const splitSeibans = new WeakMap<PlanningSnapshotPayload, Set<string>>();

function selectBoard(context: PlanningPayloadContext, payload: PlanningSnapshotPayload, orderedIds: readonly string[]): PlanningPayloadBuild {
  if (context.cacheKey !== context.fullKey) return { context, payload, orderedIds };
  const { selected, completionFilter, includeLaneRevisions } = context;
  const wanted = new Set(selected);
  const matches = (item: GrindingPlanningBoardItem) => wanted.has(item.fseiban);
  const items = payload.items.filter(matches);
  const filtered = filterCompletion(items, completionFilter);
  const resources = new Set(payload.resources);
  for (const item of filtered) {
    if (item.originalResourceCd) resources.add(item.originalResourceCd);
    if (item.effectiveResourceCd) resources.add(item.effectiveResourceCd);
  }
  const splits = splitSeibans.get(payload);
  const result = { context, orderedIds: filtered.map(item => item.itemId), payload: {
    ...payload, items: completionFilter === 'incomplete' ? items.map(item => withoutBlink.get(item) ?? item) : items,
    pairPieces: includeLaneRevisions || selected.some(f => splits?.has(f)) ? payload.pairPieces?.filter(matches) : undefined,
    laneRevisions: includeLaneRevisions ? payload.laneRevisions : undefined,
    seibanProgress: Object.fromEntries(Object.entries(payload.seibanProgress).filter(([key]) => wanted.has(key))),
    resourceCategories: Object.fromEntries([...resources].flatMap(cd => {
      const process = payload.resourceCategories?.[cd];
      return process ? [[cd, process]] : [];
    }))
  } };
  const full = context.reusablePayloads.get(context.fullKey);
  if (full?.payload === payload && selected.length !== context.order.length && !includeLaneRevisions) {
    retainPlanningPayload(context.reusablePayloads, context.filterFingerprint, {
      ...full, readOrder: context.readOrder, snapshot: context.snapshot, request: context.request,
      generationToken: context.snapshotToken, orderedRowIds: result.orderedIds, payload: result.payload
    });
  }
  return result;
}

function filterCompletion(items: GrindingPlanningBoardItem[], filter: PlanningPayloadContext['completionFilter']) {
  return filter === 'complete' ? items.filter(item => item.isCompleted || item.quantityWarning)
    : filter === 'incomplete' ? items.filter(item => !item.isCompleted || item.quantityWarning) : items;
}

async function buildPlanningPayload(client: Prisma.TransactionClient, context: PlanningPayloadContext) {
  const { params, perf, stateForRead, generationBeforeRead, order, selected, excludedFseibans, completionFilter, includeLoad, includeLaneRevisions } = context;
  const scope = context.mountScope ?? perf.measure('resources', () => readPlanningResourceCandidates(client, params.plant));
  const [plantScope, prepared, missingStandardHoursRows] = await Promise.all([scope,
    perf.measure('source', () => preparePlanningSource({ client, perf, snapshot: context.snapshot,
      siteKey: params.siteKey, category: params.category, plant: params.plant, plantScope: scope,
      pieceIndex: generationBeforeRead.pieceIndex, generation: generationBeforeRead.components, readOrder: context.readOrder, order, selected, includeLaneRevisions, includeLoad
    })),
    perf.measure('missingStandardHours', () => readMissingStandardHoursBoardRows(client))
  ]);
  const { source, names } = prepared;
  // The resource-minutes reader already fans out to three reads internally.
  const resourceMinutes = await getGrindingPlanningBoardResourceMinutes({ siteKey: params.siteKey }, client);
  // A filtered payload holds only the selected seibans, but the cache would keep the bars of the whole category.
  const previous = (['all', 'grinding', 'cutting'] as const).map((category): OrderedPayload | undefined =>
    context.reusablePayloads.get(planningRequestKey(params.siteKey, { ...context.fullRequest, category }))).find(entry => entry?.cache);
  const cache = context.cacheKey === context.fullKey ? previous?.cache ?? { main: new ProjectionCache(), pair: new ProjectionCache() } : undefined;
  const projection = await perf.measure('projection', () => projectCurrentBoard({
    cachedOverrides: includeLoad ? undefined : planningOverrides(client, params.siteKey, context.snapshot, generationBeforeRead.components),
    policy: prepared.policy, plantScope, missingStandardHoursRows, resourceMinutes, includePieces: params.includePieces, dueSource: params.dueSource, client, siteKey: params.siteKey, category: params.category, view: params.view, state: stateForRead, selectedFseibans: new Set(selected), machineNames: new Map(Object.entries(names)), source }, cache));
  const filtered = filterCompletion(projection.items, completionFilter);
  if (includesCutting(params.category)) await attachPlanningBoardCompletionBlinks(client, filtered, projection.items,
    context.cacheKey === context.fullKey ? withoutBlink : undefined);
  // includeLoad always aggregates pieces, regardless of the board projection includePieces flag.
  const [loadPresence, loadWinners] = includeLoad ? await Promise.all([readScheduleRowPresence(client), resolveLeaderboardMaterializedWinnersWithGenerationCache(client, { planningSnapshot: true, generationToken: source.generationToken })]) : [];
  const [tests, loadSummary] = await Promise.all([readPlanningTestBars(client, params.siteKey), includeLoad ? perf.measure('loadSummary', () => readGrindingPlanningBoardLoadSummary({
    resourceMinutes,
    missingStandardHoursRows,
    rowPresenceCutoff: loadPresence?.cutoff,
    client,
    leaderboardMaterializedBaseWhere: Prisma.sql`${withScheduleSourceWhere(buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners(PRODUCTION_SCHEDULE_DASHBOARD_ID, [...loadWinners!.winnerRowIds], { useCCollation: true }), excludedFseibans)} ${plantScope.where()}`,
    excludedFseibans,
    siteKey: params.siteKey,
    category: params.category,
    isResourceInPlant: plantScope.includes,
    isResourceInCategory: (resourceCd, category) => plantScope.includes(resourceCd) && isCategoryResource(resourceCd, category, projection.policy),
    cache: {
      plant: params.plant ?? 'mishima',
      scheduleSource: params.scheduleSource ?? 'both',
      snapshot: context.snapshot, presenceKey: generationBeforeRead.components.rowPresenceKey,
      generationToken: generationBeforeRead.loadGenerationToken,
      owner: prisma,
      performance: perf
    }
  })) : { load: [], unknownRequiredMinutesCount: 0 }]);
  const resources = plantScope.resources(params.category, projection.policy);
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
  if (projection.splitRows.length) splitSeibans.set(payload, new Set(projection.splitRows.map(row =>
    valueAsString(asRowData(row.rowData), 'FSEIBAN'))));
  prepared.retain();
  return { started: prepared.started, orderedIds, payload, cache };
}

type OrderedPayload = ReusablePlanningPayload & { readOrder?: number; cache?: { main: ProjectionCache; pair: ProjectionCache } };

function retainPlanningPayload(entries: Map<string, OrderedPayload>, key: string, entry: OrderedPayload): void {
  const current = entries.get(key);
  if (current && current !== entry && (current.readOrder ?? -1) >= (entry.readOrder ?? -1)) return;
  entries.delete(key);
  entries.set(key, entry);
  if (entries.size > MAX_REUSABLE_PLANNING_PAYLOADS) entries.delete(entries.keys().next().value!);
}

async function buildReusablePlanningPayload(client: Prisma.TransactionClient, { context, lastUsedAtMs }: PlanningPayloadBuildRequest): Promise<PlanningPayloadBuild> {
  const { cacheKey, reusablePayloads, params, request } = context;
  const generationToken = cacheKey === context.fullKey ? context.token : context.snapshotToken;
  const { started, orderedIds, payload, cache } = await buildPlanningPayload(client, cacheKey === context.fullKey
    ? { ...context, selected: context.order, includeLaneRevisions: !!request.includePieces, completionFilter: 'all' }
    : context);
  retainPlanningPayload(reusablePayloads, cacheKey, {
    cache, readOrder: context.readOrder, siteKey: params.siteKey, generationToken, orderedRowIds: orderedIds, payload,
    request: cacheKey === context.fullKey ? context.fullRequest : request,
    snapshot: context.snapshot, expiresAtMs: started + REUSABLE_PLANNING_PAYLOAD_TTL_MS, lastUsedAtMs
  });
  return { orderedIds, payload, context };
}

async function readPlanningPayload(params: PlanningPayloadRequest, perf: PlanningPayloadContext['perf'], lastUsedAtMs = Date.now()): Promise<PlanningPayloadBuild> {
  await ensurePlanningBoardState(params.siteKey);
  const store = params.snapshotStore ?? fallbackPlanningSnapshotStore;
  let enqueue = planningPayloadBuildQueues.get(store);
  if (!enqueue) {
    enqueue = createPayloadBuildQueue(planningPayloadBuildLimiter);
    planningPayloadBuildQueues.set(store, enqueue);
  }
  const queue = enqueue;
  const attempt = (alone: boolean) => readAsOf(async client => {
    const context = await preparePlanningPayload(client, params, perf);
    const reusable = await findReusablePlanningPayload(client, context);
    if (reusable) return { result: selectBoard(context, reusable.payload, reusable.orderedRowIds) };
    await readFullGeneration(client, context);
    const { token, fullKey, request, generationBeforeRead } = context;
    const lane = (id: string) => JSON.stringify([id, planningGenerationKeyIgnoringScheduleImport(generationBeforeRead.generationToken)]);
    const fullLane = lane(fullKey);
    const canJoin = async (running?: string) => {
      if (!running) return false;
      const [runningToken, snapshot] = JSON.parse(running) as string[];
      return runningToken === token && isSourceUnchanged(client, snapshot, generationBeforeRead.components.rowPresenceKey);
    };
    let verified: string | undefined;
    if (!context.includeLoad) {
      context.cacheKey = fullKey;
      const full = await findReusablePlanningPayload(client, context);
      if (full) return { result: selectBoard(context, full.payload, full.orderedRowIds) };
      if (alone) context.cacheKey = context.filterFingerprint;
      else if (!context.reusablePayloads.has(fullKey) && !needsFullBoard(request.requestedFseibans, context.selected.length, context.order.length)) {
        const pending = queue.runningToken(fullLane);
        if (pending && await canJoin(pending)) verified = pending;
        else if (!await canJoin(queue.waitingToken(fullLane))) context.cacheKey = context.filterFingerprint;
      }
    }
    const whole = context.cacheKey === fullKey;
    // An unfiltered request has the same key as the full board, so mark the lane of its own build.
    const key = whole ? fullLane : lane('own:' + planningRequestKey(params.siteKey, request));
    const running = verified ?? queue.runningToken(key);
    const joins = running && (verified || await canJoin(running));
    if (joins && queue.runningToken(key) !== running) {
      const completed = await findReusablePlanningPayload(client, context);
      if (completed) return { result: selectBoard(context, completed.payload, completed.orderedRowIds) };
    }
    const build = queue(key, { order: context.readOrder, token: joins ? running! : JSON.stringify([token, context.snapshot]), context: { context, lastUsedAtMs } }, (request, immediate) => {
      if (immediate) return buildReusablePlanningPayload(client, request);
      return readAsOf(async tx => {
        const fresh = await preparePlanningPayload(tx, request.context.params, request.context.perf);
        if (whole) {
          await readFullGeneration(tx, fresh);
          fresh.cacheKey = fresh.fullKey;
        }
        return buildReusablePlanningPayload(tx, { ...request, context: fresh });
      });
    });
    if (build.immediate) {
      const result = await build.promise;
      return { result: selectBoard(context, result.payload, result.orderedIds) };
    }
    // Release the connection before waiting. The build may fail while Prisma closes this transaction.
    void build.promise.catch(() => undefined);
    return { build, context, joined: joins && build.shared ? running : undefined };
  });
  let retried = false;
  let waited = false;
  for (;;) {
    // Under steady changes other callers' builds may never match. After one, build this selection alone: its lane always matches.
    const next = await attempt(waited);
    if (next.result) return next.result;
    const { build, context, joined } = next;
    let result: PlanningPayloadBuild;
    try {
      result = await build.promise;
    } catch (error) {
      if (!build.shared || retried) throw error;
      retried = true;
      continue;
    }
    if (joined === JSON.stringify([result.context.token, result.context.snapshot])) {
      return selectBoard(context, result.payload, result.orderedIds);
    }
    // A waiting build re-read state and selection. A different caller must resolve its own selection
    // again and validate the published payload against that read, even if its generation looks equal.
    if (planningRequestKey(params.siteKey, context.request) === planningRequestKey(params.siteKey, result.context.request)) {
      return selectBoard(result.context, result.payload, result.orderedIds);
    }
    waited = true;
  }
}

const MAX_PLANNING_REWARM_ENTRIES = 3;
type PlanningRewarm = { promise: Promise<void>; timer?: ReturnType<typeof setTimeout>; running: boolean; rerun: boolean; finish: () => void };
const planningRewarms = new WeakMap<LeaderboardShellSnapshotStore, Map<string, PlanningRewarm>>();

export async function warmGrindingPlanningBoardPayload(params: PlanningPayloadRequest, withArrivals: boolean): Promise<void> {
  const perf = createGrindingPlanningBoardPerformance('grinding-planning-board/startup-warmup');
  const { orderedIds, payload } = await readPlanningPayload(params, perf);
  if (!withArrivals) return;
  // Arrivals are kept per page, so read the pages a kiosk asks for: a short first one, then full ones.
  const byId = new Map(payload.items.map(item => [item.itemId, item]));
  const items = orderedIds.flatMap(id => byId.get(id) ?? []);
  try {
    for (let start = 0, size = DEFAULT_PAGE_SIZE; start < items.length; start += size, size = MAX_PAGE_SIZE) {
      await readPlanningItemsWithArrival(items.slice(start, start + size), params.siteKey, perf);
    }
  } catch (error) {
    // The board itself is warm, so its site must still be announced. The next reader reads the missing arrivals.
    logger.warn({ err: error, siteKey: params.siteKey, category: params.category }, 'Grinding planning board startup arrival warmup failed');
  }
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
      const { context } = await readPlanningPayload({ siteKey, ...request, fseibans: requestedFseibans, snapshotStore: store }, createGrindingPlanningBoardPerformance('grinding-planning-board/rewarm'), entry.lastUsedAtMs);
      if (previousFingerprint !== context.cacheKey && context.reusablePayloads.get(previousFingerprint) === entry) {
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
  const cache = await perf.measure('arrivalCache', () => prepareArrivalCache());
  // 一番重い工程の入荷と、残りの読み取りの2列だけを同時に進める。DB 接続を使い切って完了操作などを待たせないため、列は増やさない。
  const [{ placementByProductNo, arrivalRows, verifyMatchByProductNo }, { materialArrivalByPart, outsourcedByItemId, manualArrivals, firstProcessArrivals, lslhSurface, destinations }] = await Promise.all([
    (async () => {
      // 配膳先も随時変わるため、保存済みの projection を変更せず応答にだけ付ける。
      const placementByProductNo = await perf.measure('placement', () => findPlacementByProductNo(page));
      const arrivalRows = await perf.measure('processArrival', async () => cache?.process(page, siteKey, new Set(placementByProductNo.keys())) ?? enrichRowsWithProcessArrival(page.map((item) => ({
        id: item.itemId, sourceRowId: item.sourceRowId,
        rowData: { FSEIBAN: item.fseiban, FHINCD: item.fhincd, ProductNo: item.productNo, FKOJUN: item.processOrder }
      })), { siteKey: siteKey, locationKey: siteKey, includeFirstProcess: true, placedProductNos: new Set(placementByProductNo.keys()) }));
      const verifyMatchByProductNo = await perf.measure('verifyMatch', () => findLatestVerifyMatchByProductNo(
        [...new Set(arrivalRows.filter((row) => row.isFirstProcess).map((row) => String(row.rowData.ProductNo ?? '').trim()).filter(Boolean))]));
      return { placementByProductNo, arrivalRows, verifyMatchByProductNo };
    })(),
    (async () => {
      const materialArrivalByPart = await perf.measure('materialArrival', async () => cache?.material(page) ?? findMaterialArrivalStatusByPart(page));
      const outsourcedByItemId = await perf.measure('outsourcedRouting', () => cache?.outsourced(page) ?? findOutsourcedRoutingArrivalByItemId(page));
      const manualArrivals = await perf.measure('manualArrival', () => prisma.productionScheduleGrindingPlanningBoardArrival.findMany({
        where: arrivalWhere, select: { itemKey: true, arrivalDate: true }
      }));
      const firstProcessArrivals = await perf.measure('firstProcessArrival', () => prisma.productionScheduleGrindingPlanningBoardFirstProcessArrival.findMany({
        where: arrivalWhere, select: { itemKey: true, state: true, recordedAt: true }
      }));
      const lslhSurface = await perf.measure('lslhSurface', () => cache?.surface(page) ?? findLslhSurface(page));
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
  if (includesCutting(category)) await attachPlanningBoardCompletionBlinks(client, page, projection.items);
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
  snapshot.payload.resourceCategories ??= continuation.resourceCategories;
  return { snapshotId, orderedIds: snapshot.orderedRowIds, payload: snapshot.payload, continuation };
}

async function startPlanningSnapshot(params: PlanningPayloadRequest, perf: ReturnType<typeof createGrindingPlanningBoardPerformance>): Promise<PlanningSnapshotPage> {
  const { context, orderedIds, payload } = await readPlanningPayload(params, perf);
  const { stateForRead, snapshotToken: generationToken, cacheKey, order, selected, filterFingerprint, store, reusablePayloads, request } = context;
  const continuation: PlanningContinuation = { resourceCategories: payload.resourceCategories, requestKey: planningRequestKey(params.siteKey, request), state: stateForRead, order, selected };
  // Give every first-page request a full cursor lifetime, even when its
  // payload was reused. Keep previous IDs valid for readers already paging.
  const snapshotId = store.create({ orderedRowIds: orderedIds, partialOrdering: false, filterFingerprint, generationToken, locationKey: params.siteKey, siteKey: params.siteKey, payload, continuation, idleTtlMs: PLANNING_SNAPSHOT_IDLE_TTL_MS });
  // Refresh recency without extending the completed payload's fixed age.
  const completed: OrderedPayload | undefined = reusablePayloads.get(cacheKey);
  if (completed?.generationToken === (cacheKey === context.fullKey ? context.token : generationToken)) {
    completed.lastUsedAtMs = Date.now();
    if (cacheKey !== context.fullKey) completed.request = request;
    retainPlanningPayload(reusablePayloads, cacheKey, completed);
  }
  return { snapshotId, orderedIds, payload, continuation };
}

export async function getGrindingPlanningBoard(params: PlanningPayloadRequest & { cursor?: number; pageSize?: number; snapshotId?: string }): Promise<GrindingPlanningBoardResponse> {
  if ((params.cursor ?? 0) > 0 && !params.snapshotId) throw new ApiError(400, '続きの cursor には snapshotId が必要です', undefined, 'INVALID_PLANNING_BOARD_CURSOR');
  const perf = createGrindingPlanningBoardPerformance('grinding-planning-board');
  const { snapshotId, orderedIds, payload, continuation: { state: stateForRead, order, selected } } = params.snapshotId
    ? continuePlanningSnapshot(params, params.snapshotId) : await startPlanningSnapshot(params, perf);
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
