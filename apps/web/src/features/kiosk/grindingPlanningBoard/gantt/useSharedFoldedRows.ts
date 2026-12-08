import { replaceEqualDeep } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useRef } from 'react';

import { foldSingleResourceRows, type SingleResourceWindow } from './planningBoardSingleResourceWindows';

import type { GanttRow } from './planningBoardGanttLayout';
import type { SingleRowTicks } from './planningBoardSingleResourceTicks';

type FoldedRow = { row: GanttRow; source: GanttRow; display: { window: SingleResourceWindow; ticks: SingleRowTicks } };

/** Folds the single-resource rows and keeps unchanged folded rows and ticks as the same objects, so memoized rows are not drawn again after a refetch. */
export function useSharedFoldedRows(rows: readonly GanttRow[] | undefined, windows: SingleResourceWindow[], ticks: SingleRowTicks[], dayWidth: number) {
  const previous = useRef<ReadonlyMap<string, FoldedRow> | null>(null);
  const folded = useMemo(() => new Map(rows?.flatMap((row) =>
    foldSingleResourceRows(row, windows, dayWidth).map((foldedRow, index) => {
      const before = previous.current?.get(foldedRow.key);
      return [foldedRow.key, {
        row: replaceEqualDeep(before?.row, foldedRow),
        source: row,
        display: replaceEqualDeep(before?.display, { window: windows[index]!, ticks: ticks[index]! })
      }] as const;
    })) ?? []), [rows, windows, ticks, dayWidth]);
  useLayoutEffect(() => { previous.current = folded; }, [folded]);
  return folded;
}
