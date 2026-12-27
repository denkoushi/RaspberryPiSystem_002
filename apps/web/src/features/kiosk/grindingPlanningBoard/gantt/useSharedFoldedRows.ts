import { useLayoutEffect, useMemo, useRef } from 'react';

import { sameGanttValue } from './planningBoardGanttSharing';
import { canIndexFoldedBars, clipSingleResourceBar, foldedBarBounds, foldedBarStart, foldSingleResourceConnectors, foldSingleResourceRows, type SingleResourceWindow } from './planningBoardSingleResourceWindows';

import type { GanttBar, GanttRow } from './planningBoardGanttLayout';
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
export function foldedLinkBar(bar: GanttBar, window: SingleResourceWindow, dayWidth: number) {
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
  const earlier = new Map(before.bars.map((bar) => [bar.item.itemId, bar]));
  const shared = { ...row, bars: row.bars.map((bar) => { const old = earlier.get(bar.item.itemId); return old && sameGanttValue(old, bar) ? old : bar; }) };
  return sameGanttValue(before, shared) ? before : shared;
}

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
  const connectors = source.connectors.length ? source.connectors.filter(link => link.end > window.start && link.start < window.end) : source.connectors;
  if (before && before.label === source.label && before.detail === source.detail && before.flagged === source.flagged &&
    sameGanttValue(before.bars, bars) && sameGanttValue(before.connectors, connectors)) return before;
  return { ...source, key, bars, connectors };
}

export function useSharedFoldedRows(rows: readonly GanttRow[] | undefined, windows: SingleResourceWindow[], ticks: Ticks, dayWidth: number) {
  const previous = useRef<{ entries: Map<string, FoldedRow>; ticks: Ticks; dayWidth: number } | null>(null);
  const folded = useMemo(() => {
    const last = previous.current;
    const entries = new Map<string, FoldedRow>();
    for (const source of rows ?? []) {
      const full = canIndexFoldedBars(source.bars) ? null : foldSingleResourceRows(source, windows, dayWidth);
      windows.forEach((window, index) => {
        const key = `${source.key}:single:${window.key}`;
        const old = last?.entries.get(key);
        const before = old && last?.dayWidth === dayWidth && sameGanttValue(old.display.window, window) ? old : undefined;
        let display = before?.display;
        if (!display || last?.ticks !== ticks) {
          const next = rowDisplay(window, ticks, index);
          // A drawn row keeps its display when a later end day leaves its own ticks as they were.
          if (!display?.built || !sameGanttValue(display.built, next.ticks)) display = next;
        }
        if (before?.source === source && display === before.display) {
          entries.set(key, before);
          return;
        }
        if (full) {
          const row = shareRow(before?.clipWindow ? clipped.get(before.members) : before?.row, full[index]!);
          entries.set(key, { source, row, members: row, display });
          return;
        }
        const prior = before?.clipWindow ? before.members : undefined;
        const members = windowMembers(source, window, key, prior);
        const entry = indexedRow(source, members, display, dayWidth);
        const earlier = prior && clipped.get(prior);
        if (earlier && members !== prior) clipped.set(members, shareRow(earlier, entry.row));
        entries.set(key, entry);
      });
    }
    return entries;
  }, [rows, windows, ticks, dayWidth]);
  useLayoutEffect(() => { previous.current = { entries: folded, ticks, dayWidth }; }, [folded, ticks, dayWidth]);
  return folded;
}
