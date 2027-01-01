import { CROWDED_RANKS, resourceOrderRanks } from '@raspi-system/shared-types';

import { planningBoardItemResource } from '../../planningBoardItemResource';
import { applyOptimisticOverride, type RestoreDisplay } from '../../planningBoardPageModel';
import { holdsTestBars } from '../../planningBoardReorderBand';
import { planningBoardLaneBars, type ProcessOrders as Board } from '../../sortGrindingPlanningBoardItems';
import { sharePlanningBoardItem } from '../../usePlanningBoardQueryData';

import type { GrindingPlanningBoardItem as Item, GrindingPlanningBoardPlacementsRequest as Request,
  GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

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
    // The one deliberate change since the copy: a bar arriving where it already sorts, behind no rank or a crowded one, gets no rank.
    const unnumbered = () => !items.some(i => moving.has(i.itemId) && planningBoardItemResource(i) === cd) && request.placements.filter(group => group.resourceCd === cd).every(g => (current.find(bar => bar.itemId === g.after)?.alternateRank ?? 0) < CROWDED_RANKS);
    if ((request.restore || unnumbered()) && !holdsTestBars([cd], tests) &&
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
