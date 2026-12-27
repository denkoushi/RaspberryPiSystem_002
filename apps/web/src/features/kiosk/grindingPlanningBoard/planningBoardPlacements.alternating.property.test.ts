import fc from 'fast-check';
import { beforeEach, expect, it, vi } from 'vitest';

import { productionFixture } from './__perf__/fixture';
import { laneAlternation } from './gantt/planningBoardAlternateOrder';
import { project, type Confirmed } from './offline/planningBoardProjection';
import { buildDropPlacement, droppedOrder, rankMove } from './planningBoardPlacements';
import { placementWrites } from './planningBoardPlacementWrites';
import { planningBoardLaneBars } from './sortGrindingPlanningBoardItems';

import type { ResourceOrderSnapshot } from './planningBoardPageModel';
import type { PlanningBoardWrite } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardBar as Bar, GrindingPlanningBoardItem as Item, GrindingPlanningBoardPlacementsRequest as Request,
  GrindingPlanningBoardTestBar as TestBar, PlanningBoardOperation } from '@raspi-system/shared-types';

vi.mock('./planningBoardPlacementSwitch', () => ({ USE_PLACEMENTS: true }));

const machines = ['021', '022'];
const order = ['S'];
const alternation = (arrivalFilterEnabled: boolean) => laneAlternation({ allocation: 'alternate', seibanOrder: order, category: 'cutting', arrivalFilterEnabled,
  alternatePartKeys: machines.flatMap(cd => Array.from({ length: 13 }, (_, i) => JSON.stringify(['S', 'P' + i, 'P' + i, cd]))) })!;
let alternate = alternation(false);
beforeEach(() => { alternate = alternation(false); });
const piece = (item: Item, part: number, position: number, cd = '021'): Item => ({
  ...item, kind: 'piece', originalResourceCd: cd, fseiban: 'S', productNo: 'P' + part, fhincd: 'P' + part,
  parentItemId: 'parent-' + part, pieceId: item.itemId, piecePosition: position, unitRequiredMinutes: 30, specialDue: null
});
const test = (resourceCd: string, alternateRank: number): TestBar => ({
  itemId: 'test:' + resourceCd, kind: 'test', resourceCd, alternateRank, version: 1, itemRevision: 't1',
  minutes: 30, sequence: 1, name: 'T', isCompleted: false, deletedAt: null, completedAt: null
});
type Board = { items: Item[]; testBars: TestBar[] };
const lane = (board: Board, cd: string) => planningBoardLaneBars(cd, board.items, board.testBars, order);
const visible = (board: Board, cd: string) => alternate(lane(board, cd), cd);
const ids = (bars: readonly Bar[]) => bars.map(i => i.itemId);
const screen = (board: Board) => machines.map(cd => visible(board, cd).map(i => [i.itemId, i.kind !== 'test' && !!i.orderPinned]));

function numbered(board: Board, ordered: string[], cd: string, pins: Map<string, boolean | undefined>): Board {
  const ranks = new Map(ordered.map((id, i) => [id, i + 1]));
  return {
    items: board.items.map(i => !ranks.has(i.itemId) ? i : { ...i, alternateRank: ranks.get(i.itemId)!,
      effectiveResourceCd: cd, orderPinned: pins.get(i.itemId) ?? i.orderPinned }),
    testBars: board.testBars.map(i => ({ ...i, alternateRank: ranks.get(i.itemId) ?? i.alternateRank }))
  };
}

// Resolve the wire anchors independently of the optimistic projection.
function saved(board: Board, request: Request) {
  const pins = new Map(request.placements.flatMap(g => g.items.map(i => [i.itemId, i.orderPinned] as const)));
  let result = board;
  for (const cd of new Set(request.placements.map(g => g.resourceCd))) {
    const remaining = ids(lane(board, cd)).filter(id => !pins.has(id));
    const slots = Array.from({ length: remaining.length + 1 }, () => [] as string[]);
    for (const g of request.placements.filter(g => g.resourceCd === cd)) {
      const at = g.after ? remaining.indexOf(g.after) + 1 : 0;
      expect([remaining[at - 1] ?? null, remaining[at] ?? null]).toEqual([g.after, g.before]);
      slots[at]!.push(...g.items.map(i => i.itemId));
    }
    result = numbered(result, slots.flatMap((run, i) => run.concat(remaining.slice(i, i + 1))), cd, pins);
  }
  return result;
}

function drop(board: Board, item: Item, cd: string, at: number, local: boolean) {
  const from = item.effectiveResourceCd ?? item.originalResourceCd!;
  const origin: ResourceOrderSnapshot = { resourceCd: from, itemIds: ids(visible(board, from)) };
  const proposed = visible(board, cd).filter(i => i.itemId !== item.itemId);
  const moved = from === cd ? item : { ...item, effectiveResourceCd: cd, alternateRank: null };
  proposed.splice(at, 0, moved);
  const target = droppedOrder(cd, proposed, moved, origin, alternate);
  const current = { current: board.items };
  let write: PlanningBoardWrite | undefined;
  const writer = placementWrites(w => { write = w; return true; }, current, order, board.testBars,
    local, ['placements'], undefined, undefined, undefined, alternate);
  const noop = () => {};
  writer.drop(item, target, origin, noop, noop);
  function apply(before: Board) {
    const op = write?.localRequest;
    if (op?.operationType !== 'placements') throw Error('bulk');
    const scope = { siteKey: 's', devicePartition: 'd', category: 'cutting', plant: 'p', scheduleSource: 'both' };
    const shown = local ? project({ ...scope, board: { ...before, registeredFseibans: order } } as unknown as Confirmed,
      [{ ...scope, ...op, operationId: 'o' } as unknown as PlanningBoardOperation])
      : write!.apply({ ...before, order, uncheckedFseibans: [] });
    const after = saved(before, op.payload);
    expect(screen({ items: shown.items, testBars: shown.testBars! })).toEqual(screen(after));
    write!.onSaved!({}, new Map());
    current.current = after.items;
    return after;
  }
  return { target, request: () => write?.localRequest, apply, undo: () => writer.undo(origin, noop, noop, () => false) };
}

it.each([[false, false], [false, true], [true, false], [true, true]])('matches bulk order, display and pins through three alternating edits, transfer and undo (local=%s, arrival filter=%s)', (local, filtered) => {
  alternate = alternation(filtered);
  fc.assert(fc.property(fc.array(fc.nat(), { minLength: 32, maxLength: 32 }), (values) => {
    const items = productionFixture(26).items.map((row, i) => {
      const cd = i < 13 ? '021' : '022', n = i % 13, part = n < 8 ? n % 3 : 14;
      const bar = piece(row, part, 1 + Math.floor(n / 3), cd);
      bar.alternateRank = values[i]! % 100 + 1;
      if (n === 1) Object.assign(bar, { ...piece(row, 0, 1, cd), pieceId: 'item-' + String(i - 1).padStart(4, '0'), processOrder: '20' });
      if (n === 3 || values[i]! % 7 === 2) bar.orderPinned = true;
      if (values[i]! % 5 === 1) bar.arrived = false;
      if (n === 12 && cd === '022') bar.entered = true;
      if (n === 11) bar.specialDue = { kind: 'today', expiresAt: '2026-11-06T08:00:00+09:00' };
      return bar;
    });
    let actual: Board = { items, testBars: [test('021', 5 + values[0]! % 50), test('022', 1)] };
    let legacy = actual;
    const history: { action: ReturnType<typeof drop>; before: ReturnType<typeof screen> }[] = [];
    for (let step = 0; step < 3; step++) {
      const from = step === 2 ? '022' : '021', to = step === 0 ? '021' : '022';
      const choices = visible(legacy, from).filter((i): i is Item => i.kind !== 'test' && !i.specialDue && !i.entered);
      const item = choices[values[26 + step]! % choices.length]!;
      const rest = visible(legacy, to).filter(i => i.itemId !== item.itemId);
      const start = rest.findIndex(i => i.kind !== 'test' && !i.specialDue && !i.entered);
      const at = start + values[29 + step]! % (rest.length - start + 1);
      const action = drop(actual, actual.items.find(i => i.itemId === item.itemId)!, to, at, local);
      history.push({ action, before: screen(legacy) });
      const { itemIds, pin } = action.target;
      legacy = numbered(legacy, itemIds, to, new Map([[item.itemId, pin?.pinned]]));
      actual = action.apply(actual);
      expect(screen(actual)).toEqual(screen(legacy));
      // Equal ranks and pins also match after the filter, a part check or a pin changes later.
      expect(machines.map(cd => ids(lane(actual, cd)))).toEqual(machines.map(cd => ids(lane(legacy, cd))));
    }
    for (const { action, before } of history.reverse()) {
      expect(action.undo()).toBe(true);
      actual = action.apply(actual);
      expect(screen(actual)).toEqual(before);
    }
  }), { numRuns: 60 });
});

it('counts placements and bulk fallbacks for five ordinary 021 drops and a table rank', () => {
  const items = productionFixture(325).items.map((row, i) => piece(row, Math.floor(i / 5), i % 5 + 1));
  // Every earlier write saved the order on screen.
  const board = numbered({ items, testBars: [] }, ids(visible({ items, testBars: [] }, '021')), '021', new Map());
  const shown = visible(board, '021');
  const counts: number[] = [];
  let bulk = 0;
  for (const [from, at] of [[120, 121], [120, 123], [120, 0], [20, 100], [200, 150]] as const) {
    const action = drop(board, shown[from] as Item, '021', at, false);
    const request = action.request();
    if (request?.operationType !== 'placements') { bulk++; continue; }
    counts.push(request.payload.placements.reduce((n, g) => n + g.items.length, 0));
    expect(ids(visible(action.apply(board), '021'))).toEqual(action.target.itemIds);
  }
  expect(bulk).toBe(0);
  expect(counts).toEqual([1, 1, 1, 1, 1]);
  const move = rankMove(board.items[120]!, 124, board.items, [], order);
  if (!move?.moved) throw Error('rank');
  const rest = shown.filter(i => i.itemId !== items[120]!.itemId);
  const at = rest.indexOf(move.target) + Number(move.placement === 'after');
  const choice = drop(board, board.items[120]!, '021', at, true);
  expect(choice.request()?.operationType).toBe('placements');
  expect(visible(choice.apply(board), '021')[123]!.itemId).toBe(items[120]!.itemId);
});

it('moves just one extra bar across a test anchor and undoes both positions', () => {
  const items = productionFixture(3).items.map((row, i) => piece(row, i === 1 ? 0 : 14, i + 1));
  const board = { items, testBars: [test('021', 1)] };
  const action = drop(board, items[1]!, '021', 3, false);
  const request = action.request();
  if (request?.operationType !== 'placements') throw Error('bulk');
  expect(request.payload.placements.flatMap(g => g.items.map(i => i.itemId))).toEqual([items[0]!.itemId, items[1]!.itemId]);
  const after = action.apply(board);
  expect(ids(visible(after, '021'))).toEqual(action.target.itemIds);
  action.undo();
  expect(screen(action.apply(after))).toEqual(screen(board));
});

it('keeps 96 bars and falls back when the correction would require a 97th', () => {
  const items = productionFixture(98).items.map((row, i) => piece(row, 0, 98 - i));
  for (const count of [96, 97]) {
    const rest = items.slice(1, count + 1);
    const itemIds = ids([...rest].reverse());
    itemIds.splice(20, 0, items[0]!.itemId);
    const target = { resourceCd: '021', itemIds, pin: { itemId: items[0]!.itemId, pinned: true } };
    const built = buildDropPlacement(items[0]!, target, [items[0]!, ...rest]);
    if (count === 96) expect(built?.moving.size).toBe(96);
    else expect(built).toBeUndefined();
  }
});
