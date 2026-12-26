import { useLayoutEffect, useMemo } from 'react';

import { CHIP_LINE_HEIGHT, layoutForwardRowChips } from './planningBoardChipStrips';
import { usePersistedPlanningBoardResourceChips } from './usePersistedPlanningBoardResourceChips';

import type { PlanningBoardPlacementByPart, PlanningBoardProcessChipsByPart } from '../planningBoardProcessChips';
import type { GanttRow } from './planningBoardGanttLayout';

type Options = {
  forward: boolean; groups: readonly { rows: readonly GanttRow[] }[]; foldedRows: ReadonlyMap<string, { display: { window: { start: number }; heightBars?: GanttRow['bars'] } }>; layoutStart: number; dayWidth: number;
  chipsByPart: PlanningBoardProcessChipsByPart; placementByPart: PlanningBoardPlacementByPart;
  singleResourceCd?: string | null; onChange?: (resource: string, height: number) => void;
  /** The chip button lives in the seiban shelf; without a shelf the chips always show. */
  shelfShown: boolean;
};

/** Whether resource CD chips show, and how much row height hiding them frees for the seiban shelf (unstretched rows). */
export function usePlanningBoardRemovedChipHeight({ forward, groups, foldedRows, layoutStart, dayWidth, chipsByPart, placementByPart, singleResourceCd, onChange, shelfShown }: Options) {
  const [savedShowResourceChips] = usePersistedPlanningBoardResourceChips();
  const showResourceChips = savedShowResourceChips || !shelfShown;
  const removedChipHeight = useMemo(() => !forward || showResourceChips ? 0 : groups.reduce((height, group) => group.rows.reduce((sum, row) =>
    sum + layoutForwardRowChips(foldedRows.get(row.key)?.display.heightBars ?? row.bars, chipsByPart, placementByPart, foldedRows.get(row.key)?.display.window.start ?? layoutStart, dayWidth).lines * CHIP_LINE_HEIGHT, height), 0),
  [forward, showResourceChips, groups, chipsByPart, placementByPart, foldedRows, layoutStart, dayWidth]);
  useLayoutEffect(() => {
    if (!singleResourceCd || !onChange) return;
    onChange(singleResourceCd, removedChipHeight);
    return () => onChange(singleResourceCd, 0);
  }, [singleResourceCd, removedChipHeight, onChange]);
  return { showResourceChips, removedChipHeight };
}
