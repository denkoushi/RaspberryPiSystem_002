import { grindingPlanningBoardLaneKey, classifyPlanningBoardConflict, PLANNING_BOARD_OPERATION_LEDGER_RETENTION_MS } from '@raspi-system/shared-types';

import { planningBoardItemResource } from '../planningBoardItemResource';
import { keepReadFields } from '../planningBoardPieceOps';
import { editRows } from '../planningBoardSeibanGroups';
import { sharePlanningBoardItem, sharePlanningBoardItems } from '../usePlanningBoardQueryData';

import { acceptPiece, advancePiece, minutesResources, pieceVersions, structural, type PieceData, type PieceResult } from './planningBoardOutboxPieces';
import { openOutbox } from './planningBoardOutboxRecord';
import { acceptSettings, isMinutesWrite, isSettings, overlaps, projectGroups, sameModelDetails, settingsVersions } from './planningBoardOutboxSettings';
import { acceptAdvanced, projectAdvanced, resolveAliases, sameItemExceptRank, type AdvancedData } from './planningBoardOutboxTestBars';
import { checkPlacedLanes, markOmittedLanes, markPlacedLane, placedGuards, waitsForDeparture } from './planningBoardPlacementLanes';
import { jstArrivalDate, project, refreshPairWaitingAfter, sameScope, scopeKey, type BaseQuery, type Confirmed } from './planningBoardProjection';
import { anchorConflict, MAX_REBUILDS, removeTestAnchors, stamp, editTime, operationTime, readTimes, reportDecision, type Decision, type Refusal, refusedByServer, resolveBoardOperation } from './planningBoardResolution';
import { rewriteRestorePositions, type MovedPositions } from './planningBoardRestoreRanks';
import { applyAlternateOrder, applyChecks, applySeibanOrder, checkChanges } from './planningBoardSeibanEdits';

import type { RestoreDisplay } from '../planningBoardPageModel';
import type { AlternateRows,
  PlanningPairRecord, GrindingPlanningBoardTestBar, GrindingPlanningBoardBar as BoardBar, GrindingPlanningBoardResponse as Board, GrindingPlanningBoardOverridesResponse, PlanningBoardExpectedVersions,
  PlanningBoardOperation as Operation, PlanningBoardOperationScope as Scope, PlanningBoardOperationRequest as Request,
  GrindingPlanningBoardResourceCapacityResponse as Capacity, ProductionScheduleSameModelResourceGroupsResponse as Groups, PlanningBoardConflictDetails
} from '@raspi-system/shared-types';

export { projectCapacity, projectGroups } from './planningBoardOutboxSettings';
export { project, scopeKey };
export type { Confirmed };

export type Result = GrindingPlanningBoardOverridesResponse & PieceResult & {
  capacityResult?: Capacity; groupsResult?: Groups;
  scopeRevision?: string; sourceGenerationToken?: string; pair?: PlanningPairRecord;
  testBar?: GrindingPlanningBoardTestBar; nextTestBarSequence?: number;
  seibanOrder?: string[]; uncheckedFseibans?: string[]; alternatePartKeys?: string[]; alternateRows?: AlternateRows; countingStartedAt?: string;
};
export class PlanningBoardOutboxPreconditionError extends Error {}
export class PlanningBoardOutboxInvalidResponseError extends Error {}

function versions({ payload: p }: Request): PlanningBoardExpectedVersions {
  if ('placements' in p) return { items: p.placements.flatMap(group => group.items) };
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
    expectedAlternatePartKeys: 'alternateChange' in p || 'alternateMove' in p ? p.expectedAlternatePartKeys : undefined };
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
  const sharedLane = sameLaneScope && (prior.operationType.startsWith('test-bar/') || prior.operationType === 'resource-order' || (prior.operationType === 'overrides' && !!prior.restoresMove) || !!result.testBar) && 'laneRevisions' in p && Boolean(p.laneRevisions) &&
    Object.entries(p.laneRevisions!).some(([key, value]) => value === prior.expected.laneRevisions?.[key]);
  if (next.operationType === 'seiban-order' || next.operationType === 'seiban-checks') {
    const payload = next.payload;
    const before = prior.expected;
    if (prior.operationType.startsWith('seiban-') && payload.sourceRevision === before.sourceRevision) {
      payload.sourceRevision = result.sourceRevision;
      if (result.seibanOrder && before.expectedSeibanOrder &&
          JSON.stringify(payload.expectedSeibanOrder) === JSON.stringify(before.expectedSeibanOrder)) {
        if ('fseibans' in payload && !payload.addByDueDate) payload.fseibans = applySeibanOrder(result.seibanOrder, payload);
        payload.expectedSeibanOrder = result.seibanOrder;
      }
      if (result.uncheckedFseibans && before.expectedUncheckedFseibans &&
          JSON.stringify(payload.expectedUncheckedFseibans) === JSON.stringify(before.expectedUncheckedFseibans)) {
        if (next.operationType === 'seiban-checks' && !next.payload.alternateChange && !next.payload.alternateOrder && !next.payload.alternateMove) {
          next.checkChanges = checkChanges(next);
          next.payload.uncheckedFseibans = applyChecks(result.uncheckedFseibans, next.checkChanges);
        }
        payload.expectedUncheckedFseibans = result.uncheckedFseibans;
      }
      if (('alternateChange' in payload || 'alternateOrder' in payload || 'alternateMove' in payload) && result.alternatePartKeys && before.expectedAlternatePartKeys &&
          JSON.stringify(payload.expectedAlternatePartKeys) === JSON.stringify(before.expectedAlternatePartKeys)) {
        payload.expectedAlternatePartKeys = result.alternatePartKeys;
        if ('alternateOrder' in payload && payload.alternateOrder?.expectedKeys) {
          const wanted = new Set(payload.alternateOrder.expectedKeys);
          payload.alternateOrder.keys = applyAlternateOrder(result.alternatePartKeys, payload.alternateOrder);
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
    const provedByRevision = ('fhincd' in prior.payload || prior.operationType === 'placements' || prior.operationType === 'overrides') && result.previousItemRevisions?.[ref.itemId] !== undefined &&
      result.previousItemRevisions[ref.itemId] === ref.itemRevision;
    const provedByExpected = provedByRevision || provedByDue || Boolean(expected && expected.itemRevision === ref.itemRevision && expected.overrideVersion === ref.overrideVersion);
    const before = !provedByExpected && sharedLane
      ? (row.kind === 'test' ? base.testBars : base.items)?.find(i => i.itemId === ref.itemId)
      : undefined;
    const provedByLaneRankStep = Boolean(before && before.itemRevision === ref.itemRevision && before.version === ref.overrideVersion &&
      // The base row keeps read-only values that the reply row does not carry.
      sameItemExceptRank(before, before.kind !== 'test' && row.kind !== 'test' ? keepReadFields(row, before) : row));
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
      const target = 'placements' in p ? p.placements.flatMap(g => g.items).find(i => i.itemId === ref.itemId) : next.operationType === 'overrides' ? next.payload.items.find(i => i.itemId === ref.itemId)
        : next.operationType === 'resource-move' && next.payload.move.itemId === ref.itemId ? next.payload.move : undefined;
      if (target && change?.mountedResourceCd !== undefined && target.expectedMountedResourceCd === change.expectedMountedResourceCd &&
          row.mountedResourceCd === change.mountedResourceCd) target.expectedMountedResourceCd = row.mountedResourceCd;
    }
    if ('targetItemId' in p && p.targetItemId === ref.itemId) {
      p.targetItemRevision = row.itemRevision;
      p.targetOverrideVersion = row.version;
    } else {
      if ('expectedVersion' in p && 'test:' + p.id === row.itemId) p.expectedVersion = row.version;
      const item = 'placements' in p ? p.placements.flatMap(g => g.items).find(i => i.itemId === ref.itemId) : 'items' in p ? p.items.find(i => i.itemId === ref.itemId) : 'tempId' in p ? p.afterItem : p;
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

export type OutboxData = PieceData & AdvancedData & { placedLanes?: Record<string, Record<string, string>>; movedPositions?: Record<string, MovedPositions>; resourceCapacity?: Record<string, Capacity & { siteKey?: string }>; sameModelResourceGroups?: Record<string, Groups>; originals?: Record<number, Board>; decisions?: Decision[]; sequence: number; operations: (Operation & RestoreDisplay)[]; bases: Record<string, Board>; baseQueries?: Record<string, BaseQuery> };
export type PairParts = Array<{ partName: string; partCode: string }>;
const MAX_RETRY_DELAY_MS = 300_000;
const MAX_UNREADABLE = 10;
const retryAt = (attempts: number) => Date.now() + Math.min(MAX_RETRY_DELAY_MS, 1000 * 2 ** (attempts - 1));
function decision({ operationId, operatedAt, createdAt, operationType, targetIds, originalOperationId = operationId, comparisons = [] }: Operation, reason: string, action: Decision['action']): Decision {
  return { operationId, operatedAt, createdAt, operationType, targetIds, originalOperationId, comparisons, reason, action };
}
function remember(data: OutboxData, log: Decision) {
  data.decisions = [...data.decisions ?? [], log].slice(-200);
}
const locks = new Map<string, Promise<void>>();
async function exclusive(name: string, run: () => Promise<void>) {
  if (globalThis.navigator?.locks) return navigator.locks.request(name, run);
  const task = (locks.get(name) ?? Promise.resolve()).catch(() => undefined).then(run);
  locks.set(name, task);
  try { await task; } finally { if (locks.get(name) === task) locks.delete(name); }
}

export function createPlanningBoardOutbox(devicePartition: string, options: {
  syncClock?: boolean; writeSplitRecord?: boolean; generation?: () => number;
  canSend(op: Operation, publish?: (apply: () => void) => void): Promise<boolean>;
  current(op: Operation): boolean;
  send(op: Operation, base: Board): Promise<Result>;
  saved?(op: Operation, result: Result): void; refused?(op: Operation, reason: Refusal): void;
  changed(data: OutboxData): void;
}) {
  type Check = { started: number; generation?: number; answer: Promise<boolean>; apply?: () => void };
  const checks = new WeakMap<OutboxData, Check>();
  const { begin, close, read, commit } = openOutbox(devicePartition, options.changed, validProcess, options.writeSplitRecord);
  async function enqueue(input: Confirmed & Request & RestoreDisplay & { targetIds: string[] }, prepare?: (op: Operation) => Promise<unknown> | undefined): Promise<void> {
    const { board: source, completionFilter, dueSource, ...fields } = input;
    const request = structuredClone(fields);
    let board: Board = { ...source };
    const key = scopeKey(request);
    const now = Date.now(), mark = stamp();
    if (request.operationType === 'seiban-order' || request.operationType === 'seiban-checks') {
      request.payload.expectedSeibanOrder ??= board.registeredFseibans?.slice();
      if (request.operationType === 'seiban-checks' && (request.payload.alternateChange || request.payload.alternateOrder || request.payload.alternateMove)) {
        request.payload.expectedAlternatePartKeys ??= board.alternatePartKeys?.slice() ?? [];
      }
    }
    if (request.operationType === 'due-scope') {
      request.payload.laneCategory = request.category;
      const rows = new Set(request.targetIds);
      request.targetIds.push(...board.items.filter(i => rows.has(i.sourceRowId)).map(i => i.itemId));
    }
    const expected = versions(request), operationId = crypto.randomUUID();
    if (!validProcess(request) || request.devicePartition !== devicePartition || board.siteKey !== request.siteKey || board.nextCursor != null ||
        (['resource-order/bulk', 'resource-order', 'rank', 'overrides', 'resource-move'].includes(request.operationType) && !Object.keys(expected.laneRevisions ?? {}).length)) throw new PlanningBoardOutboxPreconditionError('確定版を取得してください');
    const operation = (sequence: number): Operation => ({ ...request, stamp: mark, operatedAt: operationTime(mark), schemaVersion: 1,
      sequence, operationId, expected, dependencyIds: [], state: 'pending', createdAt: now, updatedAt: now, attempts: 0 });
    const earlier = prepare?.(operation(Number.MAX_SAFE_INTEGER));
    if (earlier) await earlier;
    await commit(data => {
      if (request.operationType === 'completion' || request.operationType === 'mount-timing') {
        const current = project({ ...request, board: data.bases[key] ?? board }, data.operations);
        const row = current.items.find(i => i.itemId === request.payload.itemId) ?? current.testBars?.find(i => i.itemId === request.payload.itemId);
        const lane = row && grindingPlanningBoardLaneKey(row.kind === 'test' ? row.resourceCd : row.effectiveResourceCd ?? row.originalResourceCd);
        if (lane && board.laneRevisions?.[lane]) expected.laneRevisions = { [lane]: board.laneRevisions[lane] };
      }
      const op = operation(++data.sequence);
      if (isMinutesWrite(op) && op.payload.expectedSettingsVersion !== undefined) {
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
      const groups = data.sameModelResourceGroups?.[op.siteKey];
      if (op.operationType === 'same-model-resource-groups' && groups) op.previousGroups = projectGroups(groups, data.operations).groups;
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
        if (o.operationType === 'same-model-resource-groups') return isMinutesWrite(op);
        if (structural(o)) return overlaps(o, op, false);
        if (o.operationType !== 'resource-minutes/value' || (op.operationType === 'resource-minutes/value' && !structural(op))) return false;
        const part = o.payload.fhincd.trim();
        return overlaps(o, op, false) || board.items.some(i => i.fhincd?.trim() === part &&
          (op.targetIds.includes(i.itemId) || op.expected.items.some(ref => ref.itemId === i.itemId)));
      })) throw new PlanningBoardOutboxPreconditionError('保存中…');
      resolveAliases(data, op);
      if (op.operationType === 'test-bar/restore') {
        const deleted = data.deletedBars?.[op.payload.id];
        const withDeleted = (target: Board): Board => !deleted || target.testBars?.some(b => b.itemId === deleted.itemId) ? target
          : { ...target, testBars: [...target.testBars ?? [], deleted] };
        board = withDeleted(board);
        if (data.bases[key]) data.bases[key] = withDeleted(data.bases[key]);
      }
      op.expected = { ...expected, items: versions(op).items };
      op.dependencyIds = data.operations.filter(o => overlaps(o, op)).map(o => o.operationId);
      const keepPlaced = data.placedLanes?.[key] && data.bases[key]?.snapshotId === board.snapshotId;
      if (!data.bases[key] || (!keepPlaced && !data.operations.some(o => sameScope(o, op)))) {
        delete data.placedLanes?.[key];
        data.bases[key] = { ...board, items: sharePlanningBoardItems(data.bases[key]?.items, board.items) };
        if (completionFilter != null && dueSource != null) {
          data.baseQueries ??= {};
          data.baseQueries[key] = { view: board.view, completionFilter, dueSource };
        } else delete data.baseQueries?.[key];
      }
      data.operations.push(op);
      rewriteRestorePositions(data);
      if (data.operations.length === 1 && options.current(op)) {
        const check: Check = { started: Date.now(), generation: options.generation?.(),
          answer: Promise.resolve().then(() => options.canSend(op, apply => { check.apply = apply; })) };
        void check.answer.catch(() => undefined);
        checks.set(data, check);
      }
    });
  }
  async function replay(): Promise<void> {
    await exclusive('planning-board:' + devicePartition, async () => {
      const defer = (sequence: number) => commit(d => {
        const item = d.operations.find(o => o.sequence === sequence)!;
        item.retryAt = retryAt(++item.attempts);
      });
      const initial = await read();
      options.changed(initial);
      for (let index = 0; index < initial.operations.length; index++) {
        const { sequence } = initial.operations[index];
        let data = await read(false);
        const found = data.operations.find(o => o.sequence === sequence);
        if (!found) continue;
        let op: Operation = structuredClone(found);
        if (op.schemaVersion !== 1 || op.devicePartition !== devicePartition ||
            ((op.retryAt ?? 0) > Date.now() && op.retryAt! - Date.now() <= MAX_RETRY_DELAY_MS)) continue;
        const prior = op;
        if (data.operations.some(o => o.sequence < sequence && (prior.dependencyIds.includes(o.operationId) || overlaps(o, prior) || waitsForDeparture(data, o, prior)))) continue;
        const key = scopeKey(op);
        if (!data.bases[key]) continue;
        const check = checks.get(data);
        checks.delete(data);
        if (check && check.generation === options.generation?.() && Math.abs(Date.now() - check.started) < 3000 && options.current(op)) {
          const allowed = await check.answer;
          if (!options.current(op)) return;
          if (check.generation !== options.generation?.()) {
            if (!await options.canSend(op)) continue;
          } else {
            check.apply?.();
            if (!allowed) continue;
          }
        } else if (!await options.canSend(op)) continue;
        if (!options.current(op)) return;
        if (options.syncClock && operationTime(stamp()) == null) {
          try { await readTimes(op.siteKey, []); } catch { return; }
        }
        if (!options.current(op)) return;
        op.operatedAt ??= editTime(op);
        const now = operationTime(stamp()) ?? Date.now();
        const expired = op.firstSentAt != null && now - op.firstSentAt >= PLANNING_BOARD_OPERATION_LEDGER_RETENTION_MS;
        const unreadable = op.error === '未確認の応答';
        const resend = unreadable && (op.unreadableCount ?? 1) < MAX_UNREADABLE;
        if (expired && !unreadable && op.state !== 'failed') op.error = '再送期限超過';
        if (expired || (!resend && (op.state === 'failed' || op.state === 'conflict' || (data.originals?.[sequence] && !op.unreadableCount)))) {
          let resolved;
          try {
            resolved = await resolveBoardOperation(op, data.originals?.[sequence] ?? data.bases[key], data.baseQueries?.[key], data);
          } catch {
            await defer(sequence);
            continue;
          }
          if (!options.current(op)) return;
          const { board, retry, reason, pairs, minutes, capacity, groups } = resolved;
          const log = decision(op, reason, unreadable ? 'unconfirmed' : 'cancel');
          const replacement = crypto.randomUUID();
          data = await commit(d => {
            const current = d.operations.find(o => o.sequence === sequence)!;
            let viewed = d.bases[key];
            for (const next of d.operations) {
              if (!sameScope(next, current) && !next.dependencyIds.includes(current.operationId)) continue;
              const before = viewed;
              if (sameScope(next, current)) {
                viewed = project({ ...current, board: viewed }, [next]);
              }
              if (next.sequence <= sequence) continue;
              next.dependencyIds = next.dependencyIds.flatMap(id => id !== current.operationId ? [id] : retry ? [replacement] : []);
              // Retain what the operator saw until each dependent edit has been compared.
              (d.originals ??= {})[next.sequence] ??= sameScope(next, current) ? before : d.bases[scopeKey(next)];
            }
            delete d.originals?.[sequence];
            delete d.placedLanes?.[key];
            d.bases[key] = board;
            if (pairs) (d.pairs ??= {})[current.siteKey] = pairs;
            if (minutes) (d.resourceMinutes ??= {})[current.siteKey] = minutes;
            if (capacity) (d.resourceCapacity ??= {})[current.siteKey] = { ...capacity, siteKey: current.siteKey };
            if (groups) (d.sameModelResourceGroups ??= {})[current.siteKey] = groups;
            if (retry) {
              Object.assign(current, { payload: prior.payload, expected: versions(prior), operatedAt: prior.operatedAt,
                operationId: replacement, targetIds: prior.targetIds, state: 'pending', error: undefined, conflict: undefined, sameModelConflict: undefined,
                checkChanges: undefined, originalOperationId: log.originalOperationId, comparisons: log.comparisons,
                rebuildCount: (current.rebuildCount ?? 0) + 1, unreadableCount: undefined,
                firstSentAt: undefined, retryAt: undefined, resolutionReason: reason });
            } else {
              if (current.operationType === 'test-bar/create') removeTestAnchors(d, current, 'test:' + current.payload.tempId, board);
              d.operations = d.operations.filter(o => o !== current);
              remember(d, log);
            }
            rewriteRestorePositions(d);
          });
          if (!retry) { reportDecision(log); if (resolved.conflicted) options.refused?.(op, 'conflict'); continue; }
          op = data.operations.find(o => o.sequence === sequence)!; if (resolved.partial) options.refused?.(op, 'partial');
        }
        if (!options.current(op)) return;
        if (op.operationType === 'placements' && op.payload.placements.some(g =>
          g.after?.startsWith('test:local-') || g.before?.startsWith('test:local-'))) {
          await commit(d => anchorConflict(d.operations.find(o => o.sequence === sequence)!));
          continue;
        }
        const lanes = placedGuards(data, op, key);
        if (lanes.length) {
          let apply;
          try { apply = await checkPlacedLanes(data, op, key, lanes); }
          catch {
            await defer(sequence);
            continue;
          }
          if (!options.current(op)) return;
          data = await commit(apply);
          op = structuredClone(data.operations.find(o => o.sequence === sequence)!);
          if (op.state === 'conflict' || !options.current(op)) continue;
        }
        const { operationId, operatedAt } = op;
        await commit(d => {
          const current = d.operations.find(o => o.operationId === operationId)!;
          if (resend) current.unreadableCount ??= 1;
          current.state = 'sending';
          current.firstSentAt ??= now;
          current.operatedAt = operatedAt;
          current.updatedAt = Date.now();
          current.attempts++;
        });
        if (!options.current(op)) return;
        let result: Result;
        try {
          result = await options.send(op, data.bases[key]);
          if (!result?.sourceRevision || typeof result.sourceRevision !== 'string' || !Array.isArray(result.items) ||
              result.items.some(row => !row?.itemId || !row.itemRevision)) throw new PlanningBoardOutboxInvalidResponseError('未確認の応答');
        } catch (error) {
          const response = (error as { response?: { status: number; data?: { errorCode?: string; details?: { conflict?: PlanningBoardConflictDetails } } } })?.response;
          const { operations } = await commit(d => {
            const current = d.operations.find(o => o.operationId === operationId)!;
            current.updatedAt = Date.now();
            if (error instanceof PlanningBoardOutboxInvalidResponseError || (response && response.status >= 200 && response.status < 300)) {
              current.error = '未確認の応答';
              current.unreadableCount = (current.unreadableCount ?? 0) + 1;
              current.state = 'failed';
              if (current.unreadableCount < MAX_UNREADABLE) current.retryAt = retryAt(current.unreadableCount);
              else index--;
              return;
            }
            current.error = response?.data?.errorCode ?? String(response?.status ?? 'network');
            const forbidden = response?.status === 403 && classifyPlanningBoardConflict(response.data?.errorCode) !== 'unknown';
            if (forbidden || (response && response.status >= 400 && response.status < 500 && ![401, 403, 408, 429].includes(response.status))) {
              current.unreadableCount = undefined;
              if (response?.data?.errorCode === 'SAME_MODEL_MINUTES_CONFLICT') {
                const details = sameModelDetails.safeParse(response?.data.details);
                if (details.success) current.sameModelConflict = details.data;
              }
              current.conflict = response.data?.details?.conflict ?? { kind: classifyPlanningBoardConflict(response.data?.errorCode), origin: 'unknown' };
              // A 404 without a code is a vanished row or a server being replaced. The fresh board tells which.
              const missing = current.error === '404';
              current.state = missing || (!forbidden && current.conflict.kind === 'version_conflict') ? 'conflict' : 'failed';
              if (current.state === 'conflict' && (current.rebuildCount ?? 0) >= MAX_REBUILDS) index--;
              else if (missing || (current.resolutionReason && current.state === 'conflict')) current.retryAt = retryAt(current.attempts);
            } else {
              current.retryAt = retryAt(current.attempts);
            }
          });
          if (operations.some(o => o.operationId === operationId && !isSettings(o) && refusedByServer(o))) options.refused?.(op, { error });
          if (!(error instanceof PlanningBoardOutboxInvalidResponseError) && (!response || response.status >= 500)) return;
          continue;
        }
        const log = op.resolutionReason && decision(op, op.resolutionReason, 'reapply');
        await commit(d => {
          if (log) remember(d, log);
          delete d.originals?.[sequence];
          const base = d.bases[key];
          if ('moveKey' in op && op.moveKey && result.restorePositions) (d.movedPositions ??= {})[op.moveKey] = result.restorePositions;
          if (op.operationType === 'resource-minutes/value') {
            const stale = (d.staleBoardParts ??= {})[op.siteKey] ??= {};
            stale[op.payload.fhincd.trim()] = ++d.sequence;
          }
          acceptSettings(d, op, result);
          result = acceptAdvanced(d, op, result, base);
          markOmittedLanes(d, key, op, result);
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
              ...(full && result.alternateRows ? { alternateRows: result.alternateRows } : {}),
              nextTestBarSequence: full ? result.nextTestBarSequence ?? target.nextTestBarSequence : target.nextTestBarSequence,
              sourceRevision: full && (result.testBar || (result.seibanOrder && result.uncheckedFseibans)) ? result.sourceRevision : target.sourceRevision,
              items: refreshPairWaitingAfter(op, result.pieceResult ? target.items : editRows(target.items, rows, i => {
                const updated = rows.get(i.itemId)!;
                if (op.operationType === 'arrival' && (i.manualArrivalDate ?? null) === op.expected.expectedManualArrivalDate) {
                  return { ...i, manualArrivalDate: updated.manualArrivalDate, arrived: Boolean(updated.manualArrivalDate || i.arrivedWithoutManual) };
                }
                if (op.operationType === 'first-process-arrival' && (i.firstProcessState ?? null) === op.expected.expectedFirstProcessState) {
                  return { ...i, firstProcessState: updated.firstProcessState, arrived: updated.arrived, ...(updated.arrivedWithoutManual === undefined ? {} : { arrivedWithoutManual: updated.arrivedWithoutManual }) };
                }
                if (op.operationType === 'arrival' || op.operationType === 'first-process-arrival') return i;
                if (op.operationType === 'due-scope') return { ...i, itemRevision: updated.itemRevision, version: updated.version,
                  effectiveDueDate: updated.effectiveDueDate, alternateRank: updated.alternateRank };
                if (full && op.operationType === 'placements') {
                  markPlacedLane(d, key, planningBoardItemResource(i));
                  markPlacedLane(d, key, planningBoardItemResource(updated));
                  if (!provedItems.has(i.itemId) && result.previousItemRevisions?.[i.itemId] !== i.itemRevision) return i;
                }
                if (full) return sharePlanningBoardItem(i, keepReadFields(updated, i));
                const proved = provedItems.get(i.itemId);
                return result.previousItemRevisions?.[i.itemId] === i.itemRevision ||
                  proved && proved.itemRevision === i.itemRevision && proved.overrideVersion === i.version ? keepReadFields(updated, i) : i;
              }), target.resourceCategories),
              laneRevisions: full && !checkedLanes ? { ...target.laneRevisions, ...result.laneRevisions } : nextLanes,
              testBars: full && result.testBar?.deletedAt
                ? [...(result.testBars ?? target.testBars ?? []).filter(b => b.itemId !== result.testBar!.itemId &&
                  (!allowedResources || allowedResources.has(b.resourceCd))), result.testBar]
                : full
                ? (result.testBars && allowedResources ? result.testBars.filter(b => allowedResources.has(b.resourceCd)) : result.testBars ?? target.testBars)
                : target.testBars
            };
          };
          for (const [otherKey, otherBoard] of Object.entries(d.bases)) {
            if (otherKey === key) d.bases[otherKey] = updateBoard(otherBoard, true);
            else if (otherBoard.siteKey === op.siteKey) d.bases[otherKey] = updateBoard(otherBoard, false);
          }
          if (op.operationType === 'test-bar/delete' && result.testBar?.deletedAt) removeTestAnchors(d, op, result.testBar.itemId, d.bases[key], base);
          d.operations = d.operations.filter(o => o.operationId !== operationId);
          const timing = op.operationType === 'mount-timing' && result.countingStartedAt
            ? { from: op.payload.countingStartedAt, to: result.countingStartedAt } : undefined;
          for (const next of d.operations) if (next.sequence > op.sequence) advance(next, op, result, base, timing);
          rewriteRestorePositions(d);
        });
        options.saved?.(op, result);
        if (log) reportDecision(log);
      }
    });
  }
  const savePairs = (site: string, pairs: PlanningPairRecord[]) => commit(d => {
    if (!d.operations.some(op => op.siteKey === site && op.operationType.startsWith('pair/'))) (d.pairs ??= {})[site] = pairs;
  });
  const partsKey = (site: string, plant: string) => 'pair-parts:' + JSON.stringify([devicePartition, site, plant]);
  async function savePairParts(site: string, plant: string, parts: PairParts) {
    await begin('readwrite').then(({ tx }) => Promise.all([tx.store.put(parts, partsKey(site, plant)), tx.done]));
  }
  async function readPairParts(site: string, plant: string) {
    const parts = await (await begin()).tx.store.get(partsKey(site, plant));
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
    if (keys.length > 16) for (const old of keys.slice(0, keys.length - 16)) delete scopeSnapshots[old];
  });
  const restoreBase = (key: string, board: Board) => commit(d => {
    if (!d.bases[key] && d.operations.some(op => scopeKey(op) === key)) d.bases[key] = board;
  });
  return { restoreBase, saveCapacity, saveGroups, saveMinutes, markBoardFresh, enqueue, read, replay, savePairs, savePairParts, readPairParts, close };
}
