import {
  alternatePartSeiban, unitSetupMinutesByResource
} from '@raspi-system/shared-types';

import {
  activePlanningBoardItem, planningBoardSortKeys, resolveGrindingPlanningBoardResource
} from '../../sortGrindingPlanningBoardItems';
import { alternateMovable, alternatePartKey, laneAlternation } from '../planningBoardAlternateOrder';
import {
  canUseLaneIndex, forwardHours, forwardPlanningBoardPredecessors, forwardVisible, jstDay, markOperationSplitBars, pendingForwardBar, planningBoardPartKey
} from '../planningBoardGanttLayout';
import { sameGanttValue } from '../planningBoardGanttSharing';

import { workClock } from './clock';
import { bulk, changes, rankOf, updateLane } from './lane';
import { queries } from './queries';
import { build, counts, edit, entries, locate } from './tree';
import { reader } from './wait';

import type { Compare, Lane } from './lane';
import type { Entry, Link, Stats, Tree } from './tree';
import type { Board } from './wait';
import type { Query } from './window';
import type { SeibanGroups } from '../../planningBoardSeibanGroups';
import type { GanttBar, GanttLayoutOptions } from '../planningBoardGanttLayout';
import type { GrindingPlanningBoardBar as Bar, GrindingPlanningBoardItem as Item } from '@raspi-system/shared-types';

export type Options = GanttLayoutOptions & { activeFseibans?: ReadonlySet<string> };
type Version = Board & { groups: SeibanGroups; ids?: Tree; options: Options; setup: ReturnType<typeof unitSetupMinutesByResource> };
type Result = { bars: (Omit<GanttBar, 'alternateIndex'> & { position: number })[]; stats: Stats };
export type LaneIndex = ReturnType<typeof queries> & {
  lane(resource: string): Lane | undefined;
  source(resource: string): object | undefined;
  changedItem(resource: string): string | undefined;
  input(id: string): Bar | undefined;
  stats: Stats;
  update(options: Options, groups: SeibanGroups): LaneIndex;
  size(resource: string): number;
  position(resource: string, itemId: string): { position?: number; stats: Stats };
  slice(resource: string, offset: number, count: number): Result;
  window(resource: string, from: number, to: number): Result;
  firstStart(fseiban: string): { start?: number; stats: Stats };
};

function expose(board: Version, stats: Stats, changed = new Map<string, string>()): LaneIndex {
  const read = reader(board);
  function query(resource: string, request: Query) {
    const cost = counts();
    return { bars: read(resource, request, cost).map(({ bar, position }) => ({ ...bar, position })), stats: cost };
  }
  return {
    ...queries(board, read),
    lane: key => board.lanes.get(key),
    source: key => read.source(key, counts()),
    changedItem: key => changed.get(key),
    input: id => board.lookup(id, counts())?.item,
    stats,
    update: (options, groups) => version(options, groups, board),
    size: resource => board.lanes.get(resource)?.tree?.size ?? 0,
    position(resource, itemId) {
      const cost = counts();
      const row = board.lookup(itemId, cost);
      if (!row?.visible || row.resource !== resource) return { stats: cost };
      const rank = rankOf(board.lanes.get(resource)!, row, cost);
      return { position: read(resource, { ranks: new Set([rank]) }, cost)[0]?.position, stats: cost };
    },
    slice: (resource, offset, count) => query(resource, { offset, end: offset + count }),
    window: (resource, from, to) => query(resource, { from, to }),
    firstStart(fseiban) {
      const cost = counts(), byLane = new Map<string, Set<number>>();
      const rows = fseiban ? board.groups.get(fseiban) ?? [] :
        [...board.groups.values()].flatMap(group => group.filter(row => !row.fseiban));
      for (const item of rows) {
        const entry = board.lookup(item.itemId, cost);
        if (!entry?.visible) continue;
        const resource = entry.resource;
        if (!byLane.has(resource)) byLane.set(resource, new Set());
        byLane.get(resource)!.add(rankOf(board.lanes.get(resource)!, entry, cost));
      }
      let start: number | undefined;
      for (const [resource, ranks] of byLane) for (const { bar } of read(resource, { ranks }, cost)) {
        start = Math.min(start ?? Infinity, bar.start!);
      }
      return { start, stats: cost };
    }
  };
}

function compatible(a: Options, b: Options) {
  return a.category === b.category && !!a.arrivalFilterEnabled === !!b.arrivalFilterEnabled &&
    sameGanttValue(a.seibanOrder, b.seibanOrder) && sameGanttValue(a.activeFseibans, b.activeFseibans) &&
    (a.category !== 'all' || (sameGanttValue(a.resourceCategories, b.resourceCategories) && sameGanttValue(a.processStates, b.processStates)));
}

function indexEntries(options: Options) {
  const active = activePlanningBoardItem(options);
  const sort = planningBoardSortKeys(options.seibanOrder, options.allocation, options);
  const stored: Compare = (a, b) => a.key && b.key ? sort.compare(a.key, b.key)
    : a.key ? -1 : b.key ? 1 : a.testOrder! - b.testOrder!;
  function entry(item: Bar, testOrder?: number): Entry {
    const resource = resolveGrindingPlanningBoardResource(item, options.allocation) ?? '未設定';
    const visible = forwardVisible(item, options);
    return { item, resource, visible, movable: alternateMovable(item, resource, () => visible),
      key: item.kind === 'test' ? undefined : sort.key(item), testOrder };
  }
  function group(rows: readonly Item[]) {
    const list = rows.filter(item => !item.isCompleted && active(item)).map(item => entry(item)).sort(stored);
    const byId = new Map(list.map(row => [row.item.itemId, row]));
    const { predecessors } = forwardPlanningBoardPredecessors(list.filter(row => row.visible).map(row => row.key!.item));
    const links = new Map<string[], { link: Link; sources: string[] }>();
    for (const [id, wait] of predecessors) {
      if (!wait.length) continue;
      if (!links.has(wait)) {
        const link: Link = { previous: wait.map(prev => byId.get(prev)!), next: [] };
        for (const source of link.previous) source.signal = link;
        links.set(wait, { link, sources: [...new Set(link.previous.map(row => row.resource))] });
      }
      const row = byId.get(id)!;
      const { link, sources } = links.get(wait)!;
      link.next.push(row);
      row.wait = link;
      row.sources = sources;
    }
    const split = rows.filter(item => item.kind === 'piece' && item.opRange && item.pieceId)
      .map(item => pendingForwardBar(item, '', options.allocation));
    markOperationSplitBars(split, rows);
    for (const bar of split) {
      const row = byId.get(bar.item.itemId);
      if (row) row.split = { opSplitIndex: bar.opSplitIndex, opSplitLast: bar.opSplitLast };
    }
    return list;
  }
  return { stored, entry, group };
}

const idSlot = (ids: Tree | undefined, id: string, stats: Stats) => locate(ids, row => row.item.itemId < id, stats);
function lookupIn(ids?: Tree) {
  return (id: string, stats: Stats) => {
    const row = idSlot(ids, id, stats).entry;
    if (row?.item.itemId === id) return row;
  };
}

function version(options: Options, groups: SeibanGroups, previous?: Version): LaneIndex {
  if (!canUseLaneIndex(options)) throw new RangeError('Unsupported lane index options');
  const stats = counts(), now = jstDay(options.now!);
  const base = previous && compatible(previous.options, options) ? previous : undefined;
  const old = base?.options;
  const settingsChanged = !sameGanttValue(old?.alternatePartKeys, options.alternatePartKeys) ||
    !sameGanttValue(old?.alternateRows, options.alternateRows);
  if (base && old && groups === base.groups && !settingsChanged && old.testBars === options.testBars &&
      old.dailyHoursByResource === options.dailyHoursByResource && old.resourceMinutes === options.resourceMinutes &&
      old.runsThroughBreaks === options.runsThroughBreaks) return expose({ ...base, now, options }, stats);

  // An unchanged lane keeps this order, so it must not keep the board's items.
  const { stored, entry, group } = indexEntries({ ...options, items: [] });
  const edits = new Map<string, ReturnType<typeof changes>>();
  const change = (key: string) => {
    if (!edits.has(key)) edits.set(key, changes());
    return edits.get(key)!;
  };
  const dropped = new Set<string>(), added: Entry[] = [];
  const drop = (item: Bar) => dropped.add(item.itemId);
  const before = base?.groups ?? new Map<string, readonly Item[]>();
  const aliases = new Map<string, Set<string>>();
  function register(key: string, rows: readonly Item[]) {
    const serial = rows[0]?.fseiban.trim();
    if (serial === undefined || serial === key) return;
    if (!aliases.has(serial)) aliases.set(serial, new Set([serial]));
    aliases.get(serial)!.add(key);
  }
  function members(map: SeibanGroups, key: string) {
    const keys = aliases.get(key);
    return keys ? [...keys].flatMap(k => map.get(k) ?? []) : map.get(key) ?? [];
  }
  if (before !== groups || settingsChanged) {
    const touched = new Set<string>();
    for (const [key, rows] of before) {
      register(key, rows);
      if (rows.length && groups.get(key) !== rows) touched.add(rows[0]!.fseiban.trim());
    }
    for (const [key, rows] of groups) {
      register(key, rows);
      if (rows.length && before.get(key) !== rows) touched.add(rows[0]!.fseiban.trim());
    }
    for (const key of touched) {
      const prior = members(before, key), next = members(groups, key);
      if (!prior.length) { added.push(...group(next)); continue; }
      const was = new Set(prior), current = new Set(next), parts = new Set<string>();
      for (const item of prior) if (!current.has(item)) parts.add(planningBoardPartKey(item));
      for (const item of next) if (!was.has(item)) parts.add(planningBoardPartKey(item));
      const affected = (item: Item) => parts.has(planningBoardPartKey(item));
      const priorRows = prior.filter(affected), newRows = next.filter(affected);
      const parent = priorRows[0]?.parentItemId;
      // Siblings without op ranges have no links to refresh when one unit moves.
      const siblings = parent && [...priorRows, ...newRows].every(item =>
        item.kind === 'piece' && item.parentItemId === parent && !item.opRange);
      for (const item of priorRows) if (!siblings || !current.has(item)) drop(item);
      added.push(...group(siblings ? newRows.filter(item => !was.has(item)) : newRows));
    }
  }
  if (old?.testBars !== options.testBars) {
    old?.testBars?.forEach(drop);
    options.testBars?.forEach((item, i) => { if (!item.isCompleted && !item.deletedAt) added.push(entry(item, i)); });
  }
  let ids = base?.ids;
  const rebuild = !base || bulk(ids?.size ?? 0, dropped.size + added.length);
  const kept: Entry[] = [], removed = new Set<Entry>();
  if (rebuild) {
    for (const row of entries(ids, stats)) {
      if (dropped.has(row.item.itemId)) removed.add(row);
      else kept.push(row);
    }
  } else for (const id of dropped) {
    const row = base.lookup(id, stats);
    if (row) removed.add(row);
  }
  for (const row of removed) change(row.resource).remove.push(row);
  for (const row of added) change(row.resource).add.push(row);
  if (rebuild) {
    // Plain strings sort several times faster than rows with a comparison function.
    const byId = new Map([...kept, ...added].map(row => [row.item.itemId, row]));
    ids = build([...byId.keys()].sort().map(id => byId.get(id)!), stats);
  }
  else {
    for (const row of removed) ids = edit(ids, idSlot(ids, row.item.itemId, stats).size, undefined, stats);
    for (const row of added) ids = edit(ids, idSlot(ids, row.item.itemId, stats).size, row, stats);
  }
  const lookup = lookupIn(ids);
  const alternate = laneAlternation(options);
  const selected = new Set(options.alternatePartKeys);
  if (base && settingsChanged) {
    const prior = new Set(old?.alternatePartKeys);
    const changed = [...new Set([...prior, ...selected])].filter(key => prior.has(key) !== selected.has(key));
    const keys = new Set(changed);
    for (const seiban of new Set(changed.map(alternatePartSeiban))) {
      for (const item of members(groups, seiban)) {
        const row = lookup(item.itemId, stats);
        if (!row?.movable || removed.has(row) || !keys.has(alternatePartKey(item, row.resource))) continue;
        if (row !== base.lookup(item.itemId, stats)) continue;
        change(row.resource).remove.push(row);
        change(row.resource).add.push(row);
      }
    }
  }
  const setup = base && old?.resourceMinutes === options.resourceMinutes ? base.setup : unitSetupMinutesByResource(options.resourceMinutes);
  const lanes = new Map<string, Lane>(base?.lanes);
  for (const resource of new Set([...lanes.keys(), ...edits.keys()])) {
    const lane = lanes.get(resource), prior = lane?.machine;
    const hours = forwardHours(options, resource);
    const pauses = !options.runsThroughBreaks?.has(resource), values = setup.get(resource);
    const same = prior && prior.hours === hours && prior.pauses === pauses &&
      (prior.setup === values || ((prior.setup?.size ?? 0) === (values?.size ?? 0) &&
        [...values ?? []].every(([part, minutes]) => prior.setup?.get(part) === minutes)));
    if (same && !edits.has(resource) && (!settingsChanged || !lane?.checked.length)) continue;
    const machine = same && prior ? prior : { ...workClock(hours, pauses), resource, setup: values };
    const next = updateLane(lane, machine, edits.get(resource) ?? changes(), stored,
      alternate, settingsChanged, stats);
    if (next.raw) lanes.set(resource, next);
    else lanes.delete(resource);
  }
  // Interleaved alternate numbers can change even when no bar moved on this machine.
  if (base && !options.arrivalFilterEnabled && (removed.size || added.length)) {
    for (const [key, lane] of lanes) {
      if (!lane.checked.length || lane !== base.lanes.get(key)) continue;
      const slots = lane.stored ?? lane.raw!;
      const changes = new Map<number, number>();
      function shift(row: Entry, delta: number) {
        const at = locate(slots, other => stored(other, row) < 0, stats).size;
        if (at < slots.size) changes.set(at, (changes.get(at) ?? 0) + delta);
      }
      for (const row of removed) shift(row, -1);
      for (const row of added) shift(row, 1);
      if ([...changes.values()].some(Boolean)) lanes.set(key, { ...lane });
    }
  }
  // One changed item can rule out an equal layout before opening any off-screen lane.
  const changed = new Map<string, string>();
  if (base) for (const row of added) {
    // A regrouped row whose item is the same object cannot show a difference.
    // The saved queue shows hidden rows too.
    if ((row.visible || options.arrivalFilterEnabled) && !changed.has(row.resource) && base.lookup(row.item.itemId, stats)?.item !== row.item) {
      changed.set(row.resource, row.item.itemId);
    }
  }
  return expose({ options, groups, now, lanes, ids, lookup, stored, setup }, stats, changed);
}

export function buildLaneIndex(options: Options, groups: SeibanGroups): LaneIndex {
  return version(options, groups);
}
