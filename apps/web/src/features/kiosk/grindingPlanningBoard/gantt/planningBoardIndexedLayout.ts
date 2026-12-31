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
  bars: Map<string, GanttBar>;
  window?: Window;
  saved?: GanttBar[];
  late?: number;
};
type LaneAnswers = { current: Answers; display: Answers; offset: number };
type Snapshot = Map<string, LaneAnswers>;
type IndexedLayout = { index: LaneIndex; layout: GanttLayout; snapshot: Snapshot; groups: SeibanGroups; options: Options };

// Rows of an unchanged machine outlive their layout. They read the newest one, so that no older board stays behind them.
const rowSources = new WeakMap<GanttRow[], { window: (key: string) => Window }>();

function answers(): Answers {
  return { bars: new Map() };
}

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
      previous.index.lane(key) === lane && !lane?.tree?.waits;
    snapshot.set(key, reuse ? prior : { current: answers(), display: answers(), offset: start });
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
    function keep(bar: GanttBar) {
      const key = bar.resource, id = bar.item.itemId;
      const lane = snapshot.get(key)!;
      const cached = lane[version].bars.get(id);
      if (cached) return cached;
      let current = lane.current.bars.get(id);
      if (!current) {
        const next = bar.alternateIndex == null ? bar : withAlternateIndex(bar,
          queue ? lane.offset + bar.alternateIndex : index.globalPosition(key, bar.alternateIndex));
        const old = prior?.get(key);
        const before = old?.current.bars.get(id);
        current = before && sameGanttValue(before, next) ? before : next;
        lane.current.bars.set(id, current);
        const shown = old?.display.bars.get(id) ?? before;
        lane.display.bars.set(id, shown && sameGanttValue(shown, current, true) ? shown : current);
      }
      return lane[version].bars.get(id)!;
    }
    function markedWindow(key: string, from: number, to: number): Window {
      if (!allowed(key) || !snapshot.has(key)) return { bars: [], connectors: [] };
      const { bars, connectors } = index.markedWindow(key, from, to);
      return { bars: bars.map(keep), connectors };
    }
    function window(key: string): Window {
      if (!allowed(key) || !snapshot.has(key)) return { bars: [], connectors: [] };
      const lane = data(key);
      if (!lane.window) {
        const result = shared ? currentWindow(key) : markedWindow(key, start, Infinity);
        const next = shared ? { bars: result.bars.map(keep), connectors: result.connectors } : result;
        const old = prior?.get(key);
        const before = old?.[version].window ?? old?.current.window;
        lane.window = before && sameRows(before.bars, next.bars) && sameGanttValue(before.connectors, next.connectors) ? before : next;
        if (!shared && lane.window.bars.every(bar => snapshot.get(key)!.display.bars.get(bar.item.itemId) === bar)) {
          snapshot.get(key)!.display.window = lane.window;
        }
      }
      return lane.window;
    }
    function saved(key: string): GanttBar[] {
      if (shared) return currentSaved(key);
      return data(key).saved ??= index.savedQueue(key).map(keep);
    }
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
        return { bar: result?.bar && keep(result.bar), position: result?.position };
      },
      markedWindow,
      queueSize: key => allowed(key) ? index.queueSize(key) : 0,
      queuePosition: (key, id) => ({ position: allowed(key) ? index.queuePosition(key, id).position : undefined }),
      queueSlice: (key, offset, count) => ({ entries: allowed(key) ? index.queueSlice(key, offset, count).entries
        .map(({ bar, position }) => ({ bar: keep(bar), position })) : [] }),
      item(id) {
        const bar = index.item(id, scope).bar;
        return { bar: bar && keep(bar) };
      },
      seiban(key) {
        const { bars, forwardQueue } = index.seiban(key, order, scope);
        return { bars: bars.map(keep), forwardQueue: forwardQueue?.map(keep) };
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
    indexedLayouts.set(layout, { index, window, saved, queueKeys, token: key => snapshot.get(key),
      project: (next, single, display) => project(next, pane || single, shared || display) });
    return layout;
  }
  const layout = project();
  const { window: currentWindow, saved: currentSaved } = indexedLayouts.get(layout)!;
  return layout;
}
