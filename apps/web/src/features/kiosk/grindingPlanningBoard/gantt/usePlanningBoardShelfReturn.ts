import { hitsDropOverlay } from './planningBoardForwardDrop';
import { isOverSeibanShelf } from './planningBoardShelfReturnContext';
import { useLatestCallback } from './useLatestCallback';

import type { GanttBar } from './planningBoardGanttLayout';
import type { PlanningBoardGanttProps } from './planningBoardGanttViewTypes';

type Props = Pick<PlanningBoardGanttProps, 'category' | 'onArrivalChange' | 'onFirstProcessArrivalChange' | 'arrivalPending' | 'resourceMove'>;

export function usePlanningBoardShelfReturn(props: Props, getRoot: () => HTMLElement | null) {
  return useLatestCallback((bar: GanttBar, x: number, y: number) => {
    const { category, onArrivalChange, onFirstProcessArrivalChange, arrivalPending, resourceMove } = props;
    const { item } = bar;
    // One arrival write runs at a time; a second release while it saves would be dropped silently.
    if (category !== 'grinding' && category !== 'cutting' || arrivalPending || bar.arrivalPending || item.kind === 'test' || item.isCompleted) return false;
    if (!isOverSeibanShelf(getRoot(), x, y)) return false;
    // A popover lying over the shelf takes the release, as it does for Gantt drops.
    if (hitsDropOverlay(document.elementsFromPoint?.(x, y) ?? [])) return false;
    if (category === 'cutting') return resourceMove?.onShelfReturn?.(item) ?? false;
    if (item.isFirstProcess && item.firstProcessState === 'arrived') void onFirstProcessArrivalChange?.(item, null);
    else if (!item.isFirstProcess && item.manualArrivalDate) void onArrivalChange?.(item, false);
    else return resourceMove?.onShelfReturn?.(item) ?? false;
    return true;
  });
}
