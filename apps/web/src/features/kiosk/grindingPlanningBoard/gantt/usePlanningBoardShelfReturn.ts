import { useCallback, useLayoutEffect, useRef } from 'react';

import { DROP_OVERLAYS } from './planningBoardForwardDrop';
import { isOverSeibanShelf } from './planningBoardShelfReturnContext';

import type { GanttBar } from './planningBoardGanttLayout';
import type { PlanningBoardGanttProps } from './planningBoardGanttViewTypes';

type Props = Pick<PlanningBoardGanttProps, 'category' | 'onArrivalChange' | 'onFirstProcessArrivalChange' | 'arrivalPending' | 'resourceMove'>;

export function usePlanningBoardShelfReturn(props: Props, getRoot: () => HTMLElement | null) {
  const latest = useRef({ props, getRoot });
  useLayoutEffect(() => { latest.current = { props, getRoot }; });
  return useCallback((bar: GanttBar, x: number, y: number) => {
    const { props: { category, onArrivalChange, onFirstProcessArrivalChange, arrivalPending, resourceMove }, getRoot: root } = latest.current;
    const { item } = bar;
    // One arrival write runs at a time; a second release while it saves would be dropped silently.
    if (category !== 'grinding' && category !== 'cutting' || arrivalPending || bar.arrivalPending || item.kind === 'test' || item.isCompleted) return false;
    if (!isOverSeibanShelf(root(), x, y)) return false;
    // A popover lying over the shelf takes the release, as it does for Gantt drops.
    if (document.elementsFromPoint?.(x, y).some((element) => element.closest(DROP_OVERLAYS))) return false;
    if (category === 'cutting') return resourceMove?.onShelfReturn?.(item) ?? false;
    if (item.isFirstProcess && item.firstProcessState === 'arrived') void onFirstProcessArrivalChange?.(item, null);
    else if (!item.isFirstProcess && item.manualArrivalDate) void onArrivalChange?.(item, false);
    else return resourceMove?.onShelfReturn?.(item) ?? false;
    return true;
  }, []);
}
