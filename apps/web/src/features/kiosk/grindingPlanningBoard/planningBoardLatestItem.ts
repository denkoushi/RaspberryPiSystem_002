import { useLatestCallback } from './gantt/useLatestCallback';

import type { usePlanningBoardArrival } from './usePlanningBoardArrival';
import type { GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';
import type { MutableRefObject } from 'react';

/** The screen may be one change behind, so operations read the current record of the item it hands over. */
export function latestItem<T extends { itemId: string }>(items: readonly GrindingPlanningBoardItem[], item: T): T {
  return (items.find(candidate => candidate.itemId === item.itemId) as T | undefined) ?? item;
}

export function latestBoardBar(items: readonly GrindingPlanningBoardItem[],
  latestTestBar: ((bar: GrindingPlanningBoardTestBar) => GrindingPlanningBoardTestBar | undefined) | undefined, bar: GrindingPlanningBoardBar): GrindingPlanningBoardBar {
  return bar.kind === 'test' ? latestTestBar?.(bar) ?? bar : latestItem(items, bar);
}

export function completionAlreadyDone(current: Pick<GrindingPlanningBoardItem, 'isCompleted' | 'completedOpNos'>, intent: 'complete' | 'incomplete', opNo?: number) {
  if (opNo != null) return Boolean(current.completedOpNos?.includes(opNo)) === (intent === 'complete');
  return intent === 'complete' ? current.isCompleted : !current.isCompleted && !current.completedOpNos?.length;
}

type Toggle = (item: GrindingPlanningBoardItem, intent: 'complete' | 'incomplete', opNo?: number) => Promise<unknown> | void;
type Arrival = ReturnType<typeof usePlanningBoardArrival>;

export function usePlanningBoardLatestActions(currentItemsRef: MutableRefObject<GrindingPlanningBoardItem[]>,
  hiddenItems: readonly GrindingPlanningBoardItem[], toggle: Toggle, arrival: Pick<Arrival, 'changeArrival' | 'changeFirstProcessArrival'>) {
  const find = (itemId: string) => currentItemsRef.current.find(item => item.itemId === itemId) ?? hiddenItems.find(item => item.itemId === itemId);
  const toggleFromScreen = useLatestCallback(async (item: GrindingPlanningBoardItem, intent: 'complete' | 'incomplete', opNo?: number) => {
    const current = find(item.itemId);
    if (current && completionAlreadyDone(current, intent, opNo)) return;
    await toggle(current ?? item, intent, opNo);
  });
  const changeArrival = useLatestCallback((item: Parameters<Arrival['changeArrival']>[0], ...rest: Parameters<Arrival['changeArrival']> extends [unknown, ...infer R] ? R : never) =>
    arrival.changeArrival(latestItem(currentItemsRef.current, item), ...rest));
  const changeFirstProcessArrival = useLatestCallback((item: Parameters<Arrival['changeFirstProcessArrival']>[0], ...rest: Parameters<Arrival['changeFirstProcessArrival']> extends [unknown, ...infer R] ? R : never) =>
    arrival.changeFirstProcessArrival(latestItem(currentItemsRef.current, item), ...rest));
  return { toggleFromScreen, changeArrival, changeFirstProcessArrival };
}
