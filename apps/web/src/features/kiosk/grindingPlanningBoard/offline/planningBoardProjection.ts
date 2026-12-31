import { pruneAlternateRows } from '@raspi-system/shared-types';
import { replaceEqualDeep } from '@tanstack/react-query';

import { applyOptimisticOverride, restoreDisplayRanks, type RestoreDisplay } from '../planningBoardPageModel';
import { projectPlacements } from '../planningBoardPlacements';
import { samePlanningBoardReorderBand } from '../planningBoardReorderBand';
import { editRows } from '../planningBoardSeibanGroups';
import { planningBoardLaneBars, resolveGrindingPlanningBoardResource } from '../sortGrindingPlanningBoardItems';
import { sharePlanningBoardItems } from '../usePlanningBoardQueryData';

import { projectPiece } from './planningBoardOutboxPieces';
import { projectAdvanced } from './planningBoardOutboxTestBars';
import { refreshPairWaiting, refreshPairWaitingAfter } from './planningBoardPairArrival';
import { applyAlternateEdit, applyChecks, applySeibanOrder, checkChanges } from './planningBoardSeibanEdits';

import type {
  GrindingPlanningBoardBar as BoardBar, GrindingPlanningBoardResponse as Board, PlanningBoardAdvancedRequest,
  PlanningBoardOperation as Operation, PlanningBoardOperationScope as Scope
} from '@raspi-system/shared-types';

export { refreshPairWaitingAfter };
export type BaseQuery = { view: string; completionFilter: string; dueSource: string };
export type Confirmed = Scope & { board: Board } & Partial<Pick<BaseQuery, 'completionFilter' | 'dueSource'>>;
export const scopeKey = (s: Scope) => JSON.stringify([s.devicePartition, s.siteKey, s.plant, s.scheduleSource, s.category]);
export const sameScope = (a: Scope, b: Scope) => scopeKey(a) === scopeKey(b);
export const jstArrivalDate = (createdAt: number) => new Date(createdAt + 9 * 3600000).toISOString().slice(0, 10);

function patchItem<T extends BoardBar>(item: T, changes: Partial<T>): T {
  for (const key in changes) {
    if (!Object.hasOwn(item, key) || item[key] !== changes[key]) return { ...item, ...changes };
  }
  return item;
}

type Edit = Operation & RestoreDisplay;

function applicable(confirmed: Confirmed, operations: readonly Edit[]) {
  const seen = new Set<string>();
  return operations.filter(o => o.operationType === 'resource-minutes/source'
    ? o.siteKey === confirmed.siteKey && o.devicePartition === confirmed.devicePartition : sameScope(o, confirmed))
    .sort((a, b) => a.sequence - b.sequence).filter(op => {
      if (seen.has(op.operationId)) return false;
      seen.add(op.operationId);
      return true;
    });
}

type Projection = { base: Board; edits: Edit[]; board: Board };

export function projectDisplay(confirmed: Confirmed, operations: readonly Edit[], previous?: Projection): Projection {
  const edits = applicable(confirmed, operations);
  let base = confirmed.board;
  if (previous && edits.length && edits.length === previous.edits.length && edits.every((op, i) => {
    const old = previous.edits[i]!;
    return op.operationType === 'placements' && old.operationType === 'placements' &&
      replaceEqualDeep(old.payload.placements, op.payload.placements) === old.payload.placements &&
      old.payload.restore === op.payload.restore && replaceEqualDeep(old.restoreRuns, op.restoreRuns) === old.restoreRuns;
  })) {
    if (base !== previous.base) {
      const items = sharePlanningBoardItems(previous.base.items, base.items);
      if (items === previous.base.items) base = replaceEqualDeep(previous.base, { ...base, items });
    }
    if (base === previous.base) return previous;
  }
  return { base, edits, board: applyEdits(base, edits) };
}

export function project(confirmed: Confirmed, operations: readonly Edit[]): Board {
  return applyEdits(confirmed.board, applicable(confirmed, operations));
}

function applyEdits(base: Board, edits: Edit[]): Board {
  let board = base;
  for (const op of edits) {
    if ('fhincd' in op.payload || op.operationType === 'resource-minutes/source') board = projectPiece(board, op);
    else if ('expectedSettingsVersion' in op.payload) continue;
    else if (op.operationType === 'seiban-order') {
      const order = applySeibanOrder(board.registeredFseibans, op.payload), ordered = new Set(order);
      board = { ...board, registeredFseibans: order, seibanOrder: order,
        uncheckedFseibans: (board.uncheckedFseibans ?? op.payload.expectedUncheckedFseibans ?? []).filter(id => ordered.has(id)),
        ...(board.alternateRows ? { alternateRows: pruneAlternateRows(board.alternateRows, ordered) } : {}) };
    } else if (op.operationType === 'seiban-checks') {
      const { alternateChange, alternateOrder, alternateMove } = op.payload;
      if (alternateChange || alternateOrder || alternateMove) {
        board = { ...board, ...applyAlternateEdit(board, op.payload, board.registeredFseibans) };
      } else {
        const current = board.uncheckedFseibans ?? op.payload.expectedUncheckedFseibans ?? [];
        board = { ...board, uncheckedFseibans: applyChecks(current, checkChanges(op, current)) };
      }
    } else if (op.operationType === 'mount-timing') {
      const { itemId, countingStartedAt } = op.payload;
      const shift = <T extends BoardBar>(i: T) => i.itemId === itemId && i.countingStartedAt !== countingStartedAt ? { ...i, countingStartedAt } : i;
      board = { ...board, items: editRows(board.items, new Set([itemId]), shift), testBars: board.testBars?.map(shift) };
    } else if (op.operationType === 'arrival') {
      const { itemId, recorded } = op.payload;
      const date = jstArrivalDate(op.createdAt);
      board = { ...board, items: refreshPairWaiting(editRows(board.items, new Set([itemId]), i => patchItem(i, {
        manualArrivalDate: recorded ? i.manualArrivalDate ?? date : null, arrived: recorded || Boolean(i.arrivedWithoutManual) })), itemId, board.resourceCategories) };
    } else if (op.operationType === 'first-process-arrival') {
      const { itemId, state } = op.payload;
      board = { ...board, items: refreshPairWaiting(editRows(board.items, new Set([itemId]), i => {
        // The unmarked value is only sent while a manual record exists, so keep it for later cancels. Older snapshots only know the placement.
        const unmarked = i.arrivedWithoutManual ?? (i.firstProcessState ? Boolean(i.placement) : i.arrived !== false);
        return patchItem(i, { firstProcessState: state, arrived: state ? state === 'arrived' : unmarked,
          ...(state ? { arrivedWithoutManual: unmarked } : {}) });
      }), itemId, board.resourceCategories) };
    } else if (op.operationType === 'completion') {
      const { itemId, intent } = op.payload;
      const isCompleted = intent === 'complete';
      board = { ...board, items: refreshPairWaiting(editRows(board.items, new Set([itemId]), i => patchItem(i, {
        isCompleted, completionSource: isCompleted ? 'manual' : null, mountedResourceCd: null, mountedPalletNo: null, countingStartedAt: null })), itemId, board.resourceCategories) };
    } else if (op.operationType === 'placements') {
      board = { ...board, ...projectPlacements(board.items, board.registeredFseibans, op.payload, op.restoreRuns, board, board.testBars) };
    } else if (op.operationType === 'overrides') {
      const patches = new Map(op.payload.items.map(i => [i.itemId, i]));
      const ranks = restoreDisplayRanks(board.items, op.restoreRuns);
      board = { ...board, items: board.items.map(i => {
        const patch = patches.get(i.itemId);
        if (!patch) return i;
        const updated = applyOptimisticOverride(i, patch, ranks.get(i.itemId));
        return patch.mountedResourceCd === undefined ? updated : { ...updated, mountedResourceCd: patch.mountedResourceCd,
          mountedPalletNo: patch.mountedPalletNo ?? null, countingStartedAt: patch.mountedResourceCd ? i.countingStartedAt : null };
      }), testBars: board.testBars?.map(i => {
        const patch = patches.get(i.itemId);
        return !patch ? i : patchItem(i, { alternateRank: patch.alternateRank ?? i.alternateRank, resourceCd: patch.resourceCd ?? i.resourceCd });
      }) };
    } else if (op.operationType === 'pins') {
      const { pinned } = op.payload;
      const ids = new Set(op.payload.items.map(i => i.itemId));
      board = { ...board, items: editRows(board.items, ids, i => i.orderPinned !== pinned ? { ...i, orderPinned: pinned } : i) };
    } else if (op.operationType === 'rank') {
      const { itemId, alternateRank } = op.payload;
      board = { ...board, items: board.items.map(i => i.itemId === itemId && i.alternateRank !== alternateRank ? { ...i, alternateRank } : i),
        testBars: board.testBars?.map(i => i.itemId === itemId && alternateRank != null && i.alternateRank !== alternateRank ? { ...i, alternateRank } : i) };
    } else if (op.operationType === 'resource-order' || op.operationType === 'resource-order/bulk' || op.operationType === 'resource-move') {
      let ids: string[];
      if (op.operationType !== 'resource-order') {
        if (op.operationType === 'resource-move') {
          const { move } = op.payload;
          board = { ...board, items: board.items.map(i => i.itemId === move.itemId ? applyOptimisticOverride(i, move) : i) };
        }
        ids = op.payload.items.map(i => i.itemId);
        const pins = new Map(op.payload.items.map(({ itemId, orderPinned }: { itemId: string; orderPinned?: boolean }) => [itemId, orderPinned]));
        board = { ...board, items: board.items.map(item => {
          const orderPinned = pins.get(item.itemId);
          return orderPinned === undefined || item.orderPinned === orderPinned ? item : { ...item, orderPinned };
        }) };
      } else {
        const { itemId, targetItemId, placement } = op.payload;
        const source = board.items.find(i => i.itemId === itemId) ?? board.testBars?.find(i => i.itemId === itemId);
        if (!source || source.isCompleted || (source.kind !== 'test' && source.standardHoursMissing)) continue;
        const band = board.items.filter(i => source.kind === 'test' ? !i.specialDue : samePlanningBoardReorderBand(i, source));
        ids = planningBoardLaneBars(resolveGrindingPlanningBoardResource(source, 'alternate') ?? '未設定', band,
          source.kind === 'test' || !source.specialDue ? board.testBars : undefined, board.registeredFseibans, board).map(i => i.itemId).filter(id => id !== itemId);
        if (!ids.includes(targetItemId)) continue;
        ids.splice(ids.indexOf(targetItemId) + Number(placement === 'after'), 0, itemId);
      }
      const ranks = new Map(ids.map((id, i) => [id, i + 1]));
      const rank = <T extends BoardBar>(i: T) => {
        const alternateRank = ranks.get(i.itemId);
        return alternateRank === undefined || i.alternateRank === alternateRank ? i : { ...i, alternateRank };
      };
      board = { ...board, items: board.items.map(rank), testBars: board.testBars?.map(rank) };
    } else board = projectAdvanced(board, op as Operation & PlanningBoardAdvancedRequest);
  }
  return board;
}
