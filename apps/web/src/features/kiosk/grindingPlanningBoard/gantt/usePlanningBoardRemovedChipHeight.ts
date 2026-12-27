import { useLayoutEffect, useMemo, useRef } from 'react';

import { CHIP_LINE_HEIGHT, layoutForwardRowChips } from './planningBoardChipStrips';
import { foldedBarStart } from './planningBoardSingleResourceWindows';
import { usePersistedPlanningBoardResourceChips } from './usePersistedPlanningBoardResourceChips';

import type { PlanningBoardPlacementByPart, PlanningBoardProcessChipsByPart } from '../planningBoardProcessChips';
import type { GanttRow } from './planningBoardGanttLayout';
import type { FoldedRow } from './useSharedFoldedRows';

type Options = {
  forward: boolean; groups: readonly { rows: readonly GanttRow[] }[]; foldedRows: ReadonlyMap<string, FoldedRow>; layoutStart: number; dayWidth: number;
  chipsByPart: PlanningBoardProcessChipsByPart; placementByPart: PlanningBoardPlacementByPart;
  singleResourceCd?: string | null; onChange?: (resource: string, height: number) => void;
  /** The chip button lives in the seiban shelf; without a shelf the chips always show. */
  shelfShown: boolean;
};

/** Whether resource CD chips show, and how much row height hiding them frees for the seiban shelf (unstretched rows). */
export function usePlanningBoardRemovedChipHeight({ forward, groups, foldedRows, layoutStart, dayWidth, chipsByPart, placementByPart, singleResourceCd, onChange, shelfShown }: Options) {
  const [savedShowResourceChips] = usePersistedPlanningBoardResourceChips();
  const showResourceChips = savedShowResourceChips || !shelfShown;
  const previous = useRef<{ lines: Map<GanttRow, number>; dayWidth: number; layoutStart: number;
    chipsByPart: PlanningBoardProcessChipsByPart; placementByPart: PlanningBoardPlacementByPart } | null>(null);
  const lines = useMemo(() => {
    const result = new Map<GanttRow, number>();
    if (!forward || (showResourceChips && !foldedRows.size)) return result;
    const old = previous.current;
    for (const group of groups) for (const row of group.rows) {
      const folded = foldedRows.get(row.key);
      const cached = old?.lines.get(row);
      if (old && cached !== undefined && dayWidth === old.dayWidth && (folded || layoutStart === old.layoutStart) &&
        ((chipsByPart === old.chipsByPart && placementByPart === old.placementByPart) || row.bars.every(({ partKey }) =>
          chipsByPart.get(partKey) === old.chipsByPart.get(partKey) && placementByPart.get(partKey) === old.placementByPart.get(partKey)))) {
        result.set(row, cached);
      } else {
        const clip = folded?.clipWindow;
        result.set(row, layoutForwardRowChips(row.bars, chipsByPart, placementByPart, folded?.display.window.start ?? layoutStart, dayWidth,
          clip && (bar => foldedBarStart(bar, clip))).lines);
      }
    }
    return result;
  }, [forward, showResourceChips, groups, chipsByPart, placementByPart, foldedRows, layoutStart, dayWidth]);
  useLayoutEffect(() => { previous.current = { lines, dayWidth, layoutStart, chipsByPart, placementByPart }; },
    [lines, dayWidth, layoutStart, chipsByPart, placementByPart]);
  const removedChipHeight = useMemo(() => {
    let height = 0;
    if (!showResourceChips) for (const count of lines.values()) height += count * CHIP_LINE_HEIGHT;
    return height;
  }, [showResourceChips, lines]);
  useLayoutEffect(() => {
    if (!singleResourceCd || !onChange) return;
    onChange(singleResourceCd, removedChipHeight);
    return () => onChange(singleResourceCd, 0);
  }, [singleResourceCd, removedChipHeight, onChange]);
  return { showResourceChips, removedChipHeight, lines };
}
