import type { GrindingPlanningBoardCategory, GrindingPlanningBoardItem, GrindingPlanningBoardScheduleSource, GrindingPlanningBoardTestBar, GrindingPlanningBoardView } from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import type { BoardDueSource } from '../d-schedule-minutes/resolve-board-due-date.js';
import type { GrindingPlanningBoardPerformance } from '../grinding-planning-board-performance.js';
import type { LeaderboardShellSnapshotStore } from '../leaderboard/leaderboard-shell-snapshot.store.js';
import { normalizePlanningBoardLaneResourceCd, PlanningBoardSnapshotStaleError, readPlanningBoardLaneVersions, registerPlanningBoardLanes, samePlanningBoardLaneVersions } from './lane-versions.js';
import { readUndismissedMountSeibans } from './mount-write.js';
import { readScheduleSourceExcludedFseibans } from './schedule-source.js';
import { uniqueFseibans, type PlanningSnapshotPayload, type ReusablePlanningPayload } from './shared.js';
import { MAX_REUSABLE_PLANNING_PAYLOADS, REUSABLE_PLANNING_PAYLOAD_TTL_MS, fallbackPlanningSnapshotStore, getOrCreateState, isPlanningStateAlignedWithGeneration, readPlanningSnapshotGenerationDetails, readPlanningSnapshotGenerationToken, reusablePlanningPayloads, stateOrder } from './state.js';

export function includesCutting(category: GrindingPlanningBoardCategory): boolean {
  return category === 'cutting' || category === 'all';
}

export type PlanningPayloadRequest = { scheduleSource?: GrindingPlanningBoardScheduleSource; includePieces?: boolean; dueSource?: BoardDueSource; siteKey: string; category: GrindingPlanningBoardCategory; view: GrindingPlanningBoardView; fseibans?: string[]; completionFilter?: 'all' | 'complete' | 'incomplete'; includeLoad?: boolean; includeMountedSeibans?: boolean; snapshotStore?: LeaderboardShellSnapshotStore };
type PlanningPayloadBuild = { orderedIds: readonly string[]; payload: PlanningSnapshotPayload; generationToken: string };
type LaneVersions = NonNullable<PlanningSnapshotPayload['laneVersions']>;
const inFlightPlanningPayloads = new WeakMap<LeaderboardShellSnapshotStore, Map<string, Promise<PlanningPayloadBuild>>>();
const MAX_PLANNING_LANE_READ_ATTEMPTS = 3;

function includesMountedSeibans(params: PlanningPayloadRequest): boolean {
  return params.includeMountedSeibans === true && includesCutting(params.category) && params.completionFilter === 'complete';
}

async function preparePlanningPayload(params: PlanningPayloadRequest, perf: GrindingPlanningBoardPerformance, laneVersions?: LaneVersions) {
  // Capture the state returned by the ensure/read and then compare it with the
  // state fields in the generation token. A final token after the source/load
  // work still rejects CSV, state, or override updates during the request.
  const stateForRead = await perf.measure('state', () => getOrCreateState(params.siteKey, [], prisma));
  const order = stateOrder(stateForRead);
  const requestedFseibans = params.fseibans && params.fseibans.length > 0 ? uniqueFseibans(params.fseibans) : undefined;
  const completionFilter = params.completionFilter ?? 'all';
  const includeLoad = params.includeLoad !== false;
  const includeMountedSeibans = includesMountedSeibans(params);
  const mounted = includeMountedSeibans && order.length ? readUndismissedMountSeibans() : []; // An undismissed blink outlives its seiban's column.
  // Capture the other source generations while resolving the selected piece parents,
  // so a schedule-source update during selection still invalidates the final token.
  const selection = Promise.all([mounted, readScheduleSourceExcludedFseibans(params.scheduleSource, includeLoad ? undefined : order)]).then(([mounts, excludedFseibans]) => {
    const excluded = new Set(excludedFseibans);
    const requested = includeMountedSeibans || requestedFseibans ? new Set([...(requestedFseibans ?? []), ...mounts.map(({ fseiban }) => fseiban)]) : undefined;
    const selected = order.filter((value) => (!requested || requested.has(value)) && !excluded.has(value));
    return { excludedFseibans, selected, pieceScope: includeLoad ? undefined : { fseibans: selected } };
  });
  const generationBeforeRead = await perf.measure('generationBefore', () =>
    readPlanningSnapshotGenerationDetails(params.siteKey, selection.then(({ pieceScope }) => pieceScope), laneVersions));
  const { excludedFseibans, selected, pieceScope } = await selection;
  if (!isPlanningStateAlignedWithGeneration(stateForRead, generationBeforeRead)) {
    throw new PlanningBoardSnapshotStaleError();
  }
  const includeLaneRevisions = !requestedFseibans && !includeMountedSeibans && params.includePieces === true && (params.scheduleSource == null || params.scheduleSource === 'both');
  const filterFingerprint = JSON.stringify({ scheduleSource: params.scheduleSource ?? 'both', excludedFseibans, dueSource: params.dueSource ?? 'excel', siteKey: params.siteKey, category: params.category, view: params.view, fseibans: selected, completionFilter, includeLoad, includePieces: params.includePieces ?? false, includeLaneRevisions, includeMountedSeibans: includeMountedSeibans === true, includeLaneVersions: laneVersions !== undefined });
  const store = params.snapshotStore ?? fallbackPlanningSnapshotStore;
  let reusablePayloads = reusablePlanningPayloads.get(store);
  if (!reusablePayloads) {
    reusablePayloads = new Map();
    reusablePlanningPayloads.set(store, reusablePayloads);
  }
  const request: ReusablePlanningPayload['request'] = { scheduleSource: params.scheduleSource ?? 'both', dueSource: params.dueSource ?? 'excel', category: params.category, view: params.view, requestedFseibans, completionFilter, includeLoad, includePieces: params.includePieces ?? false, includeMountedSeibans: params.includeMountedSeibans };
  return { params, perf, stateForRead, generationBeforeRead, laneVersions, pieceScope, order, selected, excludedFseibans, completionFilter, includeLoad, includeLaneRevisions, filterFingerprint, store, reusablePayloads, request };
}

export type PlanningPayloadContext = Awaited<ReturnType<typeof preparePlanningPayload>>;

async function laneVersionsMatch(siteKey: string, expected: LaneVersions, perf: GrindingPlanningBoardPerformance): Promise<boolean> {
  const current = await perf.measure('laneVersionsAfter', () => readPlanningBoardLaneVersions(siteKey));
  return samePlanningBoardLaneVersions(current, expected);
}

export async function assertLaneVersionsUnchanged({ params, laneVersions, perf }: PlanningPayloadContext): Promise<void> {
  if (laneVersions && !await laneVersionsMatch(params.siteKey, laneVersions, perf)) throw new PlanningBoardSnapshotStaleError(true);
}

export async function withPlanningPayloadContext<T>(
  params: PlanningPayloadRequest & { snapshotId?: string },
  perf: GrindingPlanningBoardPerformance,
  read: (context: PlanningPayloadContext) => Promise<T>
): Promise<T> {
  const editable = !params.fseibans?.some((value) => value.trim()) && !includesMountedSeibans(params);
  for (let attempt = 1; ; attempt += 1) {
    const laneVersions = editable ? await perf.measure('laneVersionsBefore', () => readPlanningBoardLaneVersions(params.siteKey)) : undefined;
    try {
      return await read(await preparePlanningPayload(params, perf, laneVersions));
    } catch (error) {
      // A continuation belongs to its original generation. The existing 409 makes the client restart at page one.
      if (!laneVersions || params.snapshotId || attempt === MAX_PLANNING_LANE_READ_ATTEMPTS ||
        !(error instanceof ApiError) || error.code !== 'STALE_PLANNING_BOARD_SNAPSHOT') throw error;
      if (error instanceof PlanningBoardSnapshotStaleError && error.laneVersionsChanged) continue;
      if (await laneVersionsMatch(params.siteKey, laneVersions, perf)) throw error;
    }
  }
}

export async function findReusablePlanningPayload(context: PlanningPayloadContext): Promise<ReusablePlanningPayload | undefined> {
  const { params, perf, reusablePayloads, filterFingerprint, generationBeforeRead, pieceScope, laneVersions } = context;
  const candidate = reusablePayloads.get(filterFingerprint);
  if (candidate && candidate.siteKey === params.siteKey && candidate.expiresAtMs > Date.now() &&
    candidate.generationToken === generationBeforeRead.generationToken && (!laneVersions || candidate.payload.laneVersions)) {
    const generation = await perf.measure('generationSnapshot', () => readPlanningSnapshotGenerationToken(params.siteKey, pieceScope, laneVersions));
    if (candidate.generationToken === generation) return candidate;
  }
  return undefined;
}

export function registerMissingPlanningPayloadLanes(
  { params, laneVersions, perf }: PlanningPayloadContext,
  resources: readonly string[],
  { allItems, pairPieces }: { allItems: readonly GrindingPlanningBoardItem[]; pairPieces?: readonly GrindingPlanningBoardItem[] },
  testBars: readonly GrindingPlanningBoardTestBar[]
): Promise<void> | undefined {
  if (!laneVersions) return undefined;
  const missingLanes = new Set<string>();
  const addMissingLane = (resourceCd: string | null) => {
    const key = normalizePlanningBoardLaneResourceCd(resourceCd);
    if (!Object.hasOwn(laneVersions, key)) missingLanes.add(key);
  };
  addMissingLane(null); // Also an empty destination.
  for (const resourceCd of resources) addMissingLane(resourceCd);
  for (const item of [...allItems, ...(pairPieces ?? [])]) {
    addMissingLane(item.originalResourceCd);
    addMissingLane(item.effectiveResourceCd);
  }
  for (const bar of testBars) addMissingLane(bar.resourceCd);
  if (missingLanes.size) {
    return perf.measure('registerLanes', () => registerPlanningBoardLanes(params.siteKey, [...missingLanes]));
  }
  return undefined;
}

export function retainPlanningPayload(entries: Map<string, ReusablePlanningPayload>, key: string, entry: ReusablePlanningPayload): void {
  entries.delete(key);
  entries.set(key, entry);
  if (entries.size > MAX_REUSABLE_PLANNING_PAYLOADS) entries.delete(entries.keys().next().value!);
}

export async function getOrBuildPlanningPayload(
  context: PlanningPayloadContext,
  buildPlanningPayload: (context: PlanningPayloadContext) => Promise<Pick<PlanningPayloadBuild, 'orderedIds' | 'payload'>>,
  lastUsedAtMs = Date.now()
): Promise<PlanningPayloadBuild> {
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
    } catch (error) {
      if (error instanceof ApiError && error.code === 'STALE_PLANNING_BOARD_SNAPSHOT') throw error;
      // A failed shared build must not prevent this caller from trying once.
    }
  }
  const build = buildPlanningPayload(context).then(({ orderedIds, payload }) => {
    retainPlanningPayload(reusablePayloads, filterFingerprint, {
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
