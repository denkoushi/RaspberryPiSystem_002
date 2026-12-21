import { grindingPlanningBoardLaneKey, classifyPlanningBoardConflict, PLANNING_BOARD_OPERATION_LEDGER_RETENTION_MS, reorderAlternatePartKeys } from '@raspi-system/shared-types';
import { openDB } from 'idb';

import { applyOptimisticOverride } from '../planningBoardPageModel';
import { samePlanningBoardReorderBand } from '../planningBoardReorderBand';
import { resolveGrindingPlanningBoardResource, sortGrindingPlanningBoardItems, sortMixedPlanningBoardLane } from '../sortGrindingPlanningBoardItems';

import { acceptPiece, advancePiece, minutesResources, pieceVersions, projectPiece, structural, type PieceData, type PieceResult } from './planningBoardOutboxPieces';
import { acceptSettings, isSettings, overlaps, sameModelDetails, settingsVersions } from './planningBoardOutboxSettings';
import { acceptAdvanced, pruneTestBars, projectAdvanced, resolveAliases, sameItemExceptRank, type AdvancedData } from './planningBoardOutboxTestBars';

import type {
  PlanningPairRecord, GrindingPlanningBoardTestBar, GrindingPlanningBoardBar as BoardBar, GrindingPlanningBoardResponse as Board, GrindingPlanningBoardOverridesResponse, PlanningBoardExpectedVersions,
  PlanningBoardOperation as Operation, PlanningBoardOperationScope as Scope, PlanningBoardOperationRequest as Request,
  GrindingPlanningBoardResourceCapacityResponse as Capacity, ProductionScheduleSameModelResourceGroupsResponse as Groups, PlanningBoardConflictDetails
} from '@raspi-system/shared-types';
import type { DBSchema } from 'idb';

export { projectCapacity, projectGroups } from './planningBoardOutboxSettings';

export type Result = GrindingPlanningBoardOverridesResponse & PieceResult & {
  capacityResult?: Capacity; groupsResult?: Groups;
  scopeRevision?: string; sourceGenerationToken?: string; pair?: PlanningPairRecord;
  testBar?: GrindingPlanningBoardTestBar; nextTestBarSequence?: number;
  seibanOrder?: string[]; uncheckedFseibans?: string[]; alternatePartKeys?: string[]; countingStartedAt?: string;
};
export class PlanningBoardOutboxPreconditionError extends Error {}
export class PlanningBoardOutboxInvalidResponseError extends Error {}
type BaseQuery = { view: string; completionFilter: string; dueSource: string };
export type Confirmed = Scope & { board: Board } & Partial<Pick<BaseQuery, 'completionFilter' | 'dueSource'>>;
export const scopeKey = (s: Scope) => JSON.stringify([s.devicePartition, s.siteKey, s.plant, s.scheduleSource, s.category]);
const sameScope = (a: Scope, b: Scope) => scopeKey(a) === scopeKey(b);
const jstArrivalDate = (createdAt: number) => new Date(createdAt + 9 * 3600000).toISOString().slice(0, 10);

export function project(confirmed: Confirmed, operations: readonly Operation[]): Board {
  const seen = new Set<string>();
  let board = confirmed.board;
  for (const op of operations.filter(o => o.operationType === 'resource-minutes/source'
    ? o.siteKey === confirmed.siteKey && o.devicePartition === confirmed.devicePartition : sameScope(o, confirmed)).sort((a, b) => a.sequence - b.sequence)) {
    if (seen.has(op.operationId)) continue;
    seen.add(op.operationId);
    if ('fhincd' in op.payload || op.operationType === 'resource-minutes/source') board = projectPiece(board, op);
    else if ('expectedSettingsVersion' in op.payload) continue;
    else if (op.operationType === 'seiban-order') {
      const { fseibans, addByDueDate } = op.payload;
      const order = addByDueDate ? [...new Set([...board.registeredFseibans, ...fseibans])] : fseibans;
      board = { ...board, registeredFseibans: order, seibanOrder: order,
        uncheckedFseibans: (op.payload.expectedUncheckedFseibans ?? board.uncheckedFseibans).filter(id => order.includes(id)) };
    } else if (op.operationType === 'seiban-checks') {
      const { uncheckedFseibans, alternateChange, alternateOrder } = op.payload;
      if (alternateOrder) {
        board = { ...board, alternatePartKeys: reorderAlternatePartKeys(board.alternatePartKeys ?? [], alternateOrder.keys, board.registeredFseibans) };
      } else if (alternateChange) {
        const keys = new Set(board.alternatePartKeys);
        for (const key of alternateChange.keys) {
          if (alternateChange.checked) keys.add(key); else keys.delete(key);
        }
        board = { ...board, alternatePartKeys: [...keys] };
      } else board = { ...board, uncheckedFseibans };
    } else if (op.operationType === 'mount-timing') {
      const { itemId, countingStartedAt } = op.payload;
      const shift = <T extends BoardBar>(i: T) => i.itemId === itemId ? { ...i, countingStartedAt } : i;
      board = { ...board, items: board.items.map(shift), testBars: board.testBars?.map(shift) };
    } else if (op.operationType === 'arrival') {
      const { itemId, recorded } = op.payload;
      const date = jstArrivalDate(op.createdAt);
      board = { ...board, items: board.items.map(i => i.itemId !== itemId ? i : { ...i,
        manualArrivalDate: recorded ? i.manualArrivalDate ?? date : null, arrived: recorded || Boolean(i.arrivedWithoutManual) }) };
    } else if (op.operationType === 'first-process-arrival') {
      const { itemId, state } = op.payload;
      board = { ...board, items: board.items.map(i => i.itemId !== itemId ? i : { ...i,
        firstProcessState: state, arrived: state ? state === 'arrived' : Boolean(i.arrivedWithoutManual) }) };
    } else if (op.operationType === 'completion') {
      const { itemId, intent } = op.payload;
      const isCompleted = intent === 'complete';
      board = { ...board, items: board.items.map(i => i.itemId !== itemId ? i : { ...i,
        isCompleted, completionSource: isCompleted ? 'manual' : null, mountedResourceCd: null, mountedPalletNo: null, countingStartedAt: null }) };
    } else if (op.operationType === 'overrides') {
      const patches = new Map(op.payload.items.map(i => [i.itemId, i]));
      board = { ...board, items: board.items.map(i => {
        const patch = patches.get(i.itemId);
        if (!patch) return i;
        const updated = applyOptimisticOverride(i, patch);
        return patch.mountedResourceCd === undefined ? updated : { ...updated, mountedResourceCd: patch.mountedResourceCd,
          mountedPalletNo: patch.mountedPalletNo ?? null, countingStartedAt: patch.mountedResourceCd ? i.countingStartedAt : null };
      }), testBars: board.testBars?.map(i => {
        const patch = patches.get(i.itemId);
        return !patch ? i : { ...i, alternateRank: patch.alternateRank ?? i.alternateRank, resourceCd: patch.resourceCd ?? i.resourceCd };
      }) };
    } else if (op.operationType === 'pins') {
      const { pinned } = op.payload;
      const ids = new Set(op.payload.items.map(i => i.itemId));
      board = { ...board, items: board.items.map(i => ids.has(i.itemId) ? { ...i, orderPinned: pinned } : i) };
    } else if (op.operationType === 'rank') {
      const { itemId, alternateRank } = op.payload;
      board = { ...board, items: board.items.map(i => i.itemId === itemId ? { ...i, alternateRank } : i),
        testBars: board.testBars?.map(i => i.itemId === itemId && alternateRank != null ? { ...i, alternateRank } : i) };
    } else if (op.operationType === 'resource-order' || op.operationType === 'resource-order/bulk' || op.operationType === 'resource-move') {
      let ids: string[];
      if (op.operationType === 'resource-move') {
        const { move, items } = op.payload;
        board = { ...board, items: board.items.map(i => i.itemId === move.itemId ? applyOptimisticOverride(i, move) : i) };
        ids = items.map(i => i.itemId);
      } else if (op.operationType === 'resource-order/bulk') {
        ids = op.payload.items.map(i => i.itemId);
        const pins = new Map(op.payload.items.map(({ itemId, orderPinned }: { itemId: string; orderPinned?: boolean }) => [itemId, orderPinned]));
        board = { ...board, items: board.items.map(item => pins.get(item.itemId) === undefined
          ? item : { ...item, orderPinned: pins.get(item.itemId) }) };
      } else {
        const { itemId, targetItemId, placement } = op.payload;
        const source = board.items.find(i => i.itemId === itemId) ?? board.testBars?.find(i => i.itemId === itemId);
        if (!source || source.isCompleted || (source.kind !== 'test' && source.standardHoursMissing)) continue;
        const resource = resolveGrindingPlanningBoardResource(source, 'alternate');
        const lane = board.items.filter(i => !i.isCompleted && !i.standardHoursMissing &&
          resolveGrindingPlanningBoardResource(i, 'alternate') === resource && (source.kind === 'test' ? !i.specialDue : samePlanningBoardReorderBand(i, source)));
        const tests = board.testBars?.filter(t => !t.isCompleted && !t.deletedAt && t.resourceCd === resource);
        const ordered = (source.kind === 'test' || !source.specialDue) && tests?.length
          ? sortMixedPlanningBoardLane([...lane, ...tests])
          : sortGrindingPlanningBoardItems(lane, board.registeredFseibans, 'resource', 'alternate', board);
        ids = ordered.map(i => i.itemId).filter(id => id !== itemId);
        if (!ids.includes(targetItemId)) continue;
        ids.splice(ids.indexOf(targetItemId) + Number(placement === 'after'), 0, itemId);
      }
      const ranks = new Map(ids.map((id, i) => [id, i + 1]));
      const rank = <T extends { itemId: string }>(i: T) => ranks.has(i.itemId) ? { ...i, alternateRank: ranks.get(i.itemId)! } : i;
      board = { ...board, items: board.items.map(rank), testBars: board.testBars?.map(rank) };
    } else board = projectAdvanced(board, op as Operation & import('@raspi-system/shared-types').PlanningBoardAdvancedRequest);
  }
  return board;
}

function versions({ payload: p }: Request): PlanningBoardExpectedVersions {
  if ('fhincd' in p) return pieceVersions(p);
  if ('expectedSettingsVersion' in p) return { items: [], expectedSettingsVersion: p.expectedSettingsVersion };
  if ('scopeRevision' in p) return { items: [], scopeRevision: p.scopeRevision, sourceGenerationToken: p.sourceGenerationToken };
  if ('expectedMemberships' in p) return { items: [], expectedMemberships: p.expectedMemberships };
  if ('tempId' in p) return { sourceRevision: p.sourceRevision, laneRevisions: p.laneRevisions, items: p.afterItem ? [p.afterItem] : [] };
  if ('expectedVersion' in p) return { sourceRevision: p.sourceRevision, laneRevisions: p.laneRevisions,
    items: [{ itemId: 'test:' + p.id, itemRevision: 'test:' + p.id + ':' + p.expectedVersion, overrideVersion: p.expectedVersion }] };
  if ('expectedCountingStartedAt' in p) return { items: [], expectedCountingStartedAt: p.expectedCountingStartedAt };
  if ('fseibans' in p || 'uncheckedFseibans' in p) return { sourceRevision: p.sourceRevision, items: [],
    expectedSeibanOrder: p.expectedSeibanOrder, expectedUncheckedFseibans: p.expectedUncheckedFseibans,
    expectedAlternatePartKeys: 'alternateChange' in p ? p.expectedAlternatePartKeys : undefined };
  const items = 'items' in p ? p.items : [
    { itemId: p.itemId, itemRevision: p.itemRevision, overrideVersion: p.overrideVersion },
    ...('targetItemId' in p ? [{ itemId: p.targetItemId, itemRevision: p.targetItemRevision, overrideVersion: p.targetOverrideVersion }] : [])
  ];
  return { sourceRevision: 'sourceRevision' in p ? p.sourceRevision : undefined, items,
    ...('expectedManualArrivalDate' in p ? { expectedManualArrivalDate: p.expectedManualArrivalDate } : {}),
    ...('expectedFirstProcessState' in p ? { expectedFirstProcessState: p.expectedFirstProcessState } : {}),
    ...('expectedCompleted' in p ? { expectedCompleted: p.expectedCompleted } : {}),
    ...('move' in p ? { expectedMountedResourceCd: p.move.expectedMountedResourceCd } : {}),
    laneRevisions: 'laneRevisions' in p ? p.laneRevisions : undefined };
}

function validProcess(op: Scope & Request) {
  if (op.operationType !== 'seiban-order' && op.operationType !== 'seiban-checks') return true;
  return (op.category === 'grinding' || op.category === 'cutting') && op.payload.process === op.category;
}

function advance(next: Operation, prior: Operation, result: Result, base: Board, timing?: { from: string; to: string }) {
  if (next.state !== 'pending' || next.firstSentAt != null || next.devicePartition !== prior.devicePartition || next.siteKey !== prior.siteKey) return;
  const pieceLane = !!result.pieceResult && next.plant === prior.plant && next.category === prior.category &&
    Object.entries(next.expected.laneRevisions ?? {}).some(([key, rev]) => result.previousLaneRevisions?.[key] === rev);
  if (!pieceLane && prior.operationType !== 'due-scope' && !next.dependencyIds.includes(prior.operationId) && !overlaps(next, prior) && !result.items.some(row => next.targetIds.includes(row.itemId))) return;
  next.dependencyIds = next.dependencyIds.filter(id => id !== prior.operationId);
  if ('expectedSettingsVersion' in next.payload) {
    const { before, after } = settingsVersions(next, prior, result);
    if (before !== undefined && before === next.payload.expectedSettingsVersion && after !== undefined) {
      next.payload.expectedSettingsVersion = after;
      next.expected = versions(next);
    }
    if (!('fhincd' in next.payload)) return;
  }
  advancePiece(next, prior, result);
  const p = next.payload;
  if ('fhincd' in p) return;
  if ('scopeRevision' in p && prior.operationType === 'due-scope' && p.fseiban === prior.payload.fseiban &&
      p.scopeRevision === prior.payload.scopeRevision && p.sourceGenerationToken === result.sourceGenerationToken && result.scopeRevision) {
    p.scopeRevision = result.scopeRevision;
    if ('scopeRevision' in next.expected) next.expected.scopeRevision = result.scopeRevision;
  }
  const sameLaneScope = next.plant === prior.plant && next.category === prior.category;
  const sharedLane = sameLaneScope && (prior.operationType.startsWith('test-bar/') || prior.operationType === 'resource-order' || !!result.testBar) && 'laneRevisions' in p && Boolean(p.laneRevisions) &&
    Object.entries(p.laneRevisions!).some(([key, value]) => value === prior.expected.laneRevisions?.[key]);
  if (next.operationType === 'seiban-order' || next.operationType === 'seiban-checks') {
    const payload = next.payload;
    const before = prior.expected;
    if (prior.operationType.startsWith('seiban-') && payload.sourceRevision === before.sourceRevision) {
      payload.sourceRevision = result.sourceRevision;
      if (result.seibanOrder && before.expectedSeibanOrder &&
          JSON.stringify(payload.expectedSeibanOrder) === JSON.stringify(before.expectedSeibanOrder)) {
        payload.expectedSeibanOrder = result.seibanOrder;
      }
      if (result.uncheckedFseibans && before.expectedUncheckedFseibans &&
          JSON.stringify(payload.expectedUncheckedFseibans) === JSON.stringify(before.expectedUncheckedFseibans)) {
        payload.expectedUncheckedFseibans = result.uncheckedFseibans;
      }
      if (('alternateChange' in payload || 'alternateOrder' in payload) && result.alternatePartKeys && before.expectedAlternatePartKeys &&
          JSON.stringify(payload.expectedAlternatePartKeys) === JSON.stringify(before.expectedAlternatePartKeys)) {
        payload.expectedAlternatePartKeys = result.alternatePartKeys;
        if ('alternateOrder' in payload && payload.alternateOrder?.expectedKeys) {
          const wanted = new Set(payload.alternateOrder.expectedKeys);
          payload.alternateOrder.expectedKeys = result.alternatePartKeys.filter(key => wanted.has(key));
        }
      }
    }
  } else if ('sourceRevision' in p && p.sourceRevision === prior.expected.sourceRevision) {
    p.sourceRevision = result.sourceRevision;
  }
  if (next.operationType === 'mount-timing' && prior.operationType === 'mount-timing' && timing &&
      next.payload.itemId === prior.payload.itemId && next.payload.expectedCountingStartedAt === timing.from) {
    const delta = Date.parse(next.payload.countingStartedAt) - Date.parse(timing.from);
    timing.from = next.payload.countingStartedAt;
    next.payload.expectedCountingStartedAt = timing.to;
    timing.to = next.payload.countingStartedAt = new Date(Date.parse(timing.to) + delta).toISOString();
  }
  const lanes = next.expected.laneRevisions;
  if (sameLaneScope && lanes) {
    for (const [key, value] of Object.entries(lanes)) {
      const usePrevious = prior.operationType === 'due-scope' || 'fhincd' in prior.payload;
      if (!result.laneRevisions?.[key] || (!usePrevious && value !== prior.expected.laneRevisions?.[key]) ||
          ((usePrevious || result.previousLaneRevisions) && result.previousLaneRevisions?.[key] !== value)) continue;
      lanes[key] = result.laneRevisions[key];
      if ('laneRevisions' in p && p.laneRevisions) p.laneRevisions[key] = lanes[key];
    }
  }
  // The mount and completion state normally already reflect the local projection.
  // Only rebase a still-matching precondition for the immediate dependent edit.
  const rows: BoardBar[] = [...result.items, ...(result.testBar ? [result.testBar] : []), ...(result.testBars ?? [])];
  for (const ref of next.expected.items) {
    const row = rows.find(i => i.itemId === ref.itemId);
    if (!row) continue;
    const expected = prior.expected.items.find(i => i.itemId === ref.itemId);
    const provedByDue = prior.operationType === 'due-scope' && 'previousItemRevision' in row && 'previousOverrideVersion' in row &&
      row.previousItemRevision === ref.itemRevision && row.previousOverrideVersion === ref.overrideVersion;
    const provedByPiece = 'fhincd' in prior.payload && result.previousItemRevisions?.[ref.itemId] !== undefined &&
      result.previousItemRevisions[ref.itemId] === ref.itemRevision;
    const provedByExpected = provedByPiece || provedByDue || Boolean(expected && expected.itemRevision === ref.itemRevision && expected.overrideVersion === ref.overrideVersion);
    const before = !provedByExpected && sharedLane
      ? (base.items.find(i => i.itemId === ref.itemId) ?? base.testBars?.find(i => i.itemId === ref.itemId))
      : undefined;
    const provedByLaneRankStep = Boolean(before && before.itemRevision === ref.itemRevision && before.version === ref.overrideVersion &&
      sameItemExceptRank(before, row));
    if (!provedByExpected && !provedByLaneRankStep) continue;
    if (next.operationType === 'arrival' && prior.operationType === 'arrival' && row.kind !== 'test' &&
        row.manualArrivalDate !== undefined && prior.expected.expectedManualArrivalDate !== undefined) {
      const date = jstArrivalDate(prior.createdAt);
      const projected = prior.payload.recorded ? prior.expected.expectedManualArrivalDate ?? date : null;
      if (next.payload.expectedManualArrivalDate === prior.expected.expectedManualArrivalDate ||
          next.payload.expectedManualArrivalDate === projected) next.payload.expectedManualArrivalDate = row.manualArrivalDate;
    }
    if (next.operationType === 'first-process-arrival' && prior.operationType === 'first-process-arrival' && row.kind !== 'test' &&
        row.firstProcessState !== undefined && prior.expected.expectedFirstProcessState !== undefined &&
        next.payload.expectedFirstProcessState === prior.expected.expectedFirstProcessState) {
      next.payload.expectedFirstProcessState = row.firstProcessState;
    }
    if (next.operationType === 'completion' && prior.operationType === 'completion' &&
        next.payload.expectedCompleted === prior.payload.expectedCompleted && row.kind !== 'test') {
      next.payload.expectedCompleted = row.isCompleted;
    }
    if (prior.operationType === 'overrides' && row.kind !== 'test') {
      const change = prior.payload.items.find(i => i.itemId === ref.itemId);
      const target = next.operationType === 'overrides' ? next.payload.items.find(i => i.itemId === ref.itemId)
        : next.operationType === 'resource-move' && next.payload.move.itemId === ref.itemId ? next.payload.move : undefined;
      if (target && change?.mountedResourceCd !== undefined && target.expectedMountedResourceCd === change.expectedMountedResourceCd &&
          row.mountedResourceCd === change.mountedResourceCd) target.expectedMountedResourceCd = row.mountedResourceCd;
    }
    if ('targetItemId' in p && p.targetItemId === ref.itemId) {
      p.targetItemRevision = row.itemRevision;
      p.targetOverrideVersion = row.version;
    } else {
      if ('expectedVersion' in p && 'test:' + p.id === row.itemId) p.expectedVersion = row.version;
      const item = 'items' in p ? p.items.find(i => i.itemId === ref.itemId) : 'tempId' in p ? p.afterItem : p;
      if ('move' in p && p.move.itemId === ref.itemId) {
        p.move.itemRevision = row.itemRevision;
        p.move.overrideVersion = row.version;
      }
      if (item && 'itemRevision' in item) { item.itemRevision = row.itemRevision; item.overrideVersion = row.version; }
    }
  }
  next.expected = versions(next);
  if (next.operationType === 'completion' || next.operationType === 'mount-timing') next.expected.laneRevisions = lanes;
  next.updatedAt = Date.now();
}

export type OutboxData = PieceData & AdvancedData & { resourceCapacity?: Record<string, Capacity & { siteKey?: string }>; sameModelResourceGroups?: Record<string, Groups>; sequence: number; operations: Operation[]; bases: Record<string, Board>; baseQueries?: Record<string, BaseQuery> };
type PairParts = Array<{ partName: string; partCode: string }>;
interface OutboxDB extends DBSchema {
  devices: { key: string; value: OutboxData | PairParts };
}
const empty = (): OutboxData => ({ sequence: 0, operations: [], bases: {} });
const locks = new Map<string, Promise<void>>();
async function exclusive(name: string, run: () => Promise<void>) {
  if (globalThis.navigator?.locks) return navigator.locks.request(name, run);
  const task = (locks.get(name) ?? Promise.resolve()).catch(() => undefined).then(run);
  locks.set(name, task);
  try { await task; } finally { if (locks.get(name) === task) locks.delete(name); }
}

export function createPlanningBoardOutbox(devicePartition: string, options: {
  canSend(op: Operation): Promise<boolean>;
  current(op: Operation): boolean;
  send(op: Operation, base: Board): Promise<Result>;
  changed(data: OutboxData): void;
}) {
  const db = openDB<OutboxDB>('kiosk-planning-board-outbox', 1, {
    upgrade(database) { if (!database.objectStoreNames.contains('devices')) database.createObjectStore('devices'); }
  });
  // One record per device keeps sequence allocation, accepted operations and
  // recovery boards in a single serializable IndexedDB transaction.
  async function read() {
    const data = await (await db).get('devices', devicePartition);
    if (!data || Array.isArray(data)) return empty();
    for (const [siteKey, capacity] of Object.entries(data.resourceCapacity ?? {})) capacity.siteKey = siteKey;
    // Older seiban edits have no explicit process. Discard them before projection or replay.
    return data.operations.every(validProcess) ? data : commit();
  }
  async function commit(update?: (data: OutboxData) => void) {
    const tx = (await db).transaction('devices', 'readwrite');
    try {
      const data = (await tx.store.get(devicePartition)) ?? empty();
      if (Array.isArray(data)) throw new Error('Invalid outbox');
      for (const [siteKey, capacity] of Object.entries(data.resourceCapacity ?? {})) capacity.siteKey = siteKey;
      data.operations = data.operations.filter(validProcess);
      update?.(data);
      pruneTestBars(data);
      await tx.store.put(data, devicePartition);
      await tx.done;
      options.changed(data);
      return data;
    } catch (error) {
      try { tx.abort(); } catch { /* already aborted */ }
      await tx.done.catch(() => undefined);
      throw error;
    }
  }
  async function enqueue(input: Confirmed & Request & { targetIds: string[] }): Promise<void> {
    const { board, completionFilter, dueSource, ...request } = structuredClone(input);
    const key = scopeKey(request);
    const now = Date.now();
    if (request.operationType === 'seiban-order' || request.operationType === 'seiban-checks') {
      request.payload.expectedSeibanOrder ??= board.registeredFseibans;
      if (request.operationType === 'seiban-checks' && (request.payload.alternateChange || request.payload.alternateOrder)) {
        request.payload.expectedAlternatePartKeys ??= board.alternatePartKeys ?? [];
      }
    }
    if (request.operationType === 'due-scope') {
      request.payload.laneCategory = request.category;
      const rows = new Set(request.targetIds);
      request.targetIds.push(...board.items.filter(i => rows.has(i.sourceRowId)).map(i => i.itemId));
    }
    const expected = versions(request);
    if (!validProcess(request) || request.devicePartition !== devicePartition || board.siteKey !== request.siteKey || board.nextCursor != null ||
        (['resource-order/bulk', 'resource-order', 'rank', 'overrides', 'resource-move'].includes(request.operationType) && !Object.keys(expected.laneRevisions ?? {}).length)) throw new PlanningBoardOutboxPreconditionError('確定版を取得してください');
    await commit(data => {
      if (request.operationType === 'completion' || request.operationType === 'mount-timing') {
        const current = project({ ...request, board: data.bases[key] ?? board }, data.operations);
        const row = current.items.find(i => i.itemId === request.payload.itemId) ?? current.testBars?.find(i => i.itemId === request.payload.itemId);
        const lane = row && grindingPlanningBoardLaneKey(row.kind === 'test' ? row.resourceCd : row.effectiveResourceCd ?? row.originalResourceCd);
        if (lane && board.laneRevisions?.[lane]) expected.laneRevisions = { [lane]: board.laneRevisions[lane] };
      }
      const op: Operation = { ...request, schemaVersion: 1, sequence: ++data.sequence, operationId: crypto.randomUUID(),
        expected, dependencyIds: [], state: 'pending', createdAt: now, updatedAt: now, attempts: 0 };
      if ((op.operationType === 'resource-minutes/value' || op.operationType === 'piece/ops-configure') &&
          op.payload.expectedSettingsVersion !== undefined) {
        const steps = data.selfMinutesVersionSteps?.[op.siteKey];
        const seen = new Set<number>();
        let version = op.payload.expectedSettingsVersion;
        while (steps?.[version] !== undefined && !seen.has(version)) {
          seen.add(version);
          version = steps[version];
        }
        op.payload.expectedSettingsVersion = version;
        expected.expectedSettingsVersion = version;
      }
      if (op.operationType === 'resource-minutes/source') {
        op.targetIds = minutesResources(data.resourceMinutes?.[op.siteKey], op.payload.resourceCd);
      }
      if ('fhincd' in op.payload) {
        const p = op.payload;
        const cds = data.resourceMinutes?.[op.siteKey]?.sameModelResourceGroups?.find(group =>
          'resourceCd' in p && group.resourceCds.includes(p.resourceCd))?.resourceCds;
        const related = board.items.filter(i => 'parentItemId' in p ? (i.parentItemId ?? i.itemId) === p.parentItemId :
          i.fhincd?.trim() === p.fhincd && (cds ?? [p.resourceCd]).includes(i.opSplitSourceResourceCd ?? i.effectiveResourceCd ?? i.originalResourceCd ?? ''));
        op.targetIds = [...new Set([...op.targetIds, ...related.map(i => i.itemId)])];
      }
      const stale = data.staleBoardParts?.[op.siteKey];
      if (stale && op.operationType !== 'resource-minutes/value') {
        const parts = new Set(board.items.filter(i => op.targetIds.includes(i.itemId)).map(i => i.fhincd?.trim()));
        if ('fhincd' in op.payload) parts.add(op.payload.fhincd.trim());
        const freshSeq = data.freshBoardSnapshots?.[key]?.[board.snapshotId] ?? 0;
        for (const part of parts) {
          if (!part || !Object.hasOwn(stale, part)) continue;
          if (freshSeq < stale[part]!) throw new PlanningBoardOutboxPreconditionError('保存中…');
        }
      }
      if (data.operations.some(o => {
        if (o.siteKey !== op.siteKey || isSettings(op)) return false;
        if (o.operationType === 'same-model-resource-groups') return op.operationType === 'resource-minutes/value' || op.operationType === 'piece/ops-configure';
        if (structural(o)) return overlaps(o, op, false);
        if (o.operationType !== 'resource-minutes/value' || (op.operationType === 'resource-minutes/value' && !structural(op))) return false;
        const part = o.payload.fhincd.trim();
        return overlaps(o, op, false) || board.items.some(i => i.fhincd?.trim() === part &&
          (op.targetIds.includes(i.itemId) || op.expected.items.some(ref => ref.itemId === i.itemId)));
      })) throw new PlanningBoardOutboxPreconditionError('保存中…');
      resolveAliases(data, op);
      if (op.operationType === 'test-bar/restore') {
        const deleted = data.deletedBars?.[op.payload.id];
        if (deleted) for (const target of [board, data.bases[key]]) {
          if (target && !target.testBars?.some(b => b.itemId === deleted.itemId)) target.testBars = [...target.testBars ?? [], deleted];
        }
      }
      op.expected = { ...expected, items: versions(op).items };
      op.dependencyIds = data.operations.filter(o => overlaps(o, op)).map(o => o.operationId);
      if (!data.operations.some(o => sameScope(o, op))) {
        data.bases[key] = board;
        if (completionFilter != null && dueSource != null) {
          data.baseQueries ??= {};
          data.baseQueries[key] = { view: board.view, completionFilter, dueSource };
        } else delete data.baseQueries?.[key];
      }
      data.operations.push(op);
    });
  }
  async function replay(): Promise<void> {
    await exclusive('planning-board:' + devicePartition, async () => {
      const initial = await read();
      options.changed(initial);
      for (const { operationId, state } of initial.operations) {
        if (state === 'failed' || state === 'conflict') continue;
        const data = await read();
        const op = data.operations.find(o => o.operationId === operationId);
        if (!op || op.schemaVersion !== 1 || op.devicePartition !== devicePartition ||
            (op.state !== 'pending' && op.state !== 'sending') || (op.retryAt ?? 0) > Date.now() ||
            data.operations.some(o => o.sequence < op.sequence && (op.dependencyIds.includes(o.operationId) || overlaps(o, op)))) continue;
        const key = scopeKey(op);
        if (op.firstSentAt && Date.now() - op.firstSentAt >= PLANNING_BOARD_OPERATION_LEDGER_RETENTION_MS) {
          await commit(d => Object.assign(d.operations.find(o => o.operationId === operationId)!, {
            state: 'failed', error: '再送期限超過', updatedAt: Date.now()
          }));
          continue;
        }
        if (!data.bases[key] || !await options.canSend(op)) continue;
        if (!options.current(op)) return;
        await commit(d => {
          const current = d.operations.find(o => o.operationId === operationId)!;
          current.state = 'sending';
          current.firstSentAt ??= Date.now();
          current.updatedAt = Date.now();
          current.attempts++;
        });
        if (!options.current(op)) return;
        let result: Result;
        try {
          result = await options.send(op, data.bases[key]);
          if (typeof result?.sourceRevision !== 'string' || !Array.isArray(result.items)) throw new PlanningBoardOutboxInvalidResponseError('未確認の応答');
        } catch (error) {
          const response = (error as { response?: { status: number; data?: {
            errorCode?: string; details?: { conflict?: PlanningBoardConflictDetails }
          } } })?.response;
          await commit(d => {
            const current = d.operations.find(o => o.operationId === operationId)!;
            current.updatedAt = Date.now();
            if (error instanceof PlanningBoardOutboxInvalidResponseError) {
              current.error = error.message;
              current.state = 'failed';
              return;
            }
            current.error = response?.data?.errorCode ?? String(response?.status ?? 'network');
            if (response && response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status)) {
              if (response.data?.errorCode === 'SAME_MODEL_MINUTES_CONFLICT') {
                const details = sameModelDetails.safeParse(response.data.details);
                if (details.success) current.sameModelConflict = details.data;
              }
              current.conflict = response.data?.details?.conflict ?? { kind: classifyPlanningBoardConflict(response.data?.errorCode), origin: 'unknown' };
              current.state = response.status === 409 && current.conflict.kind === 'version_conflict' ? 'conflict' : 'failed';
            } else {
              current.retryAt = Date.now() + Math.min(300_000, 1000 * 2 ** (current.attempts - 1));
            }
          });
          if (!(error instanceof PlanningBoardOutboxInvalidResponseError) && (!response || response.status >= 500)) return;
          continue;
        }
        await commit(d => {
          const base = d.bases[key];
          if (op.operationType === 'resource-minutes/value') {
            const stale = (d.staleBoardParts ??= {})[op.siteKey] ??= {};
            stale[op.payload.fhincd.trim()] = ++d.sequence;
          }
          acceptSettings(d, op, result);
          acceptAdvanced(d, op, result, base);
          const rows = new Map(result.items.map(item => [item.itemId, item]));
          const provedItems = new Map(op.expected.items.map(item => [item.itemId, item]));
          const updateBoard = (target: Board, full: boolean): Board => {
            target = acceptPiece(target, op, result);
            if (op.operationType === 'due-scope') target = projectAdvanced(target, op);
            const allowedResources = target.resources
              ? new Set([...target.resources, ...(target.testBars ?? []).map(b => b.resourceCd)]) : undefined;
            const checkedLanes = Boolean(result.previousLaneRevisions);
            const nextLanes = target.laneRevisions && result.laneRevisions
              ? Object.fromEntries(Object.entries(target.laneRevisions).map(([lane, rev]) => [
                lane, (full && !checkedLanes) || rev === op.expected.laneRevisions?.[lane] || rev === result.previousLaneRevisions?.[lane]
                  ? (result.laneRevisions![lane] ?? rev) : rev
              ]))
              : target.laneRevisions;
            return {
              ...target,
              ...(full && result.seibanOrder ? { registeredFseibans: result.seibanOrder, seibanOrder: result.seibanOrder } : {}),
              ...(full && result.uncheckedFseibans ? { uncheckedFseibans: result.uncheckedFseibans } : {}),
              ...(full && result.alternatePartKeys ? { alternatePartKeys: result.alternatePartKeys } : {}),
              nextTestBarSequence: full ? result.nextTestBarSequence ?? target.nextTestBarSequence : target.nextTestBarSequence,
              sourceRevision: full && (result.testBar || (result.seibanOrder && result.uncheckedFseibans)) ? result.sourceRevision : target.sourceRevision,
              items: target.items.map(i => {
                const updated = rows.get(i.itemId);
                if (!updated || result.pieceResult) return i;
                if (op.operationType === 'arrival' && (i.manualArrivalDate ?? null) === op.expected.expectedManualArrivalDate) {
                  return { ...i, manualArrivalDate: updated.manualArrivalDate, arrived: Boolean(updated.manualArrivalDate || i.arrivedWithoutManual) };
                }
                if (op.operationType === 'first-process-arrival' && (i.firstProcessState ?? null) === op.expected.expectedFirstProcessState) {
                  return { ...i, firstProcessState: updated.firstProcessState, arrived: updated.arrived };
                }
                if (op.operationType === 'arrival' || op.operationType === 'first-process-arrival') return i;
                if (op.operationType === 'due-scope') return { ...i, itemRevision: updated.itemRevision, version: updated.version,
                  effectiveDueDate: updated.effectiveDueDate, alternateRank: updated.alternateRank };
                if (full) return updated;
                const proved = provedItems.get(i.itemId);
                return proved && proved.itemRevision === i.itemRevision && proved.overrideVersion === i.version ? updated : i;
              }),
              laneRevisions: full && !checkedLanes ? { ...target.laneRevisions, ...result.laneRevisions } : nextLanes,
              testBars: full && result.testBar?.deletedAt
                ? [...(result.testBars ?? target.testBars ?? []).filter(b => b.itemId !== result.testBar!.itemId &&
                  (!allowedResources || allowedResources.has(b.resourceCd))), result.testBar]
                : full
                ? (result.testBars && allowedResources
                  ? result.testBars.filter(b => allowedResources.has(b.resourceCd)) : result.testBars ?? target.testBars)
                : target.testBars
            };
          };
          for (const [otherKey, otherBoard] of Object.entries(d.bases)) {
            if (otherKey === key) d.bases[otherKey] = updateBoard(otherBoard, true);
            else if (otherBoard.siteKey === op.siteKey) d.bases[otherKey] = updateBoard(otherBoard, false);
          }
          d.operations = d.operations.filter(o => o.operationId !== operationId);
          const timing = op.operationType === 'mount-timing' && result.countingStartedAt
            ? { from: op.payload.countingStartedAt, to: result.countingStartedAt } : undefined;
          for (const next of d.operations) if (next.sequence > op.sequence) advance(next, op, result, base, timing);
        });
      }
    });
  }
  const savePairs = (site: string, pairs: PlanningPairRecord[]) => commit(d => {
    if (!d.operations.some(op => op.siteKey === site && op.operationType.startsWith('pair/'))) (d.pairs ??= {})[site] = pairs;
  });
  const partsKey = (site: string, plant: string) => 'pair-parts:' + JSON.stringify([devicePartition, site, plant]);
  async function savePairParts(site: string, plant: string, parts: PairParts) {
    await (await db).put('devices', parts, partsKey(site, plant));
  }
  async function readPairParts(site: string, plant: string) {
    const parts = await (await db).get('devices', partsKey(site, plant));
    return Array.isArray(parts) ? parts : [];
  }
  const saveMinutes = (value: NonNullable<PieceData['resourceMinutes']>[string]) => commit(d => {
    if (value.siteKey && !d.operations.some(op => op.siteKey === value.siteKey && (op.operationType.startsWith('resource-minutes/') ||
      op.operationType === 'same-model-resource-groups' || op.operationType === 'piece/ops-configure')) &&
      (value.settingsVersion ?? 0) >= (d.resourceMinutes?.[value.siteKey]?.settingsVersion ?? 0)) (d.resourceMinutes ??= {})[value.siteKey] = value;
  });
  const saveCapacity = (site: string, value: Capacity) => commit(d => {
    if (!d.operations.some(op => op.siteKey === site && op.operationType === 'resource-capacity') &&
      (value.settingsVersion ?? 0) >= (d.resourceCapacity?.[site]?.settingsVersion ?? 0)) (d.resourceCapacity ??= {})[site] = { ...value, siteKey: site };
  });
  const saveGroups = (value: Groups) => commit(d => {
    if (!d.operations.some(op => op.siteKey === value.siteKey && op.operationType === 'same-model-resource-groups') &&
      (value.settingsVersion ?? 0) >= (d.sameModelResourceGroups?.[value.siteKey]?.settingsVersion ?? 0)) (d.sameModelResourceGroups ??= {})[value.siteKey] = value;
  });
  const markBoardFresh = (scope: string, snapshotId: string, staleSeq: number) => commit(d => {
    const staleSites = d.staleBoardParts;
    if (!staleSites || !Object.values(staleSites).some(parts => Object.keys(parts).length > 0)) return;
    const scopeSnapshots = (d.freshBoardSnapshots ??= {})[scope] ??= {};
    if ((scopeSnapshots[snapshotId] ?? 0) >= staleSeq) return;
    scopeSnapshots[snapshotId] = staleSeq;
    const keys = Object.keys(scopeSnapshots);
    if (keys.length > 16) {
      for (const old of keys.slice(0, keys.length - 16)) delete scopeSnapshots[old];
    }
  });
  return { saveCapacity, saveGroups, saveMinutes, markBoardFresh, enqueue, read, replay, savePairs, savePairParts, readPairParts, close: async () => (await db).close() };
}
