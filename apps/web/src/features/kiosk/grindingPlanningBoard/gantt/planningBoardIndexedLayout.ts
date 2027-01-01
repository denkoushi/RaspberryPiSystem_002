import { sameRows } from '../planningBoardSeibanGroups';

import { buildLaneIndex } from './laneIndex';
import { jstDay } from './planningBoardGanttLayout';
import { indexedWindows, layoutReads, shelfItemsInOrder } from './planningBoardGanttReads';
import { indexedLayouts, sameGanttValue, withAlternateIndex } from './planningBoardGanttSharing';

import type { LaneIndex, Options } from './laneIndex';
import type { GanttBar, GanttGroup, GanttLayout, GanttRow } from './planningBoardGanttLayout';
import type { LayoutReads } from './planningBoardGanttReads';
import type { SeibanGroups } from '../planningBoardSeibanGroups';

type Window = Pick<GanttRow, 'bars' | 'connectors'>;
type Answers = {
  window?: Window;
  saved?: GanttBar[];
  late?: number;
};
type Kept = { current: GanttBar; display: GanttBar };
type LaneAnswers = { bars: Map<string, Kept>; current: Answers; display: Answers; savedIds?: string[]; offset: number };
type Snapshot = Map<string, LaneAnswers>;
type IndexedLayout = { index: LaneIndex; layout: GanttLayout; snapshot: Snapshot; groups: SeibanGroups; options: Options };

// Rows of an unchanged machine outlive their layout. They read the newest one, so that no older board stays behind them.
const rowSources = new WeakMap<GanttRow[], { window: (key: string) => Window }>();

function sameInputs(previous: IndexedLayout, options: Options, groups: SeibanGroups) {
  const { items, ...settings } = options;
  const { items: prior, ...old } = previous.options;
  if (items.length !== prior.length || groups.size !== previous.groups.size || !sameGanttValue(settings, old)) return false;
  if (groups !== previous.groups) for (const [key, rows] of groups) {
    if (!sameGanttValue(previous.groups.get(key), rows)) return false;
  }
  return true;
}

export function planningBoardIndexedLayout(options: Options, groups: SeibanGroups, previous?: IndexedLayout): IndexedLayout {
  if (previous && sameInputs(previous, options, groups)) {
    if (previous.groups === groups) return previous;
    return { ...previous, options, groups, index: previous.index.update(options, groups) };
  }
  const index = previous ? previous.index.update(options, groups) : buildLaneIndex(options, groups);
  const now = jstDay(options.now!);
  const snapshot: Snapshot = new Map();
  const keys = index.resources();
  let offset = 0;
  for (const key of new Set([...keys, ...index.lanes().map(header => header.resource)])) {
    const lane = index.lane(key);
    const start = options.arrivalFilterEnabled && lane?.checked.length ? offset : 0;
    const prior = previous?.snapshot.get(key);
    const reuse = prior && prior.offset === start && previous?.layout.now === now &&
      previous.index.lane(key) === lane && previous.index.source(key) === index.source(key);
    snapshot.set(key, reuse ? prior : { bars: new Map(), current: {}, display: {}, offset: start });
    offset += index.queueSize(key);
  }
  const layout = frame(index, now, snapshot, previous?.snapshot, options.arrivalFilterEnabled ? keys : undefined);
  if (previous) {
    const old = new Map(previous.layout.groups.map(group => [group.key, group]));
    for (const group of layout.groups) {
      const before = old.get(group.key);
      if (!before || previous.snapshot.get(group.key) !== snapshot.get(group.key)) continue;
      const source = rowSources.get(before.rows);
      if (source) source.window = rowSources.get(group.rows)!.window;
      group.rows = before.rows;
    }
  }
  return { index, layout, snapshot, groups, options };
}

function indexedRows(resource: string, source: { window: (key: string) => Window }): GanttRow[] {
  return [{ key: resource, label: resource, detail: '', flagged: false,
    get bars() { return source.window(resource).bars; },
    get connectors() { return source.window(resource).connectors; }
  }];
}

// Snapshots contain values only. A getter in the snapshot would retain the previous index recursively.
function frame(index: LaneIndex, now: number, snapshot: Snapshot, prior: Snapshot | undefined, queue?: string[]) {
  const { start, end, completedOnly } = index.bounds();
  const bounds = { start, end, completedOnly };
  const today = Math.floor(now);
  function project(groups?: GanttGroup[], pane = false, shared = false): GanttLayout {
    const headers = groups?.map(({ key, label, resource, category }) => ({ key, label, resource: resource!, category })) ?? index.lanes();
    const order = headers.map(header => header.resource);
    const scope = pane ? order : undefined;
    const allowed = (key: string) => !scope || scope.includes(key);
    const queueKeys = queue?.filter(allowed);
    const version = shared ? 'display' : 'current';
    const data = (key: string) => snapshot.get(key)![version];
    function keep(bar: GanttBar, positions: Map<string, Map<number, number>>) {
      const key = bar.resource, id = bar.item.itemId;
      const lane = snapshot.get(key)!;
      let kept = lane.bars.get(id);
      if (!kept) {
        const next = bar.alternateIndex == null ? bar : withAlternateIndex(bar,
          queue ? lane.offset + bar.alternateIndex : positions.get(key)!.get(bar.alternateIndex)!);
        const before = prior?.get(key)?.bars.get(id);
        kept = before && sameGanttValue(before.current, next) ? before
          : { current: next, display: before && sameGanttValue(before.display, next, true) ? before.display : next };
        lane.bars.set(id, kept);
      }
      return kept[version];
    }
    // Bars not kept yet get their global numbers with one call per machine.
    function keepAll(bars: GanttBar[]) {
      const wanted = new Map<string, number[]>(), positions = new Map<string, Map<number, number>>();
      if (!queue) bars.forEach(bar => {
        if (bar.alternateIndex == null || snapshot.get(bar.resource)!.bars.has(bar.item.itemId)) return;
        if (!wanted.has(bar.resource)) wanted.set(bar.resource, []);
        wanted.get(bar.resource)!.push(bar.alternateIndex);
      });
      for (const [key, indexes] of wanted) positions.set(key, index.globalPositions(key, indexes.sort((a, b) => a - b)));
      return bars.map(bar => keep(bar, positions));
    }
    const keepOne = (bar: GanttBar) => keepAll([bar])[0]!;
    function markedWindow(key: string, from: number, to: number): Window {
      if (!allowed(key) || !snapshot.has(key)) return { bars: [], connectors: [] };
      const { bars, connectors } = index.markedWindow(key, from, to);
      return { bars: keepAll(bars), connectors };
    }
    function window(key: string): Window {
      if (!allowed(key) || !snapshot.has(key)) return { bars: [], connectors: [] };
      const lane = data(key);
      if (!lane.window) {
        const result = shared ? currentWindow(key) : markedWindow(key, start, Infinity);
        const next = shared ? { bars: keepAll(result.bars), connectors: result.connectors } : result;
        const old = prior?.get(key);
        const before = old?.[version].window ?? old?.current.window;
        lane.window = before && sameRows(before.bars, next.bars) && sameGanttValue(before.connectors, next.connectors) ? before : next;
        if (!shared && lane.window.bars.every(bar => snapshot.get(key)!.bars.get(bar.item.itemId)?.display === bar)) {
          snapshot.get(key)!.display.window = lane.window;
        }
      }
      return lane.window;
    }
    function saved(key: string): GanttBar[] {
      if (shared) return currentSaved(key);
      return data(key).saved ??= keepAll(index.savedQueue(key));
    }
    const savedIds = (key: string) => snapshot.get(key)!.savedIds ??= index.savedIds(key);
    function late(key: string) {
      const lane = snapshot.get(key);
      return allowed(key) && lane ? (lane.current.late ??= index.lateCount(key).count) : 0;
    }
    const starts = new Map<string, ReturnType<LayoutReads['seibanStarts']>>();
    let items: ReturnType<LayoutReads['shelfItems']> | undefined;
    const reads: LayoutReads = {
      lanes: () => headers,
      bounds: () => bounds,
      lastEnd: key => ({ end: allowed(key) ? index.lastEnd(key).end : undefined }),
      lateCount: key => ({ count: key === undefined ? order.reduce((n, k) => n + late(k), 0) : late(key) }),
      nextLate(key, after) {
        const result = allowed(key) ? index.nextLate(key, after) : undefined;
        return { bar: result?.bar && keepOne(result.bar), position: result?.position };
      },
      markedWindow,
      queueSize: key => allowed(key) ? index.queueSize(key) : 0,
      queuePosition: (key, id) => ({ position: allowed(key) ? index.queuePosition(key, id).position : undefined }),
      queueSlice(key, offset, count) {
        const entries = allowed(key) ? index.queueSlice(key, offset, count).entries : [];
        const bars = keepAll(entries.map(entry => entry.bar));
        return { entries: entries.map(({ position }, i) => ({ bar: bars[i]!, position })) };
      },
      item(id) {
        const bar = index.item(id, scope).bar;
        return { bar: bar && keepOne(bar) };
      },
      seiban(key) {
        const { bars, forwardQueue } = index.seiban(key, order, scope);
        return { bars: keepAll(bars), forwardQueue: forwardQueue && keepAll(forwardQueue) };
      },
      seibanStarts(resource) {
        const key = resource ?? '';
        if (!starts.has(key)) starts.set(key, { starts: index.seibanStarts(resource, order).starts });
        return starts.get(key)!;
      },
      compare: (a, b) => index.compare(a, b, order),
      shelfItems: () => items ??= shelfItemsInOrder(order, key => window(key).bars, queueKeys?.flatMap(saved))
    };
    let forwardQueue: GanttBar[] | undefined, lateCount: number | undefined;
    const layout: GanttLayout = {
      ...bounds, now, today, mode: 'forward', overlapCount: 0,
      groups: headers.map(header => {
        const { resource } = header, source = { window };
        const rows = indexedRows(resource, source);
        rowSources.set(rows, source);
        return { ...header, rows };
      }),
      get lateCount() { return lateCount ??= reads.lateCount().count; },
      get forwardQueue() { return queueKeys && (forwardQueue ??= queueKeys.flatMap(saved)); }
    };
    layoutReads.set(layout, reads);
    indexedWindows.set(reads, window);
    indexedLayouts.set(layout, { index, window, saved, savedIds, queueKeys, token: key => snapshot.get(key),
      project: (next, single, display) => project(next, pane || single, shared || display) });
    return layout;
  }
  const layout = project();
  const { window: currentWindow, saved: currentSaved } = indexedLayouts.get(layout)!;
  return layout;
}
