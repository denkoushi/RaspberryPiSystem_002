import { CONTIGUOUS_RANKS, isEnteredPlanningBoardBar, laneHasEnteredPiece, planningBoardRankBand, resourceOrderRanks } from '@raspi-system/shared-types';

import { resolveGrindingPlanningBoardSortDueDate, resolveGrindingPlanningBoardResource } from '../sortGrindingPlanningBoardItems';

import type { GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardOverrideItemRequest } from '@raspi-system/shared-types';

export type EnteredOrderDrop = {
  resource: string;
  targetId: string | null;
  placement: 'before' | 'after';
  replace?: boolean;
  visibleIds?: readonly string[];
};

export type EnteredOrderAction =
  | { kind: 'drop'; ids: readonly string[]; drop: EnteredOrderDrop }
  | { kind: 'remove'; ids: readonly string[] }
  | { kind: 'again'; ids: readonly string[] };

export type EnteredOrderPatch = Pick<GrindingPlanningBoardOverrideItemRequest, 'itemId' | 'entered' | 'alternateRank' | 'resourceCd'>;

/**
 * True exactly when planEnteredOrder returns null for this action. Only the drop target's lane is read,
 * so the caller can order that one lane instead of every lane.
 */
export function isOrdinaryEnteredDrop(
  items: readonly GrindingPlanningBoardBar[], laneFor: (resource: string) => readonly string[], action: EnteredOrderAction, only: boolean
): boolean {
  if (only || action.kind !== 'drop') return false;
  const byId = new Map(items.map(item => [item.itemId, item]));
  const ids = new Set(action.ids);
  const moving = [...ids].flatMap(id => {
    const item = byId.get(id);
    return item && !item.isCompleted ? [item] : [];
  });
  // A group of entered bars is regrouped by lane order, and every one of its members is entered.
  if (moving.length !== ids.size || !moving.length || moving.length > 1 && moving.every(isEnteredPlanningBoardBar)) return false;
  const { resource, targetId, placement, visibleIds } = action.drop;
  if (targetId && (!byId.has(targetId) || ids.has(targetId))) return false;
  const lane = laneFor(resource);
  const visible = (visibleIds ?? lane).filter(id => !ids.has(id));
  const targetIndex = targetId ? visible.indexOf(targetId) : -1;
  const next = byId.get(visible[targetIndex < 0 ? visible.length : targetIndex + Number(placement === 'after')] ?? '');
  const nextEntered = Boolean(next && isEnteredPlanningBoardBar(next) && (laneHasEnteredPiece(lane.map(id => byId.get(id)!)) || next.kind !== 'test'));
  return !moving.some(item => item.kind === 'test' || item.entered || nextEntered);
}

/** Null delegates an ordinary 「全部」 drop to the existing drag action. */
export function planEnteredOrder(
  items: readonly GrindingPlanningBoardBar[], order: Readonly<Record<string, readonly string[]>>,
  action: EnteredOrderAction, only: boolean
): EnteredOrderPatch[] | null {
  const byId = new Map(items.map(item => [item.itemId, item]));
  const ids = new Set(action.ids);
  const moving = [...ids].flatMap(id => {
    const item = byId.get(id);
    return item && !item.isCompleted ? [item] : [];
  });
  if (moving.length !== ids.size) return [];
  const patches = new Map<string, EnteredOrderPatch>();
  const patch = (itemId: string, change: Omit<EnteredOrderPatch, 'itemId'>) =>
    patches.set(itemId, { ...patches.get(itemId), itemId, ...change });
  const resourceOf = (item: GrindingPlanningBoardBar) => resolveGrindingPlanningBoardResource(item, 'alternate') ?? '未設定';
  const entered = (item: GrindingPlanningBoardBar) => patches.get(item.itemId)?.entered ?? isEnteredPlanningBoardBar(item);
  const mark = (item: GrindingPlanningBoardBar, value: boolean) => {
    if (item.kind !== 'test' && isEnteredPlanningBoardBar(item) !== value) patch(item.itemId, { entered: value });
  };
  const move = (item: GrindingPlanningBoardBar, resource: string) => {
    if (resourceOf(item) !== resource) patch(item.itemId, { resourceCd: resource });
  };
  const rank = (lane: readonly GrindingPlanningBoardBar[]) => {
    const ranks = resourceOrderRanks(lane.map(item =>
      (action.kind === 'drop' && ids.has(item.itemId)) || patches.has(item.itemId) ? null : item.alternateRank), CONTIGUOUS_RANKS);
    lane.forEach((item, i) => {
      if (item.alternateRank !== ranks[i] || patches.get(item.itemId)?.resourceCd !== undefined)
        patch(item.itemId, { alternateRank: ranks[i] });
    });
  };
  const laneFor = (resource: string) => (order[resource] ?? []).map(id => byId.get(id)!);

  if (action.kind === 'remove') {
    for (const item of moving) {
      if (item.kind !== 'test' && item.entered) patch(item.itemId, { entered: false, alternateRank: null });
    }
  } else if (action.kind === 'again') {
    const due = (item: GrindingPlanningBoardItem) => resolveGrindingPlanningBoardSortDueDate(item, 'alternate');
    const available = items.filter((item): item is GrindingPlanningBoardItem => item.kind !== 'test' && !item.entered &&
      !item.isCompleted && !item.standardHoursMissing).sort((a, b) => due(a).localeCompare(due(b)) ||
      a.fseiban.localeCompare(b.fseiban) || (a.piecePosition ?? 0) - (b.piecePosition ?? 0) || a.itemId.localeCompare(b.itemId));
    for (const resource of Object.keys(order)) {
      const lane = laneFor(resource).filter(isEnteredPlanningBoardBar);
      const additions: GrindingPlanningBoardItem[] = [];
      for (const source of lane) {
        if (!ids.has(source.itemId) || source.kind === 'test') continue;
        const match = (item: GrindingPlanningBoardItem) => !patches.has(item.itemId) && item.fhincd === source.fhincd && item.processOrder === source.processOrder;
        const next = available.find(item => match(item) && item.fseiban === source.fseiban) ?? available.find(match);
        if (!next) continue;
        mark(next, true);
        move(next, resource);
        additions.push(next);
      }
      if (additions.length) rank([...lane, ...additions]);
    }
  } else {
    const { resource, targetId, placement, replace, visibleIds } = action.drop;
    const members = moving.length > 1 && moving.every(isEnteredPlanningBoardBar)
      ? Object.values(order).flatMap(lane => lane.filter(id => ids.has(id)).map(id => byId.get(id)!)) : moving;
    const target = targetId ? byId.get(targetId) : undefined;
    if (!members.length || targetId && (!target || ids.has(targetId))) return [];
    const lane = laneFor(resource);
    const visible = (visibleIds ?? lane.map(item => item.itemId)).filter(id => !ids.has(id));
    const targetIndex = targetId ? visible.indexOf(targetId) : -1;
    const at = targetIndex < 0 ? visible.length : targetIndex + Number(placement === 'after');
    const next = byId.get(visible[at] ?? ''), previous = byId.get(visible[at - 1] ?? '');
    // Test bars join the entered band only while the lane has an entered piece.
    const laneEntered = laneHasEnteredPiece(lane);
    const nextEntered = Boolean(next && isEnteredPlanningBoardBar(next) && (laneEntered || next.kind !== 'test'));
    const previousRemaining = Boolean(previous && !isEnteredPlanningBoardBar(previous));

    if (!only && !members.some(item => item.kind === 'test' || item.entered || nextEntered)) return null;

    const source = members[0]!;
    if (only && replace && members.length === 1 && source.kind !== 'test' && target && target.kind !== 'test' && target.entered) {
      mark(source, true);
      move(source, resource);
      const sourceResource = resourceOf(source);
      if (source.entered) move(target, sourceResource);
      else patch(target.itemId, { entered: false, alternateRank: null });
      if (source.entered) ids.add(target.itemId);
      const swap = (item: GrindingPlanningBoardBar) =>
        item === target ? source : item === source && source.entered ? target : item;
      rank(lane.filter(item => item !== source || source.entered).filter(isEnteredPlanningBoardBar).map(swap));
      if (source.entered && sourceResource !== resource) rank(laneFor(sourceResource).filter(isEnteredPlanningBoardBar).map(swap));
    } else {
      for (const item of members) {
        mark(item, only || nextEntered || (!previousRemaining && isEnteredPlanningBoardBar(item)));
        move(item, resource);
      }
      const remaining = lane.filter(item => !ids.has(item.itemId));
      const enteredFirst = [...remaining, ...members].some(item => item.kind !== 'test' && entered(item));
      const bandOf = (item: GrindingPlanningBoardBar) => enteredFirst && entered(item) ? '' : planningBoardRankBand(item);
      for (const band of new Set(members.map(bandOf))) {
        const row = remaining.filter(item => bandOf(item) === band);
        const anchor = target ? row.indexOf(target) : -1;
        const nextInBand = next ? row.indexOf(next) : -1;
        const previousInBand = previous ? row.indexOf(previous) : -1;
        const atEdge = band === '' || only || !target || previousRemaining ? row.length : 0;
        const index = anchor >= 0 ? anchor + Number(placement === 'after')
          : nextInBand >= 0 ? nextInBand : previousInBand >= 0 ? previousInBand + 1 : atEdge;
        if (!enteredFirst && previousRemaining && members.some(item => item.kind === 'test')) {
          const lastTest = row.reduce((last, item, index) => item.kind === 'test' ? index : last, -1);
          row.splice(lastTest + 1, 0, ...members.filter(item => bandOf(item) === band));
        } else {
          row.splice(index, 0, ...members.filter(item => bandOf(item) === band));
        }
        rank(row);
      }
    }
  }
  return [...patches.values()];
}
