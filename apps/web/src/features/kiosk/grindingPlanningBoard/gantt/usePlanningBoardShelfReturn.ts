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
    if (category !== 'grinding' && category !== 'cutting' || bar.arrivalPending || item.kind === 'test' || item.isCompleted) return false;
    if (!isOverSeibanShelf(getRoot(), x, y)) return false;
    // A popover lying over the shelf takes the release, as it does for Gantt drops.
    if (hitsDropOverlay(document.elementsFromPoint?.(x, y) ?? [])) return false;
    const first = item.isFirstProcess && item.firstProcessState === 'arrived';
    if (category === 'cutting' || (!first && (item.isFirstProcess || !item.manualArrivalDate))) return resourceMove?.onShelfReturn?.(item) ?? false;
    if (arrivalPending) return resourceMove?.onShelfReturn?.(item, 'arrivalPending') ?? false;
    if (first) void onFirstProcessArrivalChange?.(item, null);
    else void onArrivalChange?.(item, false);
    return true;
  });
}
