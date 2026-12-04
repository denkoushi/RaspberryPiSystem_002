import { useEffect, useMemo, useState } from 'react';

import { GANTT_HEADER_HEIGHT } from './gantt/planningBoardGanttGeometry';
import { usePersistedPlanningBoardFlag } from './usePersistedPlanningBoardFlag';

export const FILL_HEIGHT_MIN_INNER_HEIGHT = 1600;
export const FILL_HEIGHT_STORAGE_KEY = 'kiosk-planning-board-fill-height';
const FLAG = { storageKey: FILL_HEIGHT_STORAGE_KEY, changeEvent: 'planning-board-fill-height-change', defaultValue: false };

// The toolbar and chart live under separate page branches; share this device preference without extra DOM.
export function usePersistedPlanningBoardFillHeight(grinding: boolean) {
  const [enabled, changeFillHeight] = usePersistedPlanningBoardFlag(FLAG);
  const [tallScreen, setTallScreen] = useState(() => window.innerHeight >= FILL_HEIGHT_MIN_INNER_HEIGHT);
  useEffect(() => {
    const resize = () => setTallScreen(window.innerHeight >= FILL_HEIGHT_MIN_INNER_HEIGHT);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  return { available: grinding && tallScreen, fillHeight: grinding && tallScreen && enabled, changeFillHeight };
}

type FillRowGroup = { category?: string | null; rows: readonly unknown[] };

// Rows share the visible gantt height equally; the key changes whenever row geometry must be re-measured.
export function usePlanningBoardFillRowHeight(eligible: boolean, viewportHeight: number | null, groups: readonly FillRowGroup[],
  singleGroup: boolean, bottomInset: number, chipsByPart: unknown, placementByPart: unknown, showResourceChips = true) {
  const { fillHeight } = usePersistedPlanningBoardFillHeight(eligible);
  const [viewportClientHeight, setViewportClientHeight] = useState(0);
  const fillRowHeight = useMemo(() => {
    if (!fillHeight || !viewportHeight) return undefined;
    const count = groups.reduce((sum, group) => sum + group.rows.length, 0);
    const categoryHeight = singleGroup ? 0 : groups.reduce((sum, group, index) =>
      sum + (group.category && group.category !== groups[index - 1]?.category ? 24 : 0), 0);
    return count ? Math.floor(Math.max(0, (viewportClientHeight || viewportHeight) - (singleGroup ? 0 : GANTT_HEADER_HEIGHT) - categoryHeight - bottomInset) / count) : undefined;
  }, [fillHeight, viewportHeight, viewportClientHeight, groups, singleGroup, bottomInset]);
  const rowGeometryKey = useMemo(() => fillRowHeight === undefined && showResourceChips ? undefined : { fillRowHeight, chipsByPart, placementByPart, showResourceChips },
    [fillRowHeight, chipsByPart, placementByPart, showResourceChips]);
  return { fillRowHeight, rowGeometryKey, setViewportClientHeight };
}
