import { describe, expect, it, vi } from 'vitest';

import { planningBoardMachineIndex } from '../sortGrindingPlanningBoardItems';

import { alternatePartKey } from './planningBoardAlternateOrder';
import { buildPlanningBoardGanttLayout, drawnForwardBar, isNormalGanttBar } from './planningBoardGanttLayout';
import { planningBoardGanttReads } from './planningBoardGanttReads';
import { planningBoardSeibanColor } from './planningBoardSeibanColor';
import { buildPlanningBoardSeibanShelf, readShelfColumn } from './planningBoardSeibanShelfData';
import { planningBoardSeibanStarts, sortPlanningBoardSeibans, updateSeibanShelf } from './usePlanningBoardSeibanShelf';

import type { GanttBar, GanttLayout, GanttRow } from './planningBoardGanttLayout';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

vi.setConfig({ testTimeout: 60_000 });

type Input = Parameters<typeof updateSeibanShelf>[0];
const item = (id: number, seiban: number): GrindingPlanningBoardItem => ({
  itemId: String(id), kind: 'piece', fseiban: String(seiban), fhincd: String(id % 4), machineName: 'MX-520',
  productNo: String(id), processOrder: '10', plannedQuantity: 1, originalResourceCd: id % 2 ? '305' : '306',
  originalDueDate: '2026-11-13', isCompleted: false, version: 1
} as GrindingPlanningBoardItem);
const bar = (value: GrindingPlanningBoardItem, index: number) =>
  ({ item: value, start: index, tone: 'planned', alternateIndex: index } as GanttBar);
const row = (bars: GanttBar[]) => ({ bars } as GanttRow);
const layout = (rows: GanttRow[], forwardQueue?: GanttBar[]): GanttLayout =>
  ({ groups: [{ key: 'g', label: '', resource: null, rows }], forwardQueue, mode: 'forward', start: 0, end: 40, today: 0, overlapCount: 0 });

function full(input: Input) {
  const { resources, completedAll, enteredOnly, visibleSeibans, seibanOrder, blinking } = input;
  const bars = [...input.layout.groups.flatMap(group => group.rows.flatMap(r => r.bars)), ...(input.layout.forwardQueue ?? [])];
  const members = input.items ?? bars.filter(isNormalGanttBar).map(b => b.item);
  const onMachine = (value: GrindingPlanningBoardItem) => planningBoardMachineIndex(value, resources) >= 0;
  const undo = new Set(completedAll.filter(value => value.completionSource !== 'import' && onMachine(value)).map(value => value.fseiban));
  const completed = enteredOnly ? completedAll.filter(onMachine) : completedAll;
  const keys = new Set(members.map(value => value.fseiban).filter(key => input.includeAllSeibans || visibleSeibans.has(key) || undo.has(key)));
  for (const value of completed) if (blinking?.has(value.itemId)) keys.add(value.fseiban);
  const colors = new Map(sortPlanningBoardSeibans([...keys], seibanOrder, visibleSeibans).map(key => [key, planningBoardSeibanColor(key, seibanOrder)]));
  return buildPlanningBoardSeibanShelf(members, bars, resources, colors, input.category, enteredOnly, completed, blinking, input.promoted);
}

describe('updateSeibanShelf', () => {
  it('matches the layout projection for seeded shelves with split units, completions and padded names', () => {
    const resources = ['021', '022', '305'], seibanOrder = ['A', ' A ', 'B'];
    let seed = 1701;
    const pick = (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n;
    for (let board = 0; board < 30; board++) {
      const pieces = Array.from({ length: 18 + pick(16) }, (_, i): GrindingPlanningBoardItem => ({
        ...item(i, 1), fseiban: seibanOrder[i < 3 ? i : pick(3)]!, productNo: 'N', fhincd: 'P' + pick(4),
        originalResourceCd: resources[i < 3 ? 0 : pick(3)]!, originalDueDate: pick(2) ? '2026-11-02' : '2026-11-15',
        pieceId: 'u' + i, piecePosition: i + 1, parentItemId: 'lot' + i, sourceRowId: 's' + i, itemRevision: 'r1',
        requiredMinutesKnown: true, requiredMinutes: 1 + pick(600), unitRequiredMinutes: 31, alternateRank: pick(20),
        ops: [{ opNo: 1, minutes: 10 }, { opNo: 2, minutes: 21 }], arrived: i !== 1 && (i < 3 || !!pick(4)), entered: i > 2 && !pick(4)
      }));
      const halves = [1, 2].map(op => ({ ...pieces[0]!, itemId: 'split' + op, opRange: { fromOpNo: op, toOpNo: op },
        effectiveResourceCd: resources[op - 1]! }));
      const done = { ...pieces.pop()!, isCompleted: true };
      const items = [...halves, ...pieces.slice(1)], completedAll = [done];
      for (const arrivalFilterEnabled of [false, true]) {
        const layout = buildPlanningBoardGanttLayout({ items, resources, seibanOrder, allocation: 'alternate', view: 'resource',
          dailyHoursByResource: {}, today: '2026-11-05', now: new Date('2026-11-05T08:00:00+09:00'), scale: 2, mode: 'forward',
          arrivalFilterEnabled, alternatePartKeys: items.map(value => alternatePartKey(value, '021')) });
        const reads = planningBoardGanttReads(layout)!;
        const visible = layout.groups.flatMap(group => group.rows[0]!.bars.filter(b => !b.arrivalPending && drawnForwardBar(b)));
        for (const resource of [...resources, '021+022', undefined]) {
          expect([...reads.seibanStarts(resource).starts]).toEqual([...planningBoardSeibanStarts(visible, resource)]);
        }
        for (const key of [...seibanOrder, 'absent']) {
          const expected = layout.forwardQueue?.filter(b => b.item.kind !== 'test' && b.item.fseiban.trim() === key.trim());
          const result = reads.seiban(key).forwardQueue;
          expect(result).toStrictEqual(expected);
          result?.pop();
          expect(reads.seiban(key).forwardQueue).toStrictEqual(expected);
        }
        for (const enteredOnly of [false, true]) {
          const input: Input = { layout, items, resources, seibanOrder, visibleSeibans: reads.seibanStarts().starts,
            category: 'grinding', enteredOnly, includeAllSeibans: true, completedAll, blinking: new Set([done.itemId]) };
          const base = updateSeibanShelf({ ...input, reads });
          const columns = base.columns.map(column => readShelfColumn(column, reads));
          expect(columns).toStrictEqual(updateSeibanShelf(input).columns);
          for (const column of columns) expect(readShelfColumn(column, reads)).toBe(column);
          const tick = { ...layout, now: layout.now! + 1 / 1440 };
          expect(updateSeibanShelf({ ...input, layout: tick, reads: planningBoardGanttReads(tick) }, base).columns).toBe(base.columns);
        }
      }
    }
  });

  it('matches a full shelf across 400 seeded board changes', () => {
    let seed = 1701;
    const random = (limit: number) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % limit;
    for (let board = 0; board < 20; board++) {
      let items = Array.from({ length: 32 }, (_, i) => item(i, random(11)));
      let bars = items.map(bar);
      let completedAll: GrindingPlanningBoardItem[] = [];
      let promoted: string[] = [];
      let previous: ReturnType<typeof updateSeibanShelf> | undefined;
      for (let step = 0; step < 20; step++) {
        const index = random(items.length);
        const current = items[index]!;
        const op = random(9);
        if (op === 0) items = items.map(value => value === current ? { ...value, version: step, alternateRank: step, arrived: false } : value);
        if (op === 1) {
          items = items.slice();
          items.splice(random(items.length), 0, ...items.splice(index, 1));
        }
        if (op === 2) bars = bars.map((b, i) => i === index ? { ...b, tone: 'late', arrivalPending: true, start: random(5) } : b);
        if (op === 3) bars = bars.map((b, i) => i >= index ? { ...b, alternateIndex: i + step } : b);
        if (op === 4) {
          const done = { ...item(100 + step, random(13)), isCompleted: true };
          completedAll = [done, ...completedAll];
          promoted = [done.itemId, ...promoted];
        }
        if (op === 5) promoted = promoted.slice().reverse();
        if (op === 6) completedAll = completedAll.slice(1);
        if (op === 7) bars = bars.map(b => ({ ...b }));
        if (op === 8) bars = bars.slice().reverse();
        const shown = bars.slice(0, 20);
        const input: Input = {
          items: board % 5 ? items : undefined, layout: { ...layout([row(shown)], board % 2 ? bars : undefined), mode: board % 3 ? 'forward' : 'backward' },
          visibleSeibans: planningBoardSeibanStarts(shown), resources: board % 2 ? ['305', '306'] : ['305'],
          seibanOrder: ['2', '1', '2'], category: board % 2 ? 'grinding' : 'all', includeAllSeibans: board % 3 === 0,
          enteredOnly: board % 4 === 0, completedAll, promoted, blinking: new Set(promoted.slice(0, random(3)))
        };
        previous = updateSeibanShelf(input, previous);
        expect(previous.columns).toEqual(full(input));
      }
    }
  });

  it('keeps the part order when its first piece is completed, until the open pieces are reordered', () => {
    const [a, b, c, d] = [item(1, 0), item(2, 0), { ...item(5, 0), productNo: '1' }, item(3, 0)] as const; // Parts 1 (a, c), 2 (b) and 3 (d).
    const completedAll: GrindingPlanningBoardItem[] = [];
    const input = (items: GrindingPlanningBoardItem[], done = completedAll): Input => ({
      items, layout: layout([row(items.map(bar))]), visibleSeibans: new Set(['0']), resources: ['305', '306'],
      seibanOrder: ['0'], category: 'cutting', includeAllSeibans: false, enteredOnly: false, completedAll: done,
      blinking: new Set() // The page makes a new set whenever the completed list changes.
    });
    const order = (shelf: ReturnType<typeof updateSeibanShelf>) => shelf.columns[0]!.parts.map(part => part.code);
    const first = updateSeibanShelf(input([a, b, c, d]));
    expect(order(first)).toEqual(['1', '2', '3']);
    const done = [{ ...a, isCompleted: true, completionSource: 'manual' as const }];
    const completed = updateSeibanShelf(input([b, c, d], done), first);
    expect(order(completed)).toEqual(['1', '2', '3']);
    expect(completed.columns[0]!.parts[0]!.units.flat().map(tile => tile.item.itemId).sort()).toEqual(['1', '5']);
    const reread = updateSeibanShelf(input([b, { ...c, version: 2 }, d], [...done]), completed);
    expect(order(reread)).toEqual(['1', '2', '3']);
    expect(order(updateSeibanShelf(input([d, b, c], done), reread))).toEqual(['3', '2', '1']);
    expect(order(updateSeibanShelf({ ...input([b, c, d], done), blinking: new Set(['1']) }, reread))[0]).toBe('1');
    expect(order(updateSeibanShelf({ ...input([b, c, d]), blinking: new Set(['other']) }, reread))).toEqual(['1', '2', '3']);
  });

  it('follows a changed due date on the entered-only shelf', () => {
    const [a, b] = [item(1, 0), item(3, 0)] as const;
    const input = (items: GrindingPlanningBoardItem[]): Input => ({
      items, layout: layout([row(items.map(bar))]), visibleSeibans: new Set(['0']), resources: ['305'],
      seibanOrder: ['0'], category: 'cutting', includeAllSeibans: false, enteredOnly: true, completedAll: []
    });
    const order = (shelf: ReturnType<typeof updateSeibanShelf>) => shelf.columns[0]!.parts.map(part => part.code);
    const first = updateSeibanShelf(input([a, b]));
    expect(order(first)).toEqual(['1', '3']);
    expect(order(updateSeibanShelf(input([a, { ...b, originalDueDate: '2026-11-01' }]), first))).toEqual(['3', '1']);
  });

  it('promotes a single completed part and keeps the other column through blink dismissal', () => {
    const items = [item(1, 1), item(2, 2)];
    const done = { ...item(3, 1), isCompleted: true };
    const input = { layout: layout([]), items, resources: ['305'], seibanOrder: ['2', '1'],
      visibleSeibans: new Set<string>(), includeAllSeibans: true, enteredOnly: false, completedAll: [done], blinking: new Set<string>() };
    const first = updateSeibanShelf(input);
    const promoted = { ...input, promoted: [done.itemId] };
    const next = updateSeibanShelf(promoted, first);
    expect(next.columns).toEqual(full(promoted));
    const blink = updateSeibanShelf({ ...promoted, blinking: new Set([done.itemId]) }, next);
    const dismissed = updateSeibanShelf(promoted, blink);
    expect(dismissed.columns).toEqual(full(promoted));
    expect(dismissed.columns[1]).toBe(first.columns[0]);
  });

  it('shares untouched bars, rows and columns and ignores discarded renders', () => {
    const items = [item(1, 1), item(2, 2), item(3, 1)];
    const bars = items.map(bar);
    const stable = row([bars[1]!]);
    const input = { layout: layout([row([bars[0]!, bars[2]!]), stable]), items, resources: ['305'], seibanOrder: [],
      visibleSeibans: planningBoardSeibanStarts(bars), includeAllSeibans: true, enteredOnly: false, completedAll: [] };
    const first = updateSeibanShelf(input);
    const changed = { ...input, layout: layout([row([{ ...bars[0]!, alternateIndex: 9 }, bars[2]!]), stable]) };
    const next = updateSeibanShelf(changed, first);
    expect(next.columns).toEqual(full(changed));
    expect(next.columns[1]).toBe(first.columns[1]);
    expect(next.columns[0]!.parts[1]).toBe(first.columns[0]!.parts[1]);
    expect(next.bars.get('1')![1]).toBe(bars[2]);
    expect(next.input.layout.groups[0]!.rows[1]).toBe(stable);
    const cloned = { ...input, layout: layout([row(bars.map(b => ({ ...b })))]) };
    expect(updateSeibanShelf(cloned, first).columns).toBe(first.columns);
    const revised = { ...items[0]!, version: 9, itemRevision: 'new', alternateRank: 4 };
    const saved = updateSeibanShelf({ ...input, items: [revised, ...items.slice(1)] }, first);
    expect(saved.columns[0]!.parts[0]!.units[0]![0]!.item).toBe(revised);
    expect(saved.columns[1]).toBe(first.columns[1]);
  });
});
