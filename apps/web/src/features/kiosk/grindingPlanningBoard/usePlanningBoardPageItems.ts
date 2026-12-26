import { useLayoutEffect, useMemo, useRef } from 'react';

import { isVisibleByArrival } from '../isVisibleByArrival';

import { activePlanningBoardItem, sortGrindingPlanningBoardItems } from './sortGrindingPlanningBoardItems';

import type { PlanningBoardAllocation } from './types';
import type { PlanningBoardDisplayItem } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardCategory, GrindingPlanningBoardItem, GrindingPlanningBoardResponse, GrindingPlanningBoardView } from '@raspi-system/shared-types';

export type SortedItemsBySeiban = Pick<ReadonlyMap<string, GrindingPlanningBoardItem[]>, 'get'>;

type Options = {
  displayItems: GrindingPlanningBoardItem[];
  view: GrindingPlanningBoardView;
  allocation: PlanningBoardAllocation;
  data: Pick<GrindingPlanningBoardResponse, 'machineNames'> | undefined;
  activeFseibans: ReadonlySet<string>;
  selectedItemIdsByCategory: Record<string, ReadonlySet<string>>;
  category: GrindingPlanningBoardCategory;
};

export function usePlanningBoardItemFilters(displayItems: GrindingPlanningBoardItem[], data: Pick<GrindingPlanningBoardResponse, 'category' | 'resourceCategories' | 'processStates'> | undefined,
  allocation: PlanningBoardAllocation, activeFseibans: ReadonlySet<string>, arrivalFilterEnabled: boolean, focus?: string | null) {
  const eligible = useMemo(() => data?.category === 'all' && data.processStates
    ? displayItems.filter(activePlanningBoardItem({ ...data, allocation, activeFseibans })) : displayItems,
  [displayItems, data, allocation, activeFseibans]);
  const arrivalItems = useMemo(() => eligible.filter(item => isVisibleByArrival(item, arrivalFilterEnabled)), [eligible, arrivalFilterEnabled]);
  const ganttItems = useMemo(() => eligible.filter(item => focus ? item.fseiban === focus : activeFseibans.has(item.fseiban)),
    [eligible, focus, activeFseibans]);
  return { arrivalItems, ganttItems };
}

export function usePlanningBoardPageItems({
  displayItems, view, allocation, data, activeFseibans, selectedItemIdsByCategory, category
}: Options) {
  const itemsBySeiban = useMemo(() => {
    const grouped = new Map<string, GrindingPlanningBoardItem[]>();
    for (const item of displayItems) {
      const group = grouped.get(item.fseiban) ?? [];
      group.push(item);
      grouped.set(item.fseiban, group);
    }
    return grouped;
  }, [displayItems]);
  const sortedItemsBySeiban = useMemo<SortedItemsBySeiban>(() => {
    // Only the focused seiban and the opened rows read a group, so each one is sorted on its first get.
    const sorted = new Map<string, GrindingPlanningBoardItem[]>();
    return { get: (fseiban) => {
      let result = sorted.get(fseiban);
      const group = result ? undefined : itemsBySeiban.get(fseiban);
      // Every item here shares one seiban, so the seiban order cannot change the result.
      if (group) sorted.set(fseiban, result = sortGrindingPlanningBoardItems(group, [], view, allocation));
      return result;
    } };
  }, [allocation, itemsBySeiban, view]);
  const boardMachineNames = data?.machineNames;
  const machineNames = useMemo(() => {
    // 区分内に工程が無い登録製番も機種名を出せるよう、サーバーが返す全製番分を土台にする。
    const result = new Map<string, string | null>(Object.entries(boardMachineNames ?? {}));
    for (const item of displayItems) if (item.machineName) result.set(item.fseiban, item.machineName);
    return result;
  }, [boardMachineNames, displayItems]);
  const visibleItems = useMemo(
    () => displayItems.filter((item) => activeFseibans.has(item.fseiban)),
    [activeFseibans, displayItems]
  );
  const specialDueCounts = useMemo(() => {
    const counts = { overnight: 0, today: 0 };
    for (const item of visibleItems) {
      const preview = item as PlanningBoardDisplayItem;
      const kind = preview.pendingSpecialDue !== undefined ? preview.pendingSpecialDue : item.specialDue?.kind;
      if (kind) counts[kind] += 1;
    }
    return counts;
  }, [visibleItems]);
  const previousSelection = useRef<ReadonlySet<string>>(new Set<string>());
  const selectedItemIds = useMemo(
    () => {
      const selectedItemIdsForCategory = selectedItemIdsByCategory[category] ?? new Set<string>();
      const next = new Set(visibleItems.filter((item) => !item.isCompleted && selectedItemIdsForCategory.has(item.itemId)).map((item) => item.itemId));
      const previous = previousSelection.current;
      return next.size === previous.size && [...next].every((id) => previous.has(id)) ? previous : next;
    },
    [category, selectedItemIdsByCategory, visibleItems]
  );
  useLayoutEffect(() => { previousSelection.current = selectedItemIds; }, [selectedItemIds]);
  const selectedVisibleItems = useMemo(
    () => visibleItems.filter((item) => !item.isCompleted && selectedItemIds.has(item.itemId)),
    [selectedItemIds, visibleItems]
  );
  return { itemsBySeiban, sortedItemsBySeiban, machineNames, visibleItems, specialDueCounts, selectedItemIds, selectedVisibleItems };
}
