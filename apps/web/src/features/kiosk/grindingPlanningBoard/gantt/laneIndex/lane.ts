import { laneHasEnteredPiece } from '@raspi-system/shared-types';

import { comparePlanningBoardBarOrder, sortMixedPlanningBoardLane } from '../../sortGrindingPlanningBoardItems';
import { alternateSlot } from '../planningBoardAlternateOrder';

import { build, edit, entries, locate, select } from './tree';

import type { Entry, Machine, Stats, Tree } from './tree';
import type { laneAlternation } from '../planningBoardAlternateOrder';

export type Compare = (a: Entry, b: Entry) => number;
type Alternate = ReturnType<typeof laneAlternation>;
export type Lane = {
  machine: Machine; stored?: Tree; raw?: Tree; tree?: Tree; first?: Entry; compare: Compare;
  checked: Entry[]; turns: ReturnType<typeof turnsFor>; upstream: Map<string, number>;
};
type Change = { remove: Entry[]; add: Entry[] };
export const changes = (): Change => ({ remove: [], add: [] });
export const bulk = (size: number, edits: number) => edits >= size || (edits > 2 && edits * 4 >= size);

function lowerBound(rows: Entry[], entry: Entry, compare: Compare) {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (compare(rows[mid]!, entry) < 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function rankOf(lane: Lane, entry: Entry, stats: Stats) {
  const slot = locate(lane.raw, other => lane.compare(other, entry) < 0, stats);
  if (!entry.movable || !lane.checked.length) return slot.visible;
  const index = lane.turns.get(entry) ?? lane.checked.length + slot.movable - lowerBound(lane.checked, entry, lane.compare);
  return select(lane.tree!, index, stats, 'movable').rank;
}

function turnsFor(checked: Entry[], resource: string, alternate: Alternate) {
  const byItem = new Map(checked.map(row => [row.item, row]));
  const items = [...byItem.keys()];
  const order = alternate?.(items, resource) ?? items;
  return Object.assign(new Map(order.map((item, i) => [byItem.get(item)!, i] as const)), { reordered: order !== items });
}

function links(map: Map<string, number>, row: Entry, delta: number) {
  for (const source of row.sources ?? []) {
    const count = (map.get(source) ?? 0) + delta;
    if (count) map.set(source, count);
    else map.delete(source);
  }
}

// Made outside updateLane: a function made there would keep the previous lane, and through it every lane before.
function mixed(stored: Compare, enteredFirst: boolean): Compare {
  return (a, b) => comparePlanningBoardBarOrder(a.item, b.item, enteredFirst) || stored(a, b);
}

export function updateLane(old: Lane | undefined, machine: Machine, change: Change, stored: Compare,
  alternate: Alternate, settingsChanged: boolean, stats: Stats): Lane {
  const { resource } = machine;
  const { remove, add } = change;
  const selected = alternate?.selected(resource);
  const chosen = (row: Entry) => !!selected?.size && !!alternateSlot(row.item, resource, selected, () => row.visible)?.checked;
  const entered = (old?.raw?.entered ?? 0) + add.filter(e => laneHasEnteredPiece([e.item])).length
    - remove.filter(e => laneHasEnteredPiece([e.item])).length;
  const tests = (old?.raw?.tests ?? 0) + add.filter(e => e.item.kind === 'test').length - remove.filter(e => e.item.kind === 'test').length;
  const compare = tests ? mixed(stored, entered > 0) : stored;
  // The first and the last test bar switch the comparison, so the old order cannot be searched with the new one.
  if (!old || machine !== old.machine || !!tests !== !!old.raw?.tests || (tests && !!entered !== !!old.raw?.entered) ||
      bulk(old.raw!.size, remove.length + add.length)) {
    const gone = new Set(remove);
    const kept = remove.length === old?.raw?.size ? [] : entries(old?.raw, stats).filter(row => !gone.has(row));
    const rows = [...kept, ...add].sort(stored);
    const first = rows[0];
    const slots = tests ? build(rows, stats) : undefined;
    if (tests) {
      const byItem = new Map(rows.map(row => [row.item, row]));
      sortMixedPlanningBoardLane([...byItem.keys()]).forEach((item, i) => { rows[i] = byItem.get(item)!; });
    }
    const raw = build(rows, stats, machine);
    const checked = rows.filter(chosen);
    const turns = turnsFor(checked, resource, alternate);
    const stream = [...turns.keys(), ...rows.filter(row => row.movable && !turns.has(row))];
    const upstream = new Map<string, number>();
    let i = 0;
    const visible = rows.filter(row => row.visible).map(row => {
      links(upstream, row, 1);
      return row.movable ? stream[i++]! : row;
    });
    // Most lanes run in stored order, where one tree serves both.
    const tree = visible.length === rows.length && visible.every((row, k) => row === rows[k]) ? raw
      : build(visible, stats, machine);
    return { raw, stored: slots, tree, first, compare, machine, checked, turns, upstream };
  }

  let { raw, tree, checked, turns, stored: slots } = old;
  const upstream = new Map(old.upstream);
  const splice = (at: number, row?: Entry) => { tree = edit(tree, at, row, stats, machine); };
  // A movable edit changes one slot and one payload, possibly at different ranks.
  // Only fixed slots between them have to cross a movable neighbour.
  function cross(from: number, to: number) {
    const step = Math.sign(to - from);
    for (let i = from; i !== to; i += step) {
      const slot = select(tree!, step > 0 ? i : i - 1, stats, 'fixed');
      splice(slot.rank);
      splice(slot.rank - step, slot.tree.first);
    }
  }
  function apply(row: Entry, insert: boolean) {
    if (tests) slots = edit(slots, locate(slots, other => stored(other, row) < 0, stats).size, insert ? row : undefined, stats);
    const slot = locate(raw, other => compare(other, row) < 0, stats);
    raw = edit(raw, slot.size, insert ? row : undefined, stats);
    links(upstream, row, insert ? 1 : -1);
    if (!row.visible) return;
    if (!row.movable || (!checked.length && !chosen(row))) {
      splice(slot.visible, insert ? row : undefined);
      return;
    }
    const at = lowerBound(checked, row, compare);
    const member = insert ? chosen(row) : checked[at] === row;
    const index = member ? checked.length - Number(!insert) : checked.length + slot.movable - at;
    const payload = index === slot.movable ? { rank: slot.visible, fixed: slot.visible - slot.movable }
      : index === (tree?.movable ?? 0) ? { rank: tree?.size ?? 0, fixed: tree?.fixed ?? 0 }
      : select(tree!, index, stats, 'movable');
    const fixed = slot.visible - slot.movable;
    splice(payload.rank, insert ? row : undefined);
    if (insert) cross(payload.fixed, fixed);
    else cross(fixed, payload.fixed);
    if (member) {
      if (checked === old!.checked) checked = checked.slice();
      if (insert) checked.splice(at, 0, row);
      else checked.splice(at, 1);
    }
  }
  for (const row of remove) apply(row, false);
  for (const row of add) apply(row, true);
  if (checked !== old.checked || settingsChanged) {
    turns = turnsFor(checked, resource, alternate);
    for (const [row, index] of turns) {
      const slot = select(tree!, index, stats, 'movable');
      if (slot.tree.first !== row) { splice(slot.rank); splice(slot.rank, row); }
    }
  }
  const first = (slots ?? raw)?.first;
  return { raw, stored: slots, tree, first, compare, machine, checked, turns, upstream };
}
