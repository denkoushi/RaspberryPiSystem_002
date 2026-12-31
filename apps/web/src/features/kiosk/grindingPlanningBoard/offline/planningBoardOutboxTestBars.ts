import { grindingPlanningBoardLaneKey, PLANNING_BOARD_OPERATION_LEDGER_RETENTION_MS, planningBoardRankBand, planningBoardTestBarBand } from '@raspi-system/shared-types';

import { editRows, planningBoardSeibanGroups } from '../planningBoardSeibanGroups';
import { resolveGrindingPlanningBoardResource, sortMixedPlanningBoardLane } from '../sortGrindingPlanningBoardItems';

import type { RestoreDisplay } from '../planningBoardPageModel';
import type { OutboxData, Result } from './planningBoardOutbox';
import type { GrindingPlanningBoardBar as BoardBar, GrindingPlanningBoardResponse as Board, GrindingPlanningBoardTestBar as Bar,
  PlanningBoardAdvancedRequest, PlanningBoardOperation as Operation, PlanningPairRecord } from '@raspi-system/shared-types';

type Mapping = { operationId: string; serverId: string; serverItemId: string; serverVersion: number; updatedAt: number };
type PairMapping = string | { serverId: string; updatedAt: number };
const pairServerId = (mapping?: PairMapping) => typeof mapping === 'string' ? mapping : mapping?.serverId;
export type AdvancedData = { testBarIds?: Record<string, Mapping>; pairIds?: Record<string, PairMapping>;
  deletedBars?: Record<string, Bar & { updatedAt: number }>; pairs?: Record<string, PlanningPairRecord[]> };

export function projectPairs(base: PlanningPairRecord[], operations: readonly Operation[]) {
  let pairs = base;
  for (const op of operations) {
    if (op.operationType === 'pair/create') {
      const { firstPartCode, firstPartName, secondPartCode, secondPartName, id } = op.payload;
      pairs = [...pairs.filter(p => p.id !== id), { firstPartCode, firstPartName, secondPartCode, secondPartName, id }];
    } else if (op.operationType === 'pair/delete') pairs = pairs.filter(p => p.id !== op.payload.id);
  }
  return pairs;
}

type DuePayload = Extract<PlanningBoardAdvancedRequest, { operationType: 'due-scope' }>['payload'];
export function projectedDate(p: DuePayload, original?: string | null) {
  return p.dueDate || (p.scope.kind === 'processing' ? p.inheritedDueDate : null) || original || null;
}

export function protectedProcessingTypes(snapshot: import('@raspi-system/shared-types').GrindingPlanningBoardDueScopeSnapshot) {
  return new Set(snapshot.protectedProcessingTypes ?? snapshot.alternate.processingTypeDueDates?.filter(d => d.dueDate).map(d => d.processingType));
}

export function projectDueDetail(snapshot: import('@raspi-system/shared-types').GrindingPlanningBoardDueScopeSnapshot, operations: readonly Operation[]) {
  let { alternate } = snapshot;
  const { original, cleared = original } = snapshot;
  let protectedTypes = protectedProcessingTypes(snapshot);
  for (const op of operations) {
    if (op.operationType !== 'due-scope' || op.payload.fseiban !== alternate.fseiban) continue;
    const p = { ...op.payload, inheritedDueDate: alternate.dueDate };
    const { scope } = p;
    const clearAll = scope.kind === 'seiban' && !p.dueDate;
    if (clearAll) protectedTypes = new Set(original.processingTypeDueDates?.filter(d => d.dueDate).map(d => d.processingType));
    if (scope.kind === 'processing') {
      if (p.dueDate) protectedTypes.add(scope.processingType);
      else protectedTypes.delete(scope.processingType);
    }
    const dueDate = scope.kind === 'seiban' ? projectedDate(p, cleared.dueDate) : alternate.dueDate;
    const processingTypeDueDates = clearAll ? cleared.processingTypeDueDates :
      alternate.processingTypeDueDates?.map(d => (scope.kind === 'processing' ? d.processingType === scope.processingType : !protectedTypes.has(d.processingType))
        ? { ...d, dueDate: projectedDate(p) } : d);
    const ids = new Set(op.targetIds);
    const parts = alternate.parts.map((part, index) => {
      if (!part.processes.some(process => ids.has(process.rowId))) return part;
      const base = original.parts[index];
      const restored = snapshot.cleared && clearAll
        ? processingTypeDueDates?.find(d => d.processingType === part.processingType)?.dueDate ?? dueDate ?? part.plannedEndDate
        : base?.effectiveDueDate;
      const effectiveDueDate = projectedDate(p, restored);
      return { ...part, effectiveDueDate, effectiveDueDateSource: clearAll || !effectiveDueDate ? base?.effectiveDueDateSource : 'manual' as const };
    });
    alternate = { ...alternate, dueDate, processingTypeDueDates, parts };
  }
  return { ...snapshot, alternate, protectedProcessingTypes: [...protectedTypes] };
}

export function projectAdvanced(board: Board, op: PlanningBoardAdvancedRequest & { createdAt: number; targetIds: string[] }): Board {
  if (op.operationType === 'due-scope') {
    const { fseiban } = op.payload;
    const targets = new Set(op.targetIds);
    // An empty seiban has one group per row, so look at every row.
    const rows = (fseiban && planningBoardSeibanGroups(board)?.get(fseiban)) || board.items;
    const ids = new Set(rows.filter(i => i.fseiban === fseiban && targets.has(i.sourceRowId)).map(i => i.itemId));
    return { ...board, items: editRows(board.items, ids,
      i => ({ ...i, effectiveDueDate: projectedDate(op.payload, i.originalDueDate) })) };
  }
  if (op.operationType === 'pair/create' || op.operationType === 'pair/delete') return board;
  const bars = board.testBars ?? [];
  let item: Bar;
  let after: string | null | undefined;
  const creating = op.operationType === 'test-bar/create';
  if (creating) {
    const { tempId, resourceCd, minutes, partName, afterItem } = op.payload;
    const sequence = board.nextTestBarSequence ?? 1;
    after = afterItem?.itemId ?? null;
    item = { kind: 'test', itemId: 'test:' + tempId, itemRevision: 'test:' + tempId + ':1', version: 1,
      sequence, resourceCd, minutes, partName: partName ?? null, name: partName || 'テスト' + sequence,
      alternateRank: 1, isCompleted: false, completedAt: null, deletedAt: null };
  } else {
    const p = op.payload;
    const current = bars.find(b => b.itemId === 'test:' + p.id);
    if (!current) return board;
    item = { ...current };
    const now = new Date(op.createdAt).toISOString();
    if (op.operationType === 'test-bar/name') item.name = item.partName = p.partName!;
    else if (op.operationType === 'test-bar/minutes') item.minutes = p.minutes!;
    else {
      if (p.intent === 'mount') Object.assign(item, { mountedResourceCd: item.resourceCd, mountedPalletNo: p.mountedPalletNo ?? null, countingStartedAt: item.countingStartedAt ?? now });
      else Object.assign(item, { mountedResourceCd: null, mountedPalletNo: null, countingStartedAt: null });
      if (op.operationType === 'test-bar/delete') item.deletedAt = now;
      if (op.operationType === 'test-bar/restore') { item.deletedAt = null; after = p.restoreAfterItemId; }
      if (op.operationType === 'test-bar/completion') {
        item.isCompleted = p.intent === 'complete';
        item.completedAt = item.isCompleted ? now : null;
      }
    }
  }
  const others = bars.filter(b => b.itemId !== item.itemId);
  const ranks = new Map<string, number>();
  if (after !== undefined && !item.isCompleted) {
    const lane = sortMixedPlanningBoardLane([...others.filter(b => b.resourceCd === item.resourceCd && !b.deletedAt && !b.isCompleted),
      ...board.items.filter(i => !i.isCompleted && !i.standardHoursMissing && resolveGrindingPlanningBoardResource(i, 'alternate') === item.resourceCd)]);
    const { enteredFirst, testBand } = planningBoardTestBarBand(lane);
    const band = lane.filter(i => planningBoardRankBand(i, enteredFirst) === testBand);
    const index = band.findIndex(i => i.itemId === after);
    band.splice(after && index < 0 && enteredFirst ? band.length : index + 1, 0, item);
    band.forEach((b, i) => ranks.set(b.itemId, i + 1));
  }
  const rank = <T extends { itemId: string }>(b: T) => ranks.has(b.itemId) ? { ...b, alternateRank: ranks.get(b.itemId)! } : b;
  return { ...board, nextTestBarSequence: creating ? item.sequence + 1 : board.nextTestBarSequence,
    items: board.items.map(rank), testBars: [...others, item].map(rank) };
}

// Rewrite identifiers only. Names and other user-entered strings can equal an ID.
export function resolveAliases(data: AdvancedData, op: Operation & RestoreDisplay) {
  if (op.state !== 'pending' || op.firstSentAt != null) return;
  const p = op.payload;
  if ('expectedMemberships' in p) {
    p.id = pairServerId(data.pairIds?.[p.id]) ?? p.id;
    for (const e of p.expectedMemberships) if (e.pairId) e.pairId = pairServerId(data.pairIds?.[e.pairId]) ?? e.pairId;
    return;
  }
  if ('fhincd' in p) return;
  const lookup = (id: string) => id.startsWith('test:') ? data.testBarIds?.[id.slice(5)] : undefined;
  const resolve = (id: string) => lookup(id)?.serverItemId ?? id;
  op.targetIds = op.targetIds.map(resolve);
  if ('placements' in p) for (const group of [...p.placements, ...op.restoreRuns ?? []]) {
    if (group.after) group.after = resolve(group.after);
    if (group.before) group.before = resolve(group.before);
  }
  if ('movedIds' in p && p.movedIds) p.movedIds = p.movedIds.map(resolve);
  if ('expectedVersion' in p) {
    const mapped = data.testBarIds?.[p.id];
    if (mapped) { p.id = mapped.serverId; p.expectedVersion = mapped.serverVersion; }
    if (p.restoreAfterItemId) p.restoreAfterItemId = resolve(p.restoreAfterItemId);
    if (op.operationType === 'test-bar/restore') p.expectedVersion = data.deletedBars?.[p.id]?.version ?? p.expectedVersion;
  }
  const refs = 'items' in p ? p.items : 'afterItem' in p && p.afterItem ? [p.afterItem] : 'itemId' in p ? [p] : [];
  for (const ref of [...refs, ...op.expected.items]) {
    const m = lookup(ref.itemId);
    if (!m) continue;
    ref.itemId = m.serverItemId;
    if ('itemRevision' in ref) { ref.itemRevision = m.serverItemId + ':' + m.serverVersion; ref.overrideVersion = m.serverVersion; }
  }
  if ('targetItemId' in p) {
    const m = lookup(p.targetItemId);
    if (m) { p.targetItemId = m.serverItemId; p.targetItemRevision = m.serverItemId + ':' + m.serverVersion; p.targetOverrideVersion = m.serverVersion; }
  }
}


export function sameItemExceptRank(before: BoardBar, after: BoardBar) {
  if (before.kind !== after.kind || before.alternateRank === after.alternateRank || after.version !== (before.version ?? 0) + 1) return false;
  const ignored = new Set(['alternateRank', 'itemRevision', 'version']);
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const lhs = before as unknown as Record<string, unknown>;
  const rhs = after as unknown as Record<string, unknown>;
  for (const key of keys) {
    if (ignored.has(key)) continue;
    if (JSON.stringify(lhs[key]) !== JSON.stringify(rhs[key])) return false;
  }
  return true;
}

export function placedTestBar(before: Bar, result: Partial<Result>, groups: readonly { resourceCd: string }[]) {
  if (result.previousItemRevisions?.[before.itemId] !== before.itemRevision || !groups.some(g => g.resourceCd === before.resourceCd)) return;
  return result.testBars?.find(t => t.itemId === before.itemId);
}

export function acceptAdvanced(data: OutboxData, op: Operation, result: Result, base: Board) {
  const bar = result.testBar;
  if (bar) {
    const serverId = bar.itemId.slice(5);
    if (op.operationType === 'test-bar/create') {
      (data.testBarIds ??= {})[op.payload.tempId] = { operationId: op.operationId, serverId, serverItemId: bar.itemId, serverVersion: bar.version, updatedAt: Date.now() };
    }
    if (bar.deletedAt) (data.deletedBars ??= {})[serverId] = { ...bar, updatedAt: Date.now() };
    else if (data.deletedBars) delete data.deletedBars[serverId];
  }
  for (const mapping of Object.values(data.testBarIds ?? {})) {
    const ref = op.expected.items.find(i => i.itemId === mapping.serverItemId);
    const saved = bar?.itemId === mapping.serverItemId ? bar : result.testBars?.find(b => b.itemId === mapping.serverItemId);
    if (!saved || saved.version !== mapping.serverVersion + 1) continue;
    const before = !ref && base.testBars?.find(b => b.itemId === mapping.serverItemId);
    const rankShift = before && before.version === mapping.serverVersion &&
      (op.operationType === 'placements' ? placedTestBar(before, result, op.payload.placements) :
        op.expected.laneRevisions?.[grindingPlanningBoardLaneKey(before.resourceCd)] &&
        (op.operationType !== 'test-bar/create' || op.payload.resourceCd === before.resourceCd) && sameItemExceptRank(before, saved));
    if (ref?.overrideVersion === mapping.serverVersion || rankShift) {
      mapping.serverVersion = saved.version;
      mapping.updatedAt = Date.now();
    }
  }
  if (op.operationType === 'pair/create' && result.pair) (data.pairIds ??= {})[op.payload.id] = { serverId: result.pair.id, updatedAt: Date.now() };
  if (op.operationType === 'pair/delete' && data.pairIds) {
    for (const [id, mapping] of Object.entries(data.pairIds)) {
      if (pairServerId(mapping) === op.payload.id) delete data.pairIds[id];
    }
  }
  if (op.operationType === 'pair/create' || op.operationType === 'pair/delete') {
    const pairs = (data.pairs ??= {});
    pairs[op.siteKey] = result.pair ? [...(pairs[op.siteKey] ?? []).filter(p => p.id !== result.pair!.id), result.pair]
      : (pairs[op.siteKey] ?? []).filter(p => p.id !== op.payload.id);
  }
  for (const next of data.operations) if (next.siteKey === op.siteKey && next.sequence > op.sequence) resolveAliases(data, next);
  // Placements check items, never the old lane hashes.
  if (op.operationType !== 'placements') return result;
  return { ...result, laneRevisions: undefined,
    testBars: result.testBars && base.testBars?.map(item => placedTestBar(item, result, op.payload.placements) ?? item) };
}

export function pruneTestBars(data: OutboxData) {
  const now = Date.now();
  const cutoff = now - PLANNING_BOARD_OPERATION_LEDGER_RETENTION_MS;
  const pairRefs = new Set(data.operations.flatMap(({ payload }) => 'expectedMemberships' in payload
    ? [payload.id, ...payload.expectedMemberships.map(e => e.pairId)] : []));
  for (const [id, mapping] of Object.entries(data.pairIds ?? {})) {
    if (typeof mapping === 'string') data.pairIds![id] = { serverId: mapping, updatedAt: now };
    else if (mapping.updatedAt < cutoff && !pairRefs.has(id) && !pairRefs.has(mapping.serverId)) delete data.pairIds![id];
  }
  const ids = new Set(data.operations.flatMap(op => [...op.targetIds, ...op.expected.items.map(i => i.itemId),
    ...('restoreAfterItemId' in op.payload && op.payload.restoreAfterItemId ? [op.payload.restoreAfterItemId] : [])]));
  for (const [id, m] of Object.entries(data.testBarIds ?? {})) {
    m.updatedAt ??= now;
    if (ids.has('test:' + id)) ids.add(m.serverItemId);
    if (m.updatedAt < cutoff && !ids.has(m.serverItemId) && (data.deletedBars?.[m.serverId]?.updatedAt ?? 0) < cutoff) delete data.testBarIds![id];
  }
  for (const [id, bar] of Object.entries(data.deletedBars ?? {})) {
    bar.updatedAt ??= now;
    if (bar.updatedAt < cutoff && !ids.has(bar.itemId)) delete data.deletedBars![id];
  }
}
