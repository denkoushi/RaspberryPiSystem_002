import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { buildChangedLayout } from './changedLayout';
import { buildPlanningBoardGanttLayout } from './planningBoardGanttLayout';

import type { ChangedLayout, LayoutMove } from './changedLayout';
import type { GanttLayoutOptions } from './planningBoardGanttLayout';
import type { GrindingPlanningBoardItem as Item } from '@raspi-system/shared-types';

const resources = ['021', '022', '023'];
const now = new Date('2026-12-26T10:03:00+09:00');

function board(seed: number, linked: boolean, mount: boolean): GanttLayoutOptions {
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % n;
  };
  const items: Item[] = Array.from({ length: 48 }, (_, i) => {
    const id = String(i);
    const part = String(random(5));
    const resource = resources[random(3)]!;
    const piece = !!random(2);
    const known = !!random(5);
    const minutes = 1 + random(750);
    return {
      kind: piece ? 'piece' : 'row', itemId: id, itemRevision: '1', version: 1, sourceRowId: id,
      pieceId: piece ? id : undefined, parentItemId: piece ? 'group-' + Math.floor(i / 3) : undefined,
      piecePosition: i % 3, orderPinned: !random(5), entered: !random(4),
      fseiban: 'S', fhincd: part, productNo: linked ? String(random(4)) : id, fhinmei: null,
      machineName: null, processOrder: String(random(5)), originalResourceCd: resource, effectiveResourceCd: resource,
      alternateRank: i + 1, originalRank: null, plannedQuantity: 1, originalDueDate: null, effectiveDueDate: null,
      requiredMinutes: known ? minutes : null, requiredMinutesKnown: known,
      unitRequiredMinutes: piece && known ? minutes : undefined, requiredMinutesSource: 'original',
      ownRequiredMinutes: null, originalRequiredMinutes: null, lslhSurface: false,
      isCompleted: false, progress: { completed: 0, total: 1, quantityKnown: true },
      ...(mount && i < 5 ? { mountedResourceCd: resource, countingStartedAt: '2026-12-26T09:55:00+09:00' } : {})
    };
  });
  const testBars = resources.map((resourceCd, i) => ({
    kind: 'test' as const, itemId: 't' + i, itemRevision: '1', version: 1, sequence: i,
    name: 'test', partName: null, resourceCd, minutes: 10 + random(60), alternateRank: 10,
    isCompleted: false, deletedAt: null, completedAt: null
  }));
  const laneOrder = Object.fromEntries(resources.map((cd, i) => {
    const ids = items.filter(item => item.effectiveResourceCd === cd).map(item => item.itemId);
    ids.splice(random(ids.length), 0, testBars[i]!.itemId);
    return [cd, ids];
  }));
  return {
    items, laneOrder, testBars, mode: 'forward', view: 'resource', allocation: 'alternate', scale: 1,
    resources, now, today: '2026-12-26', seibanOrder: ['S'], dailyHoursByResource: { '022': 10, '023': 24 },
    runsThroughBreaks: new Set([resources[random(2)]!]),
    resourceMinutes: { ownSourceResourceCds: resources, values: resources.flatMap(resourceCd =>
      Array.from({ length: 5 }, (_, i) => ({ resourceCd, fhincd: String(i), perUnitMinutes: 10, setupMinutes: random(45) }))) }
  };
}

function create(options: GanttLayoutOptions) {
  const result = buildChangedLayout(options);
  if (!result.ok) throw Error(result.reason);
  return result.index;
}

function change(options: GanttLayoutOptions, index: ChangedLayout, edit: LayoutMove) {
  const { source, target, itemId, from, to } = edit;
  const laneOrder = { ...options.laneOrder };
  laneOrder[source] = [...laneOrder[source]!];
  laneOrder[target] = [...laneOrder[target]!];
  laneOrder[source]!.splice(from, 1);
  laneOrder[target]!.splice(to, 0, itemId);
  const items = options.items.map(item => item.itemId === itemId ? { ...item, effectiveResourceCd: target } : item);
  const moved = index.move(edit);
  if (!moved.ok) throw Error(moved.reason);
  return { options: { ...options, items, laneOrder }, index: moved.index };
}

function check(options: GanttLayoutOptions, index: ChangedLayout, offset: number) {
  const layout = buildPlanningBoardGanttLayout(options);
  for (const group of layout.groups) {
    const expected = group.rows[0]!.bars.map(({ item, start, end, resource }) => ({ itemId: item.itemId, start, end, resource }));
    const read = (from: number, count: number) => index.window(group.key, from, count).bars
      .map(({ itemId, start, end, resource }) => ({ itemId, start, end, resource }));
    const at = offset % Math.max(1, expected.length);
    expect(read(at, 3)).toEqual(expected.slice(at, at + 3));
    expect(read(0, 100)).toEqual(expected);
  }
}

it('matches every placed bar across consecutive edits, random windows and undo', () => {
  const steps = fc.array(fc.nat(100000), { minLength: 24, maxLength: 24 });
  fc.assert(fc.property(fc.integer(), steps, (seed, edits) => {
    const options = board(seed, seed % 4 !== 0, seed % 3 !== 0);
    let state = { options, index: create(options) };
    const history: typeof state[] = [];
    check(options, state.index, seed >>> 0);
    edits.forEach((n, step) => {
      if (step % 4 === 3) state = history.pop()!;
      else {
        history.push(state);
        const item = state.options.items[n % state.options.items.length]!;
        const source = item.effectiveResourceCd!;
        const target = resources[Math.floor(n / 48) % 3]!;
        const from = state.options.laneOrder![source]!.indexOf(item.itemId);
        const to = Math.floor(n / 144) % (state.index.size(target) + Number(source !== target));
        state = change(state.options, state.index, { source, target, from, to, itemId: item.itemId });
      }
      check(state.options, state.index, n);
    });
  }), { seed: 256, numRuns: 60 });
});

it('reads alternated positions and refuses edits needing a new alternation', () => {
  const options = board(42, false, false);
  options.alternatePartKeys = options.items.map(item => JSON.stringify(['S', item.fhincd, item.productNo, item.effectiveResourceCd]));
  const index = create(options);
  check(options, index, 6);
  expect(index.move({ source: '021', target: '021', from: 0, to: 1, itemId: options.laneOrder!['021']![0]! }))
    .toEqual({ ok: false, reason: 'alternation' });
});

it('reports unsupported inputs and mismatched slots', () => {
  const options = board(3, true, true);
  expect(buildChangedLayout({ ...options, mode: 'backward' }).ok).toBe(false);
  expect(buildChangedLayout({ ...options, arrivalFilterEnabled: true }).ok).toBe(false);
  expect(create(options).move({ source: '021', target: '022', itemId: 'unknown', from: 0, to: 0 }).ok).toBe(false);
});

it('only resolves the requested predecessor and stops when its completion is unchanged', () => {
  const options = board(24, false, false);
  options.testBars = options.testBars!.filter(bar => bar.resourceCd === '022');
  const items = options.items.flatMap((item, i) => {
    const row = { ...item, kind: 'row' as const, requiredMinutesKnown: true, requiredMinutes: 15,
      alternateRank: i + 1, processOrder: '1', effectiveResourceCd: '021' };
    return [row, { ...row, itemId: 'b' + i, processOrder: '2', effectiveResourceCd: '022' }];
  });
  options.items = items;
  options.laneOrder = {
    '021': items.filter(item => item.processOrder === '1').map(item => item.itemId),
    '022': items.filter(item => item.processOrder === '2').map(item => item.itemId)
  };
  options.laneOrder['022']!.splice(1, 0, 't1');
  const index = create(options);
  const first = index.window('022', 0, 1);
  expect(first.stats.dependencies).toBe(2);
  const later = change(options, index, { source: '021', target: '021', itemId: '47', from: 47, to: 1 });
  const reused = later.index.window('022', 0, 1);
  expect(reused.stats.dependencies).toBe(1);
  expect(reused.bars).toEqual(first.bars);
  check(later.options, later.index, 40);
  const early = change(options, index, { source: '021', target: '021', itemId: '47', from: 47, to: 0 });
  check(early.options, early.index, 0);
});

it('counts a whole chain and follows the sequential clock for fractional work', () => {
  const options = board(5, true, false);
  options.testBars = [];
  options.items = options.items.map((item, i) => ({
    ...item, kind: 'row', fhincd: 'P', productNo: 'x', processOrder: String(i + 1),
    effectiveResourceCd: '021', requiredMinutes: 12.75, requiredMinutesKnown: true
  }));
  options.laneOrder = { '021': options.items.map(item => item.itemId) };
  const index = create(options);
  expect(index.window('021', 47, 1).stats.dependencies).toBe(48);
  check(options, index, 47);
});
