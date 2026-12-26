import { useLayoutEffect, useMemo, useRef } from 'react';

import { sameGanttValue } from './planningBoardGanttSharing';
import { foldSingleResourceRows, type SingleResourceWindow } from './planningBoardSingleResourceWindows';

import type { GanttRow } from './planningBoardGanttLayout';
import type { SingleRowTicks } from './planningBoardSingleResourceTicks';

type FoldedRow = { row: GanttRow; source: GanttRow; display: { window: SingleResourceWindow; ticks: SingleRowTicks } };

/** The previous row when nothing changed; otherwise the new row, keeping the previous bar objects whose content is unchanged. */
function shareRow(before: GanttRow | undefined, row: GanttRow): GanttRow {
  if (!before) return row;
  const earlier = new Map(before.bars.map((bar) => [bar.item.itemId, bar]));
  const shared = { ...row, bars: row.bars.map((bar) => { const old = earlier.get(bar.item.itemId); return old && sameGanttValue(old, bar) ? old : bar; }) };
  return sameGanttValue(before, shared) ? before : shared;
}

/** Folds the single-resource rows and keeps unchanged folded rows and ticks as the same objects, so memoized rows are not drawn again after a refetch. */
export function useSharedFoldedRows(rows: readonly GanttRow[] | undefined, windows: SingleResourceWindow[], ticks: SingleRowTicks[], dayWidth: number) {
  const previous = useRef<ReadonlyMap<string, FoldedRow> | null>(null);
  const folded = useMemo(() => new Map(rows?.flatMap((row) =>
    foldSingleResourceRows(row, windows, dayWidth).map((foldedRow, index) => {
      const before = previous.current?.get(foldedRow.key);
      const display = { window: windows[index]!, ticks: ticks[index]! };
      return [foldedRow.key, {
        row: shareRow(before?.row, foldedRow),
        source: row,
        display: before && sameGanttValue(before.display, display) ? before.display : display
      }] as const;
    })) ?? []), [rows, windows, ticks, dayWidth]);
  useLayoutEffect(() => { previous.current = folded; }, [folded]);
  return folded;
}
