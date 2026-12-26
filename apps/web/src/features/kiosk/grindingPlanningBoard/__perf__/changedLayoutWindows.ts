// Run with tsx and pass the read-only snapshot as argv[2].
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

import { isVisibleByArrival } from '../../isVisibleByArrival';
import { buildChangedLayout } from '../gantt/changedLayout';
import { buildPlanningBoardGanttLayout, planningBoardPartKey } from '../gantt/planningBoardGanttLayout';
import { sortGrindingPlanningBoardItems } from '../sortGrindingPlanningBoardItems';

import type { ChangedLayout, LayoutMove } from '../gantt/changedLayout';
import type { GanttLayoutOptions } from '../gantt/planningBoardGanttLayout';
import type { GrindingPlanningBoardItem as Item } from '@raspi-system/shared-types';

const data: { items: Item[]; registered: string[]; unchecked: string[]; seibanOrder: string[] } =
  JSON.parse(readFileSync(process.argv[2]!, 'utf8'));
const active = new Set(data.registered);
for (const id of data.unchecked) active.delete(id);
const source = '021';
const other = '022';
const base: GanttLayoutOptions = {
  items: [], mode: 'forward', view: 'resource', category: 'cutting', allocation: 'alternate', scale: 1,
  now: new Date('2026-12-26T08:00:00+09:00'), today: '2026-12-26',
  seibanOrder: data.seibanOrder, resources: [source, other], dailyHoursByResource: {}
};
let seed = 2167;
const minutes = new Map<string, number>();
const known = data.items.map(item => {
  const key = planningBoardPartKey(item);
  if (!minutes.has(key)) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    minutes.set(key, 1 + (seed >>> 8) % 60);
  }
  return { ...item, requiredMinutesKnown: true, requiredMinutes: minutes.get(key)! };
});

function median(fn: () => unknown, batch = 1) {
  const times: number[] = [];
  for (let i = -3; i < 11; i++) {
    const start = performance.now();
    for (let j = 0; j < batch; j++) fn();
    if (i >= 0) times.push((performance.now() - start) / batch);
  }
  return +times.sort((a, b) => a - b)[5]!.toFixed(5);
}

let compared = 0;
function verify(options: GanttLayoutOptions, index: ChangedLayout) {
  const groups = buildPlanningBoardGanttLayout(options).groups;
  let total = 0;
  for (const group of groups) {
    const expected = group.rows[0]!.bars;
    assert.equal(index.size(group.key), expected.length);
    for (const first of [Math.max(0, expected.length - 32), Math.floor(expected.length / 2), 0]) {
      const count = first ? 32 : expected.length;
      const { bars } = index.window(group.key, first, count);
      assert.equal(bars.length, Math.min(count, expected.length - first));
      bars.forEach((bar, i) => {
        const ref = expected[first + i]!;
        const label = group.key + '/' + (first + i);
        assert.equal(bar.itemId === ref.item.itemId, true, label + '/order');
        assert.equal(bar.resource, ref.resource, label);
        assert.equal(bar.start, ref.start, label);
        assert.equal(bar.end, ref.end, label);
      });
    }
    total += expected.length;
  }
  compared += total;
  return total;
}

function measure(name: string, index: ChangedLayout, edit: LayoutMove, options: GanttLayoutOptions) {
  const move = () => {
    const moved = index.move(edit);
    if (!moved.ok) throw Error(moved.reason);
    return moved;
  };
  const size = index.size(source);
  const first = () => move().index.window(source, 0, 32);
  const tail = () => move().index.window(source, size - 32, 32);
  const read = move().index;
  console.log({ name, size, touchedBars: move().touchedBars, nodes: move().stats.nodes, first: first().stats, tail: tail().stats,
    moveMs: median(move, 100), firstMs: median(first, 50), tailMs: median(tail, 2),
    legacyMs: median(() => buildPlanningBoardGanttLayout(options)), matched: verify(options, read) });
}

const failures: string[] = [];
let attempts = 0;
for (const filtered of [false, true]) for (const populated of [true, false]) {
  const items = (populated ? known : data.items).filter(item => !filtered || active.has(item.fseiban));
  const sorted = sortGrindingPlanningBoardItems(items, base.seibanOrder, 'resource', 'alternate')
    .filter(item => !item.isCompleted && isVisibleByArrival(item, filtered));
  const ids = (cd: string) => sorted.filter(item => (item.effectiveResourceCd ?? item.originalResourceCd) === cd).map(item => item.itemId);
  const lane = ids(source), target = ids(other);
  const options = { ...base, items, arrivalFilterEnabled: filtered, laneOrder: { [source]: lane, [other]: target } };
  const result = buildChangedLayout(options);
  attempts++;
  if (!result.ok) { failures.push(result.reason); continue; }
  const { index } = result;
  console.log({ filtered, populated, placed: verify(options, index), lane: lane.length });
  for (const dest of [source, other]) for (const from of [lane.length - 1, Math.floor(lane.length / 2), 0]) {
    const itemId = lane[from]!;
    const to = dest === other ? target.length : from === 0 ? lane.length - 1 : 0;
    const edit = { itemId, source, target: dest, from, to };
    const laneOrder = { [source]: lane.slice(), [other]: target.slice() };
    laneOrder[source]!.splice(from, 1);
    laneOrder[dest]!.splice(to, 0, itemId);
    const changed = { ...options, laneOrder, items: items.map(item =>
      item.itemId === itemId ? { ...item, effectiveResourceCd: dest } : item) };
    const moved = index.move(edit);
    attempts++;
    if (!moved.ok) { failures.push(moved.reason); continue; }
    if (populated && dest === source && from === lane.length - 1) measure('snapshot', index, edit, changed);
    else verify(changed, moved.index);
  }
}
console.log({ attempts, failures, compared });
for (const size of [2000, 20000]) {
  const items = Array.from({ length: size }, (_, i) => ({
    ...known[0]!, itemId: String(i), kind: 'row' as const, productNo: String(i), effectiveResourceCd: source,
    alternateRank: i + 1, requiredMinutes: 1 + i * 37 % 61
  }));
  const order = items.map(item => item.itemId);
  const options = { ...base, items, laneOrder: { [source]: order } };
  const result = buildChangedLayout(options);
  if (!result.ok) throw Error(result.reason);
  const itemId = order[size - 1]!;
  measure('independent', result.index, { itemId, source, target: source, from: size - 1, to: 0 },
    { ...options, laneOrder: { [source]: [itemId, ...order.slice(0, -1)] } });
}
