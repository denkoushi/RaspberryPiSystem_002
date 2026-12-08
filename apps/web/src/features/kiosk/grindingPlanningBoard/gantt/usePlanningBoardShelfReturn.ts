import { useCallback, useLayoutEffect, useRef } from 'react';

import type { GanttBar } from './planningBoardGanttLayout';
import type { PlanningBoardGanttProps } from './planningBoardGanttViewTypes';

type Props = Pick<PlanningBoardGanttProps, 'category' | 'onArrivalChange' | 'onFirstProcessArrivalChange'>;

/** Grinding: dropping a bar on the seiban shelf undoes the manual arrival that placing it recorded. */
export function usePlanningBoardShelfReturn(props: Props, getRoot: () => HTMLElement | null) {
  const latest = useRef({ props, getRoot });
  useLayoutEffect(() => { latest.current = { props, getRoot }; });
  return useCallback((bar: GanttBar, x: number, y: number) => {
    const { props: { category, onArrivalChange, onFirstProcessArrivalChange }, getRoot: root } = latest.current;
    const { item } = bar;
    if (category !== 'grinding' || item.kind === 'test' || item.isCompleted) return false;
    const shelf = root()?.querySelector('[data-testid="planning-seiban-shelf"]')?.getBoundingClientRect();
    if (!shelf || x < shelf.left || x >= shelf.right || y < shelf.top || y >= shelf.bottom) return false;
    if (item.isFirstProcess) {
      if (item.firstProcessState !== 'arrived') return false;
      void onFirstProcessArrivalChange?.(item, null);
    } else {
      if (!item.manualArrivalDate) return false;
      void onArrivalChange?.(item, false);
    }
    return true;
  }, []);
}
