import { useLayoutEffect, useMemo, useRef } from 'react';

import { sameGanttValue } from './planningBoardGanttSharing';
import { foldSingleResourceRows, type SingleResourceWindow } from './planningBoardSingleResourceWindows';

import type { GanttRow } from './planningBoardGanttLayout';
import type { SingleRowTicks } from './planningBoardSingleResourceTicks';
import type { FoldedRange } from './usePlanningBoardGanttLayout';

type FoldedRow = { row: GanttRow; source: GanttRow; display: { window: SingleResourceWindow; ticks: SingleRowTicks; heightBars?: GanttRow['bars'] } };

/** The previous row when nothing changed; otherwise the new row, keeping the previous bar objects whose content is unchanged. */
function shareRow(before: GanttRow | undefined, row: GanttRow): GanttRow {
  if (!before || before === row || (!row.bars.length && before.bars.length)) return row;
  const earlier = new Map(before.bars.map((bar) => [bar.item.itemId, bar]));
  const shared = { ...row, bars: row.bars.map((bar) => { const old = earlier.get(bar.item.itemId); return old && sameGanttValue(old, bar) ? old : bar; }) };
  return sameGanttValue(before, shared) ? before : shared;
}

/** Folds the single-resource rows and keeps unchanged folded rows and ticks as the same objects, so memoized rows are not drawn again after a refetch. */
export function useSharedFoldedRows(rows: readonly GanttRow[] | undefined, windows: SingleResourceWindow[], ticks: SingleRowTicks[], dayWidth: number,
  range?: FoldedRange, nearby?: ReadonlySet<string> | null) {
  const previous = useRef<ReadonlyMap<string, FoldedRow> | null>(null);
  // Full rows also supply offscreen search locations and chip heights after paint.
  const deferred = range?.deferred;
  const full = useMemo(() => deferred ? undefined : rows?.map(row => foldSingleResourceRows(row, windows, dayWidth)),
    [deferred, rows, windows, dayWidth]);
  const folded = useMemo(() => new Map(rows?.flatMap((row, lane) => {
    const visible = range ? windows.filter((window, i) => nearby === undefined ||
      (nearby?.has(`${row.key}:single:${window.key}`) ?? i < 6)) : [];
    const source = visible.length ? range!.row(row, visible[0]!.start, visible.at(-1)!.end, dayWidth) : undefined;
    const fresh = new Map(source && foldSingleResourceRows(source, visible, dayWidth).map(next => [next.key, next] as const));
    return windows.map((window, index) => {
      const key = `${row.key}:single:${window.key}`;
      const before = previous.current?.get(key);
      const next = fresh.get(key) ?? full?.[lane]?.[index];
      if (before?.row === next && before && before.display.ticks === ticks[index]) return [key, before] as const;
      const foldedRow = next ?? { ...row, key, bars: [], connectors: [] };
      const heightBars = next ? undefined : before?.display.heightBars ?? before?.row.bars;
      const display = { window, ticks: ticks[index]!, heightBars };
      return [foldedRow.key, {
        row: shareRow(before?.row, foldedRow),
        source: row,
        display: before && sameGanttValue(before.display, display) ? before.display : display
      }] as const;
    });
  }) ?? []), [rows, windows, ticks, dayWidth, range, nearby, full]);
  useLayoutEffect(() => { previous.current = folded; }, [folded]);
  return folded;
}
