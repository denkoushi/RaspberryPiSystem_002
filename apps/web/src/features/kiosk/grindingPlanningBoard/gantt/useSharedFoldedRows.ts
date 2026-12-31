import { useLayoutEffect, useMemo, useRef } from 'react';

import { dragCandidate } from './planningBoardForwardDrop';
import { connectorInWindow, laneItem, laneWindow, type GanttReads, type LayoutReads } from './planningBoardGanttReads';
import { sameGanttValue } from './planningBoardGanttSharing';
import { matchesSeiban } from './planningBoardSeibanShelfData';
import { canIndexFoldedBars, clipSingleResourceBar, foldedBarBounds, foldedBarStart, foldedSourceBar, unknownBarSpan, foldSingleResourceConnectors, foldSingleResourceRows, type SingleResourceWindow } from './planningBoardSingleResourceWindows';

import type { GanttBar, GanttGroup, GanttRow } from './planningBoardGanttLayout';
import type { SingleRowTicks } from './planningBoardSingleResourceTicks';

type Ticks = SingleRowTicks[] | ((index: number) => SingleRowTicks);
type Display = { window: SingleResourceWindow; readonly ticks: SingleRowTicks; readonly built?: SingleRowTicks };
export type FoldedRow = {
  source: GanttRow; members: GanttRow; readonly row: GanttRow; display: Display;
  clipWindow?: SingleResourceWindow;
};

const clipped = new WeakMap<GanttRow, GanttRow>();
const linkBars = new WeakMap<SingleResourceWindow, WeakMap<GanttBar, GanttBar>>();

// Known-duration bars do not depend on pixel width. Links need individual bars even far off screen.
// A lane clips its unknown bars when it splits them into rows.
export function foldedLinkBar(bar: GanttBar, window: SingleResourceWindow, dayWidth: number) {
  if (bar.unknown) return bar;
  let cache = linkBars.get(window);
  if (!cache) linkBars.set(window, cache = new WeakMap());
  let result = cache.get(bar);
  if (!result) cache.set(bar, result = clipSingleResourceBar(bar, window, dayWidth)!);
  return result;
}

function rowDisplay(window: SingleResourceWindow, ticks: Ticks, index: number): Display {
  let built: SingleRowTicks | undefined;
  return { window, get built() { return built; }, get ticks() { return built ??= typeof ticks === 'function' ? ticks(index) : ticks[index]!; } };
}

export function readFoldedRow(members: GanttRow, window: SingleResourceWindow, dayWidth: number) {
  let row = clipped.get(members);
  if (!row) {
    row = { ...members, bars: members.bars.map(bar => foldedLinkBar(bar, window, dayWidth)),
      connectors: foldSingleResourceConnectors(members, window) };
    clipped.set(members, row);
  }
  return row;
}

function indexedRow(source: GanttRow, members: GanttRow, display: Display, dayWidth: number): FoldedRow {
  const clipWindow = display.window;
  return { source, members, display, clipWindow, get row() { return readFoldedRow(members, clipWindow, dayWidth); } };
}

/** The previous row when nothing changed; otherwise the new row, keeping the previous bar objects whose content is unchanged. */
function shareRow(before: GanttRow | undefined, row: GanttRow): GanttRow {
  if (!before) return row;
  const shared = { ...row, bars: shareById(before.bars, row.bars, bar => bar.item.itemId) };
  return sameGanttValue(before, shared) ? before : shared;
}

function shareById<T>(before: T[], next: T[], id: (value: T) => string) {
  const earlier = new Map(before.map(value => [id(value), value]));
  return next.map(value => { const old = earlier.get(id(value)); return old && sameGanttValue(old, value) ? old : value; });
}

export function useSharedLabels<T extends { bar: GanttBar } | { marks: GanttBar[] }>(machine: MachineLane | undefined, next: T[]) {
  const previous = useRef<T[]>([]);
  const shared = useMemo(() => machine && previous.current.length ? shareById(previous.current, next,
    label => ('bar' in label ? label.bar : label.marks[0]!).item.itemId) : next, [machine, next]);
  useLayoutEffect(() => { previous.current = shared; }, [shared]);
  return shared;
}

const keepMembers = (before: GanttRow | undefined, next: GanttRow) =>
  before && before.label === next.label && before.detail === next.detail && before.flagged === next.flagged &&
    sameGanttValue(before.bars, next.bars) && sameGanttValue(before.connectors, next.connectors) ? before : next;
const overlapping = (row: Pick<GanttRow, 'connectors'>, window: SingleResourceWindow) =>
  row.connectors.length ? row.connectors.filter(link => connectorInWindow(link, window.start, window.end)) : row.connectors;

/** Keep only the current window's members, never a closure over the previous board. */
function windowMembers(source: GanttRow, window: SingleResourceWindow, key: string, before?: GanttRow): GanttRow {
  const { first, limit } = foldedBarBounds(source.bars, window);
  let bars: GanttRow['bars'] | undefined;
  let count = 0;
  for (let i = first; i < limit; i++) {
    const bar = source.bars[i]!;
    if (bar === before?.bars[count] || foldedBarStart(bar, window) !== undefined) {
      if (!bars && bar !== before?.bars[count]) bars = before?.bars.slice(0, count) ?? [];
      bars?.push(bar);
      count++;
    }
  }
  bars ??= count === before?.bars.length ? before.bars : before?.bars.slice(0, count) ?? [];
  return keepMembers(before, { ...source, key, bars, connectors: overlapping(source, window) });
}

const foldedKey = (source: string, window: SingleResourceWindow) => `${source}:single:${window.key}`;

export const foldedMemberStart = (bar: GanttBar, window: SingleResourceWindow) =>
  bar.unknown ? bar.start : foldedBarStart(bar, window);

type Bucket = { bars: GanttBar[]; links: string[]; connectors: GanttRow['connectors'] };
const partitions = new WeakMap<GanttBar[], { windows: SingleResourceWindow[]; dayWidth: number; buckets: Bucket[] }>();

export function foldedLane(reads: GanttReads, resource: string, windows: SingleResourceWindow[], dayWidth: number, sourceKey = resource) {
  const first = windows[0]?.start ?? -Infinity;
  const span = unknownBarSpan(dayWidth);
  const key = (index: number) => foldedKey(sourceKey, windows[index]!);
  function visible(bar: GanttBar, window: SingleResourceWindow) {
    return bar.unknown ? clipSingleResourceBar(bar, window, dayWidth) : foldedBarStart(bar, window) !== undefined ? bar : null;
  }
  function visit(source: GanttBar, add: (index: number, member: GanttBar) => void) {
    const bar = foldedSourceBar(source, first);
    const end = bar.unknown ? bar.start! + span : bar.end!;
    let lo = 0, hi = windows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (windows[mid]!.end <= bar.start!) lo = mid + 1;
      else hi = mid;
    }
    for (; lo < windows.length && windows[lo]!.start < end; lo++) {
      const member = visible(bar, windows[lo]!);
      if (member) add(lo, member);
    }
  }
  const items = new Map<string, { bar: GanttBar | undefined; indices: number[] }>();
  function item(id: string) {
    const cached = items.get(id);
    if (cached) return cached;
    const bar = reads.item(id).bar;
    const indices: number[] = [];
    if (bar && !bar.arrivalPending && bar.resource === resource) visit(bar, index => indices.push(index));
    const result = { bar, indices };
    items.set(id, result);
    return result;
  }
  function partition() {
    const source = laneWindow(reads, resource);
    const cached = partitions.get(source.bars);
    if (cached?.windows === windows && cached.dayWidth === dayWidth) return cached.buckets;
    const buckets = windows.map(window => ({ bars: [] as GanttBar[], links: [] as string[], connectors: overlapping(source, window) }));
    for (const bar of source.bars) {
      let initial = true;
      visit(bar, (index, member) => {
        const bucket = buckets[index]!;
        bucket.bars.push(member);
        if (initial && (!bucket.links.length || bar.item.kind === 'piece')) bucket.links.push(bar.item.itemId);
        initial = false;
      });
    }
    partitions.set(source.bars, { windows, dayWidth, buckets });
    return buckets;
  }
  let buckets: ReturnType<typeof partition> | undefined;
  return { key, item, get buckets() { return buckets ??= partition(); },
    location(bar: GanttBar, index: number) {
      const window = windows[index]!;
      const clippedBar = bar.unknown ? clipSingleResourceBar(foldedSourceBar(bar, first), window, dayWidth)! : foldedLinkBar(bar, window, dayWidth);
      return { bar: clippedBar, start: window.start, rowKey: key(index) };
    }
  };
}

const machineCache = new WeakMap<GanttBar[], { positions: Map<string, number>; links: string[] }>();
export function machineMembers(bars: GanttBar[]) {
  const cached = machineCache.get(bars);
  if (cached) return cached;
  const positions = new Map<string, number>(), links: string[] = [];
  bars.forEach(({ item }, index) => {
    positions.set(item.itemId, index);
    if (!index || item.kind === 'piece') links.push(item.itemId);
  });
  machineCache.set(bars, { positions, links });
  return { positions, links };
}

export type MachineLane = { resource: string; row: GanttRow; reads: LayoutReads };

export function useMachineRows(groups: GanttGroup[], reads?: LayoutReads) {
  const previous = useRef(new Map<string, MachineLane>());
  const result = useMemo(() => {
    if (!reads) return;
    const lanes = new Map<string, MachineLane>();
    const rendered = groups.map(group => {
      const resource = group.resource!;
      const rows = group.rows.map(({ key, label, detail, flagged }) => {
        const old = previous.current.get(resource);
        const before = old?.row.key === key ? old.row : undefined;
        // Tags can merge back across the entire lane. Chips and links share these same members.
        const window = laneWindow(reads, resource);
        const members = keepMembers(before, { key, label, detail, flagged, ...window });
        const row = before === members ? before : shareRow(before, members);
        lanes.set(resource, old?.row === row ? old : { resource, row, reads });
        return row;
      });
      return { ...group, rows };
    });
    const locate = (id: string) => {
      const bar = laneItem(reads, id);
      const rowKey = bar && lanes.get(bar.resource)?.row.key;
      return bar && rowKey !== undefined ? { bar, rowKey, start: reads.bounds().start } : undefined;
    };
    const focusedKeys = (seiban: string) => new Set(reads.seiban(seiban).bars.flatMap(bar => {
      const lane = lanes.get(bar.resource);
      return lane && matchesSeiban(bar, seiban) ? [lane.row.key] : [];
    }));
    return { groups: rendered, lanes, locate, keyFor: (id: string) => locate(id)?.rowKey, focusedKeys, reads };
  }, [groups, reads]);
  useLayoutEffect(() => {
    previous.current = result?.lanes ?? new Map();
    // Release the previous board even when a memoized lane keeps its identity.
    if (result) for (const lane of result.lanes.values()) lane.reads = result.reads;
  }, [result]);
  return result;
}

export type MachineRows = ReturnType<typeof useMachineRows>;
export function foldedDragLane(resource: string, folded: FoldedRow) {
  const { start, end } = folded.display.window;
  let bars: GanttBar[] | undefined;
  return { resource, rowKey: folded.members.key, start, end,
    get bars() { return bars ??= folded.row.bars.filter(dragCandidate); } };
}

export function foldedSelections(lane: FoldedLane, selected: ReadonlySet<string>) {
  return selections(selected, id => lane.item(id).indices.map(lane.key));
}

function selections(selected: ReadonlySet<string>, keys: (id: string) => (string | undefined)[]) {
  const sets = new Map<string, Set<string>>();
  for (const id of selected) for (const key of keys(id)) {
    if (key === undefined) continue;
    if (!sets.has(key)) sets.set(key, new Set());
    sets.get(key)!.add(id);
  }
  return sets;
}

export function useRowSelections(renderedGroups: readonly GanttGroup[], selectedItemIds: ReadonlySet<string>, lane?: FoldedLane, machines?: MachineRows) {
  const previousRowSelections = useRef(new Map<string, ReadonlySet<string>>());
  const rowSelections = useMemo(() => {
    const result = new Map<string, ReadonlySet<string>>();
    if (!selectedItemIds.size) return result;
    const keep = (key: string, next: Set<string>) => {
      const previous = previousRowSelections.current.get(key);
      result.set(key, previous && next.size === previous.size && [...next].every(id => previous.has(id)) ? previous : next);
    };
    if (machines) {
      for (const [key, next] of selections(selectedItemIds, id => [machines.keyFor(id)])) keep(key, next);
    } else if (lane) {
      for (const [key, next] of foldedSelections(lane, selectedItemIds)) keep(key, next);
    } else for (const group of renderedGroups) for (const row of group.rows) {
      let next: Set<string> | undefined;
      for (const { item } of row.bars) if (selectedItemIds.has(item.itemId)) (next ??= new Set()).add(item.itemId);
      if (next) keep(row.key, next);
    }
    return result;
  }, [renderedGroups, selectedItemIds, lane, machines]);
  useLayoutEffect(() => { previousRowSelections.current = rowSelections; }, [rowSelections]);
  return rowSelections;
}

export function mountedFoldedRows(rows: ReadonlyMap<string, FoldedRow>, nearby: ReadonlySet<string> | null, lane?: FoldedLane) {
  const keys = new Set(nearby ?? Array.from(rows.keys()).slice(0, 6));
  const ids = new Set<string>();
  for (const key of keys) {
    const entry = rows.get(key);
    if (entry) for (const bar of entry.members.bars) ids.add(bar.item.itemId);
  }
  if (lane) for (const id of ids) for (const index of lane.item(id).indices) keys.add(lane.key(index));
  else for (const [key, entry] of rows) if (!keys.has(key) && entry.members.bars.some(bar => ids.has(bar.item.itemId))) keys.add(key);
  return keys;
}

export type FoldedLane = ReturnType<typeof foldedLane>;

export function useSharedFoldedRows(rows: readonly GanttRow[] | undefined, windows: SingleResourceWindow[], ticks: Ticks, dayWidth: number, lane?: FoldedLane) {
  const previous = useRef<{ entries: Map<string, FoldedRow>; ticks: Ticks; dayWidth: number; lane?: FoldedLane } | null>(null);
  const folded = useMemo(() => {
    const last = previous.current;
    const entries = new Map<string, FoldedRow>();
    for (const source of rows ?? []) {
      const full = lane || canIndexFoldedBars(source.bars) ? null : foldSingleResourceRows(source, windows, dayWidth);
      windows.forEach((window, index) => {
        const key = foldedKey(source.key, window);
        const old = last?.entries.get(key);
        const before = old && last?.dayWidth === dayWidth && sameGanttValue(old.display.window, window) ? old : undefined;
        let display = before?.display;
        if (!display || last?.ticks !== ticks) {
          const next = rowDisplay(window, ticks, index);
          // A drawn row keeps its display when a later end day leaves its own ticks as they were.
          if (!display?.built || !sameGanttValue(display.built, next.ticks)) display = next;
        }
        if (before?.source === source && display === before.display && last?.lane === lane) {
          entries.set(key, before);
          return;
        }
        if (full) {
          const row = shareRow(before?.clipWindow ? clipped.get(before.members) : before?.row, full[index]!);
          entries.set(key, { source, row, members: row, display });
          return;
        }
        const prior = before?.clipWindow ? before.members : undefined;
        const { label, detail, flagged } = source;
        const members = lane ? keepMembers(prior, { key, label, detail, flagged, bars: lane.buckets[index]!.bars, connectors: lane.buckets[index]!.connectors })
          : windowMembers(source, window, key, prior);
        const entry = indexedRow(source, members, display, dayWidth);
        const earlier = prior && clipped.get(prior);
        if (earlier && members !== prior) clipped.set(members, shareRow(earlier, entry.row));
        entries.set(key, entry);
      });
    }
    return entries;
  }, [rows, windows, ticks, dayWidth, lane]);
  useLayoutEffect(() => { previous.current = { entries: folded, ticks, dayWidth, lane }; }, [folded, ticks, dayWidth, lane]);
  return folded;
}
