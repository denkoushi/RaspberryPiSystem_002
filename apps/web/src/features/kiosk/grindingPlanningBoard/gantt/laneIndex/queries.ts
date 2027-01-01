import { planningBoardSeibanRows } from '../../planningBoardSeibanGroups';
import { planningBoardResourceMatches } from '../../planningBoardTwoMachine';
import { sortPlanningBoardResources } from '../../sortGrindingPlanningBoardItems';
import { forwardCompletedOnly, forwardLayoutEnd, pendingForwardBar, planningBoardLaneHeader } from '../planningBoardGanttLayout';
import { shelfItemsInOrder } from '../planningBoardGanttReads';
import { withAlternateIndex } from '../planningBoardGanttSharing';
import { mergeSeibanStarts, planningBoardSeibanStarts } from '../usePlanningBoardSeibanShelf';

import { column } from './columns';
import { rankOf } from './lane';
import { countBefore, counts, entries, locate, select } from './tree';

import type { Options } from './index';
import type { Entry } from './tree';
import type { Board, reader } from './wait';
import type { IndexedBar } from './window';
import type { SeibanGroups } from '../../planningBoardSeibanGroups';
import type { GanttBar } from '../planningBoardGanttLayout';
import type { PlanningBoardSeibanStarts } from '../usePlanningBoardSeibanShelf';

// Kept by the source of the bars, so a lane with waits is kept while no lane joined to it changes.
// Joined lanes share one source, so each lane has its own answers under it.
type Saved = { now: number; bounds?: { start: number; end: number }; starts?: PlanningBoardSeibanStarts };
const savedBySource = new WeakMap<object, Map<string, Saved>>();

export function queries(board: Board & { options: Options; groups: SeibanGroups }, read: ReturnType<typeof reader>) {
  const { options, lanes, now } = board;
  const columns = new Map<string, ReturnType<typeof column>>();
  const rows = planningBoardSeibanRows(board.groups);
  const counters = () => ({ ...counts(), bars: 0 });
  let stats = counters();
  function measure<T>(query: () => T) {
    stats = counters();
    return { ...query(), stats };
  }
  function get(resource: string) {
    if (!columns.has(resource)) columns.set(resource, column(lanes.get(resource)!, read, () => stats));
    return columns.get(resource)!;
  }
  const rawSlot = (entry: Entry) => {
    const lane = lanes.get(entry.resource)!;
    return locate(lane.raw, row => lane.compare(row, entry) < 0, stats);
  };
  const visibleSlot = (resource: string, at: number) => {
    const raw = lanes.get(resource)!.raw!;
    return raw.visible === raw.size ? at : select(raw, at, stats, 'visible').rank;
  };
  function original({ bar, position }: IndexedBar) {
    return visibleSlot(bar.resource, get(bar.resource).originalIndex(position));
  }
  function show(indexed: IndexedBar): GanttBar {
    const { bar, position } = indexed;
    if (!get(bar.resource).alternate) return bar;
    return withAlternateIndex(bar, options.arrivalFilterEnabled ? original(indexed) : position);
  }
  function pending(entry: Entry, position: number) {
    stats.bars++;
    const bar = { ...pendingForwardBar(entry.item, entry.resource, 'alternate'), ...entry.split };
    if (get(entry.resource).alternate) bar.alternateIndex = position;
    return bar;
  }
  function placed(entry: Entry) {
    const rank = rankOf(lanes.get(entry.resource)!, entry, stats);
    stats.bars++;
    const position = read(entry.resource, { ranks: new Set([rank]) }, stats)[0]!.position;
    return get(entry.resource).marked.find(position);
  }
  function last(resource: string) {
    const size = lanes.get(resource)?.tree?.size;
    if (size) stats.bars++;
    return size ? read(resource, { offset: size - 1, end: size }, stats)[0]!.bar.end! : undefined;
  }
  function savedFor(key: string) {
    const source = read.source(key, stats)!;
    if (!savedBySource.has(source)) savedBySource.set(source, new Map());
    const lanesOfSource = savedBySource.get(source)!;
    let saved = lanesOfSource.get(key);
    if (saved?.now !== now) lanesOfSource.set(key, saved = { now });
    return saved;
  }
  const laneStarts = (key: string) => savedFor(key).starts ??= planningBoardSeibanStarts(get(key).starts());
  let ordered: string[] | undefined;
  function resources() {
    return ordered ??= [...lanes.values()].sort((a, b) => board.stored(a.first!, b.first!)).map(lane => lane.machine.resource);
  }
  function displayed(keys: string[]) {
    return sortPlanningBoardResources([...new Set([...options.resources, ...keys])], options.category, options.resourceCategories);
  }
  let headers: ReturnType<typeof planningBoardLaneHeader>[] | undefined;
  function laneHeaders() {
    if (headers) return headers;
    const listed = new Set(options.resources);
    const extra: Entry[] = [];
    for (const [key, lane] of lanes) if (lane.tree && !listed.has(key)) {
      const stored = lane.stored ?? lane.raw!;
      extra.push(select(stored, 0, stats, 'visible').tree.first);
    }
    return headers = displayed(extra.sort(board.stored).map(row => row.resource)).map(key => planningBoardLaneHeader(key, options));
  }
  let names: string[] | undefined;
  const displayedKeys = () => names ??= laneHeaders().map(lane => lane.resource);
  function position(bar: GanttBar, order: string[]) {
    const entry = board.lookup(bar.item.itemId, stats);
    if (!entry?.visible) return NaN;
    let offset = 0;
    for (const key of order) {
      if (key === entry.resource) return offset + placed(entry).index;
      offset += lanes.get(key)?.tree?.size ?? 0;
    }
    return NaN;
  }
  // The saved queue uses starts before missing-hours marks move. The popover sorts after the move.
  function savedOrder<T>(key: string, shown: (row: Entry, position: number) => T, hidden: (row: Entry, index: number) => T): T[] {
    const raw = lanes.get(key)?.raw;
    if (!raw || !options.arrivalFilterEnabled) return [];
    const visible = raw.visible ? get(key).savedRows().map(({ row, position }) => shown(row, position)) : [];
    if (raw.visible === raw.size) return visible;
    let next = 0;
    return entries(raw, stats).map((row, i) => row.visible ? visible[next++]! : hidden(row, i));
  }
  function savedQueue(key: string): GanttBar[] {
    if (options.arrivalFilterEnabled && lanes.get(key)?.raw?.visible) get(key).fill();
    return savedOrder(key, (_, position) => show(get(key).marked.find(position).bar), pending);
  }
  const savedIds = (key: string) => savedOrder(key, row => row.item.itemId, row => row.item.itemId);
  const result = {
    resources, savedQueue, savedIds,
    // Indexes ascend, so the rows do too and each other lane is walked once for all of them.
    globalPositions(resource: string, indexes: number[]) {
      const lane = lanes.get(resource)!;
      const slots = lane.stored ?? lane.raw!;
      const picked = indexes.map(index => select(slots, index, stats).tree.first);
      const positions = indexes.slice();
      for (const other of lanes.values()) if (other !== lane) {
        countBefore(other.stored ?? other.raw, picked, (row, entry) => board.stored(row, entry) < 0, positions, stats);
      }
      return new Map(indexes.map((index, i) => [index, positions[i]!]));
    },
    lanes: laneHeaders,
    compare: (a: GanttBar, b: GanttBar, order = displayedKeys()) => position(a, order) - position(b, order),
    shelfItems: (): ReturnType<typeof shelfItemsInOrder> => shelfItemsInOrder(displayedKeys(),
      key => result.markedWindow(key, -Infinity, Infinity).bars, options.arrivalFilterEnabled ? resources().flatMap(savedQueue) : undefined),
    bounds: () => measure(() => {
      const today = Math.floor(now);
      let start = today, lastEnd = -Infinity;
      for (const [key, lane] of lanes) if (lane.tree) {
        const saved = savedFor(key);
        let edges = saved.bounds;
        if (!edges) {
          stats.bars++;
          edges = saved.bounds = { start: Math.floor(read(key, { offset: 0, end: 1 }, stats)[0]!.bar.start!), end: last(key)! };
        }
        start = Math.min(start, edges.start);
        lastEnd = Math.max(lastEnd, edges.end);
      }
      return { start, end: forwardLayoutEnd(today, options.scale, lastEnd), completedOnly: forwardCompletedOnly(options, lanes.size) };
    }),
    lastEnd: (resource: string) => measure(() => {
      const col = lanes.has(resource) && get(resource);
      return { end: col ? col.lastEnd() : undefined };
    }),
    lateCount: (resource?: string) => measure(() => {
      let count = 0;
      for (const key of resource === undefined ? lanes.keys() : [resource]) if (lanes.has(key)) count += get(key).lateCount();
      return { count };
    }),
    nextLate: (resource: string, after = -1) => measure(() => {
      const next = lanes.has(resource) && get(resource).nextLate(after);
      return { bar: next ? show(next.bar) : undefined, position: next ? next.position : undefined };
    }),
    markedWindow: (resource: string, from: number, to: number) => measure(() => {
      if (!lanes.has(resource) || from >= to) return { bars: [] as GanttBar[], connectors: [] };
      const { bars, connectors } = get(resource).window(from, to);
      return { bars: bars.map(show), connectors };
    }),
    queueSize: (resource: string) => lanes.get(resource)?.raw?.size ?? 0,
    queuePosition: (resource: string, id: string) => measure(() => {
      const entry = board.lookup(id, stats);
      const position = entry?.resource !== resource ? undefined : 1 + (!entry.visible ? rawSlot(entry).size :
        visibleSlot(resource, get(resource).scheduled().find(placed(entry).bar.position).index));
      return { position };
    }),
    queueSlice: (resource: string, offset: number, count: number) => measure(() => {
      const raw = lanes.get(resource)?.raw;
      const entries: { bar: GanttBar; position: number }[] = [];
      if (raw && offset >= 0) for (let i = offset; i < Math.min(raw.size, offset + count); i++) {
        const entry = select(raw, i, stats).tree.first;
        const bar = entry.visible ? show(get(resource).scheduled().at(raw.visible === raw.size ? i : rawSlot(entry).visible)) : pending(entry, i);
        entries.push({ bar, position: i + 1 });
      }
      return { entries };
    }),
    item: (id: string, scope?: readonly string[]) => measure(() => {
      const entry = board.lookup(id, stats);
      return { bar: !entry || (scope && !scope.includes(entry.resource)) ? undefined : entry.visible ? show(placed(entry).bar) : pending(entry, rawSlot(entry).size) };
    }),
    seiban: (key: string, order = displayedKeys(), scope?: readonly string[]) => measure(() => {
      const keys = resources();
      const visible: { bar: GanttBar; index: number }[] = [], saved: { bar: GanttBar; index: number }[] = [];
      for (const item of rows(key)) {
        const entry = board.lookup(item.itemId, stats);
        if (!entry || (scope && !scope.includes(entry.resource))) continue;
        if (entry.visible) {
          const found = placed(entry), bar = show(found.bar);
          visible.push({ bar, index: found.index });
          if (options.arrivalFilterEnabled) saved.push({ bar, index: original(found.bar) });
        } else {
          const index = rawSlot(entry).size;
          saved.push({ bar: pending(entry, index), index });
        }
      }
      const sorted = (list: typeof visible, names: string[]) => list.sort((a, b) =>
        names.indexOf(a.bar.resource) - names.indexOf(b.bar.resource) || a.index - b.index).map(value => value.bar);
      return { bars: sorted(visible, order), forwardQueue: options.arrivalFilterEnabled ? sorted(saved, keys) : undefined };
    }),
    seibanStarts: (resource?: string | null, order = displayedKeys()) => measure((): { starts: PlanningBoardSeibanStarts } => {
      const keys = order.filter(key =>
        lanes.has(key) && (!resource || key === resource || planningBoardResourceMatches(resource, key)));
      return { starts: mergeSeibanStarts(keys.map(laneStarts)) };
    })
  };
  return result;
}
