import { GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT, laneHasEnteredPiece, longestNonDecreasing, planningBoardRankBand, resourceOrderRanks } from '@raspi-system/shared-types';

import { movableAlternatePiece, type laneAlternation } from './gantt/planningBoardAlternateOrder';
import { neighbour } from './offline/planningBoardSeibanEdits';
import { planningBoardRankedLane } from './planningBoardDisplayRanks';
import { planningBoardItemResource } from './planningBoardItemResource';
import { applyOptimisticOverride } from './planningBoardPageModel';
import { holdsTestBars, isPendingPlanningTestBar } from './planningBoardReorderBand';
import { planningBoardLaneBars } from './sortGrindingPlanningBoardItems';
import { sharePlanningBoardItem } from './usePlanningBoardQueryData';

import type { ResourceOrderSnapshot, RestoreDisplay } from './planningBoardPageModel';
import type { GrindingPlanningBoardBar, GrindingPlanningBoardItem as Item, GrindingPlanningBoardPlacementsRequest as Request,
  GrindingPlanningBoardOverridesResponse, GrindingPlanningBoardTestBar, PlanningBoardOperationRequest } from '@raspi-system/shared-types';

type Board = Parameters<typeof planningBoardRankedLane>[3];

export type PlacementOperation = Extract<PlanningBoardOperationRequest, { operationType: 'placements' }> & RestoreDisplay;
type Group = Request['placements'][number];
type Positions = GrindingPlanningBoardOverridesResponse['restorePositions'];

export function placementGroups(resourceCd: string, order: string[], moving: ReadonlyMap<string, Item>, restore = false) {
  const groups: Group[] = [];
  let run: Group | undefined;
  let previous: string | null = null;
  for (const itemId of order) {
    if (isPendingPlanningTestBar({ itemId })) continue;
    const item = moving.get(itemId);
    if (!item) {
      if (run) run.before = itemId;
      previous = itemId;
      run = undefined;
      continue;
    }
    if (!run) {
      run = { resourceCd, after: previous, before: null, items: [] };
      groups.push(run);
    }
    run.items.push({ itemId, itemRevision: item.itemRevision, overrideVersion: item.version,
      expectedMountedResourceCd: item.mountedResourceCd ?? null, ...(restore ? { restoreRank: item.alternateRank ?? null } : {}) });
  }
  return groups;
}

export function restoreGroups(groups: Group[], positions: Positions) {
  if (!positions) return groups;
  const result = new Map<string, Group>();
  for (const group of groups) for (const item of group.items) {
    const { resourceCd } = group, { after, before } = positions[item.itemId] ?? group;
    const key = JSON.stringify([resourceCd, after, before, !!positions[item.itemId]]);
    if (!result.has(key)) result.set(key, { resourceCd, after, before, items: [] });
    if (positions[item.itemId]) delete item.restoreRank;
    result.get(key)!.items.push(item);
  }
  for (const g of result.values()) g.items.sort((a, b) => (positions[a.itemId]?.sequence ?? 0) - (positions[b.itemId]?.sequence ?? 0));
  return [...result.values()];
}

/** The table lane of one machine, counted the way the table counts it. */
const tableLane = (resourceCd: string | null, items: readonly Item[], tests: readonly GrindingPlanningBoardTestBar[], order: string[], board?: Board) =>
  planningBoardRankedLane(items.filter(i => !i.isCompleted && planningBoardItemResource(i) === resourceCd),
    tests.filter(t => !t.deletedAt && !t.isCompleted && t.resourceCd === resourceCd), order, board);

/** The reachable table position nearest to `rank`, beside a bar this one can be ordered against. Undefined: this is the first bar to be ranked. */
export function rankMove(item: Item, rank: number, items: readonly Item[], tests: readonly GrindingPlanningBoardTestBar[], order: string[], board?: Board) {
  const { ranked, lane } = tableLane(planningBoardItemResource(item), items, tests, order, board);
  const entered = laneHasEnteredPiece(lane);
  const others = ranked.filter(i => i.itemId !== item.itemId), wanted = Math.min(rank - 1, others.length);
  let move: { target: GrindingPlanningBoardBar; placement: 'before' | 'after'; rank: number } | undefined;
  others.forEach((target, index) => {
    if (isPendingPlanningTestBar(target) || planningBoardRankBand(item, entered) !== planningBoardRankBand(target, entered)) return;
    for (const placement of ['before', 'after'] as const) {
      const slot = index + Number(placement === 'after');
      if (!move || Math.abs(slot - wanted) < Math.abs(move.rank - 1 - wanted)) move = { target, placement, rank: slot + 1 };
    }
  });
  const from = ranked.findIndex(i => i.itemId === item.itemId), slot = move ? move.rank - 1 : from;
  const exact = slot === wanted;
  if (move && slot !== from) return { ...move, exact, moved: true as const };
  return from >= 0 && others.length ? { rank: from + 1, exact, moved: false as const } : undefined;
}

export function droppedOrder(resourceCd: string, proposed: GrindingPlanningBoardBar[], item: GrindingPlanningBoardBar,
  before: ResourceOrderSnapshot, alternate: ReturnType<typeof laneAlternation>): ResourceOrderSnapshot {
  const index = proposed.indexOf(item);
  const unpinned = alternate?.unpinned(proposed, index, resourceCd);
  if (unpinned) {
    before.pin = { itemId: item.itemId, pinned: true };
    return { resourceCd, movedIds: [item.itemId], itemIds: unpinned.map(bar => bar.itemId),
      pin: { itemId: item.itemId, pinned: false } };
  }
  const recalculated = alternate?.(proposed, resourceCd) ?? proposed;
  if (alternate && recalculated[index]?.itemId !== item.itemId && movableAlternatePiece(item, resourceCd)) {
    before.pin = { itemId: item.itemId, pinned: false };
    proposed[index] = { ...item, orderPinned: true };
    return { resourceCd, movedIds: [item.itemId], itemIds: alternate(proposed, resourceCd).map(bar => bar.itemId),
      pin: { itemId: item.itemId, pinned: true } };
  }
  return { resourceCd, movedIds: [item.itemId], itemIds: recalculated.map(bar => bar.itemId) };
}

const dropLimit = Math.min(96, GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT);

export function buildDropPlacement(item: Item, { resourceCd, itemIds, pin }: ResourceOrderSnapshot,
  lane: GrindingPlanningBoardBar[], alternate?: ReturnType<typeof laneAlternation>) {
  const id = item.itemId, at = itemIds.indexOf(id);
  const rest = lane.filter(bar => bar.itemId !== id);
  if (at < 0 || itemIds.length !== rest.length + 1 || (pin && pin.itemId !== id)) return;
  const moving = new Map([[id, item]]);
  const finish = (ids: string[]) => {
    const placements = placementGroups(resourceCd, ids, moving);
    if (pin) placements.flatMap(g => g.items).find(i => i.itemId === id)!.orderPinned = pin.pinned;
    return { moving, placements };
  };
  const others = itemIds.filter(key => key !== id);
  if (rest.every((bar, i) => bar.itemId === others[i])) return finish(itemIds);
  const rows = new Map(rest.map((bar, index) => [bar.itemId, { bar, index }]));
  if (new Set(itemIds).size !== itemIds.length || !others.every(key => rows.has(key))) return;

  // A visible neighbour need not be a rank neighbour. Try the slot and the two visible edges in rank order.
  if (alternate) {
    const positions = new Map(itemIds.map((key, i) => [key, i]));
    const moved = { ...item, effectiveResourceCd: resourceCd, orderPinned: pin?.pinned ?? item.orderPinned };
    const left = rows.get(others[at - 1]!), right = rows.get(others[at]!);
    for (const slot of new Set([at, left && left.index + 1, right?.index])) {
      if (slot === undefined) continue;
      const candidate = [...rest];
      candidate.splice(slot, 0, moved);
      if (!alternate(candidate, resourceCd).every((bar, i) => bar.itemId === itemIds[i])) continue;
      // A later departure must shift the same fixed slots as it would after a bulk write.
      let furthest = -1;
      if (candidate.every((bar, i) => {
        furthest = Math.max(furthest, positions.get(bar.itemId)!);
        return furthest <= i || movableAlternatePiece(bar, resourceCd);
      })) return finish(candidate.map(bar => bar.itemId));
    }
  }

  // Keep a longest common subsequence between each pair of mandatory test anchors.
  const tests = rest.flatMap((bar, i) => bar.kind === 'test' ? [i] : []);
  let start = 0, low = -1;
  for (const high of [...tests, rest.length]) {
    const end = high === rest.length ? others.length : others.indexOf(rest[high]!.itemId, start);
    if (end < start) return;
    const run = others.slice(start, end).map(key => rows.get(key)!);
    const keep = new Set(longestNonDecreasing(run.map(({ index }) => low < index && index < high ? index : null)));
    for (const [i, { bar }] of run.entries()) {
      if (keep.has(i)) continue;
      if (bar.kind === 'test' || moving.size >= dropLimit) return;
      moving.set(bar.itemId, bar);
    }
    start = end + 1;
    low = high;
  }
  return finish(itemIds);
}

/** Undefined keeps the write on its previous route; null means the bar already has the chosen position. */
export function buildPlacement(request: PlanningBoardOperationRequest, items: readonly Item[], order: string[],
  tests: readonly GrindingPlanningBoardTestBar[] = [], board?: Board, alternate?: ReturnType<typeof laneAlternation>) {
  if (request.operationType !== 'resource-move' && request.operationType !== 'resource-order/bulk' &&
      request.operationType !== 'resource-order' && request.operationType !== 'rank') return;
  const p = request.payload;
  const ids = 'move' in p ? [p.move.itemId] : 'items' in p ? p.movedIds : [p.itemId];
  if (!ids?.length || ids.length > GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT) return;
  const selected = new Set(ids);
  const moving = new Map(items.filter(i => selected.has(i.itemId)).map(i => [i.itemId, i]));
  if (moving.size !== ids.length) return;
  const resourceCd = 'move' in p ? p.move.resourceCd : 'resourceCd' in p ? p.resourceCd : planningBoardItemResource(moving.get(ids[0]!)!);
  if (!resourceCd || resourceCd === '未設定') return;
  // Table ranks include unfinished rows without standard hours.
  const table = 'alternateRank' in p ? tableLane(resourceCd, items, tests, order, board) : undefined;
  const lane = table?.lane ?? planningBoardLaneBars(resourceCd, items, tests, order, board);
  const remaining = lane.filter(i => !selected.has(i.itemId)).map(i => i.itemId);
  let wanted: string[];
  if ('items' in p) {
    wanted = p.items.map(i => i.itemId);
    const pins = p.items.filter(i => i.orderPinned !== undefined);
    if (ids.length === 1) {
      const item = moving.get(ids[0]!)!;
      if (pins.length > 1) return;
      const pin = pins[0] && { itemId: pins[0].itemId, pinned: pins[0].orderPinned! };
      const built = buildDropPlacement(item, { resourceCd, itemIds: wanted, pin }, lane, alternate);
      if (built && 'move' in p) {
        const ref = built.placements.flatMap(g => g.items).find(i => i.itemId === item.itemId)!;
        ref.expectedMountedResourceCd = p.move.expectedMountedResourceCd ?? null;
      }
      return built;
    }
    if (pins.length) return;
    const others = wanted.filter(id => !selected.has(id));
    if (wanted.length !== remaining.length + ids.length || others.length !== remaining.length ||
        others.some((id, i) => id !== remaining[i])) return;
  } else {
    let at: number;
    if ('alternateRank' in p) {
      if (p.alternateRank == null) return;
      const ranked = table!.ranked;
      if (ranked[p.alternateRank - 1]?.itemId === p.itemId) return null;
      // Count without this bar, so it ends up at the chosen position when it moves later as well.
      const others = ranked.filter(i => i.itemId !== p.itemId);
      const target = others[p.alternateRank - 1], last = others.at(-1);
      at = target ? remaining.indexOf(target.itemId) : last ? remaining.indexOf(last.itemId) + 1 : 0;
    } else {
      at = remaining.indexOf(p.targetItemId);
      if (at < 0) return;
      at += Number(p.placement === 'after');
    }
    wanted = remaining;
    wanted.splice(at, 0, p.itemId);
  }
  const placements = placementGroups(resourceCd, wanted, moving);
  return { placements, moving };
}

export function projectPlacements(items: Item[], order: string[], request: Request, runs?: RestoreDisplay['restoreRuns'], board?: Board,
  tests: GrindingPlanningBoardTestBar[] = []) {
  const byId = new Map(items.map(i => [i.itemId, i]));
  const testById = new Map(tests.map(i => [i.itemId, i]));
  const moving = new Set(request.placements.flatMap(g => g.items.map(i => i.itemId)));
  for (const cd of new Set(request.placements.map(g => g.resourceCd))) {
    const lane = planningBoardLaneBars(cd, items, tests, order, board).filter(i => !moving.has(i.itemId));
    const index = new Map(lane.map((i, n) => [i.itemId, n]));
    const slots = new Map<number, string[]>();
    for (const g of request.placements.filter(group => group.resourceCd === cd)) {
      let a = g.after ? index.get(g.after) : undefined, b = g.before ? index.get(g.before) : undefined;
      // The server may name two neighbours hidden by this screen's source filter.
      if (a === undefined && b === undefined && (g.after || g.before)) {
        const run = runs?.find(r => r.itemIds.includes(g.items[0]!.itemId));
        if (run?.after) a = index.get(run.after);
        if (run?.before) b = index.get(run.before);
      }
      const slot = a !== undefined && !(request.restore && b !== undefined && a >= b) ? a + 1 : b ?? lane.length;
      if (!slots.has(slot)) slots.set(slot, []);
      for (const ref of g.items) {
        const item = byId.get(ref.itemId);
        if (!item) continue;
        slots.get(slot)!.push(ref.itemId);
        byId.set(ref.itemId, { ...applyOptimisticOverride(item, { ...ref, resourceCd: cd, alternateRank: ref.restoreRank ?? null }),
          orderPinned: ref.orderPinned ?? item.orderPinned });
      }
    }
    const wanted = lane.flatMap((i, n) => [...slots.get(n) ?? [], i.itemId]).concat(slots.get(lane.length) ?? []);
    const current = wanted.map(id => byId.get(id) ?? testById.get(id)!);
    if (request.restore && !holdsTestBars([cd], tests) &&
        planningBoardLaneBars(cd, current as Item[], undefined, order, board).every((i, n) => i.itemId === wanted[n])) continue;
    let end = current.length - 1;
    while (end >= 0 && !moving.has(current[end]!.itemId) && current[end]!.alternateRank == null) end--;
    const ranks = resourceOrderRanks(current.slice(0, end + 1).map(i => moving.has(i.itemId) ? null : i.alternateRank));
    ranks.forEach((rank, n) => {
      const item = current[n]!;
      if (rank === item.alternateRank) return;
      if (item.kind === 'test') testById.set(item.itemId, { ...item, alternateRank: rank });
      else byId.set(item.itemId, { ...item, alternateRank: rank });
    });
  }
  const shared = items.map(i => sharePlanningBoardItem(i, byId.get(i.itemId)!));
  const testBars = [...testById.values()];
  // Unchanged arrays keep the layout memos.
  return { items: shared.every((i, n) => i === items[n]) ? items : shared, testBars: testBars.every((t, n) => t === tests[n]) ? tests : testBars };
}

export function reanchor(p: Request, lane: (cd: string, latest: boolean) => string[], removed?: RestoreDisplay & { id: string }) {
  const moving = new Set(p.placements.flatMap(g => g.items.map(i => i.itemId)));
  for (const g of [...p.placements, ...removed?.restoreRuns ?? []]) {
    if (removed && g.after !== removed.id && g.before !== removed.id) continue;
    const current = lane(g.resourceCd, true).filter(id => !moving.has(id));
    const a = g.after ? current.indexOf(g.after) : -1, b = g.before ? current.indexOf(g.before) : -1;
    if (!g.after && !g.before) continue;
    let slot = a >= 0 && !(p.restore && b >= 0 && a >= b) ? a + 1 : b;
    if (slot < 0) {
      const before = lane(g.resourceCd, false).filter(id => !moving.has(id));
      const id = removed?.id ?? g.after ?? g.before!;
      const near = neighbour(current, before, id, g.after === id);
      if (removed && current.length && (!before.includes(id) || !near)) return false;
      slot = near ? current.indexOf(near.target) + Number(near.after) : current.length;
    }
    g.after = current[slot - 1] ?? null;
    g.before = current[slot] ?? null;
  }
  return true;
}
