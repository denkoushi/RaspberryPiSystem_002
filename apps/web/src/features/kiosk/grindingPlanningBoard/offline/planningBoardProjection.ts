import { reorderAlternatePartKeys } from '@raspi-system/shared-types';

import { applyOptimisticOverride } from '../planningBoardPageModel';
import { samePlanningBoardReorderBand } from '../planningBoardReorderBand';
import { resolveGrindingPlanningBoardResource, sortGrindingPlanningBoardItems, sortMixedPlanningBoardLane } from '../sortGrindingPlanningBoardItems';

import { projectPiece } from './planningBoardOutboxPieces';
import { projectAdvanced } from './planningBoardOutboxTestBars';

import type {
  GrindingPlanningBoardBar as BoardBar, GrindingPlanningBoardResponse as Board, PlanningBoardAdvancedRequest,
  PlanningBoardOperation as Operation, PlanningBoardOperationScope as Scope
} from '@raspi-system/shared-types';

export type BaseQuery = { view: string; completionFilter: string; dueSource: string };
export type Confirmed = Scope & { board: Board } & Partial<Pick<BaseQuery, 'completionFilter' | 'dueSource'>>;
export const scopeKey = (s: Scope) => JSON.stringify([s.devicePartition, s.siteKey, s.plant, s.scheduleSource, s.category]);
export const sameScope = (a: Scope, b: Scope) => scopeKey(a) === scopeKey(b);
export const jstArrivalDate = (createdAt: number) => new Date(createdAt + 9 * 3600000).toISOString().slice(0, 10);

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
    } else board = projectAdvanced(board, op as Operation & PlanningBoardAdvancedRequest);
  }
  return board;
}
