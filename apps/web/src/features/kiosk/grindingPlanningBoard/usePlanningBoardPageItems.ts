import { useLayoutEffect, useMemo, useRef } from 'react';

import { isVisibleByArrival } from '../isVisibleByArrival';

import { useItemPass } from './planningBoardItemChanges';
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

type Item = GrindingPlanningBoardItem;

function useFilteredItems(items: Item[], conditions: unknown[], keep: (item: Item) => boolean) {
  return useItemPass<{ rows: Item[]; positions: Int32Array }>(items, conditions, previous => {
    if (previous && previous.changes.every(({ index, item }) => Boolean(previous.value.positions[index]) === keep(item))) {
      const { positions, rows } = previous.value;
      let next = rows;
      for (const { index, item } of previous.changes) {
        const position = positions[index]!;
        if (!position) continue;
        if (next === rows) next = rows.slice();
        next[position - 1] = item;
      }
      return { rows: next, positions };
    }
    const positions = new Int32Array(items.length), rows: Item[] = [];
    items.forEach((item, index) => { if (keep(item)) positions[index] = rows.push(item); });
    return { rows: rows.length === items.length ? items : rows, positions };
  }).rows;
}

export function usePlanningBoardItemFilters(displayItems: GrindingPlanningBoardItem[], data: Pick<GrindingPlanningBoardResponse, 'category' | 'resourceCategories' | 'processStates'> | undefined,
  allocation: PlanningBoardAllocation, activeFseibans: ReadonlySet<string>, arrivalFilterEnabled: boolean, focus?: string | null) {
  const { category, resourceCategories, processStates } = data ?? {};
  const active = useMemo(() => category === 'all' && processStates
    ? activePlanningBoardItem({ category, resourceCategories, processStates, allocation, activeFseibans }) : undefined,
  [category, resourceCategories, processStates, allocation, activeFseibans]);
  const filtered = useFilteredItems(displayItems, [active], item => !active || active(item));
  const eligible = active ? filtered : displayItems;
  const arrivalItems = useFilteredItems(eligible, [arrivalFilterEnabled], item => isVisibleByArrival(item, arrivalFilterEnabled));
  const ganttItems = useFilteredItems(eligible, [focus, activeFseibans], item => focus ? item.fseiban === focus : activeFseibans.has(item.fseiban));
  return { arrivalItems, ganttItems };
}

export function usePlanningBoardPageItems({
  displayItems, view, allocation, data, activeFseibans, selectedItemIdsByCategory, category
}: Options) {
  const itemsBySeiban = useItemPass<Map<string, Item[]>>(displayItems, [], previous => {
    if (previous?.changes.every(({ before, item }) => before.fseiban === item.fseiban)) {
      const next = new Map(previous.value);
      for (const { before, item } of previous.changes) {
        let group = next.get(item.fseiban)!;
        if (group === previous.value.get(item.fseiban)) next.set(item.fseiban, group = group.slice());
        group[group.indexOf(before)] = item;
      }
      return next;
    }
    const grouped = new Map<string, GrindingPlanningBoardItem[]>();
    for (const item of displayItems) {
      const group = grouped.get(item.fseiban) ?? [];
      group.push(item);
      grouped.set(item.fseiban, group);
    }
    return grouped;
  });
  const sortGroup = useMemo(() => {
    const sorted = new WeakMap<Item[], Item[]>();
    return (group: Item[]) => {
      let result = sorted.get(group);
      if (!result) sorted.set(group, result = sortGrindingPlanningBoardItems(group, [], view, allocation));
      return result;
    };
  }, [view, allocation]);
  const sortedItemsBySeiban = useMemo<SortedItemsBySeiban>(() => ({
    get(fseiban) {
      if (!displayItems.length) return;
      const group = itemsBySeiban.get(fseiban);
      return group && sortGroup(group);
    }
  }), [itemsBySeiban, sortGroup, displayItems]);
  const boardMachineNames = data?.machineNames;
  const machineNames = useItemPass<Map<string, string | null>>(displayItems, [boardMachineNames], previous => {
    if (previous?.changes.every(({ before, item }) => before.machineName === item.machineName && before.fseiban === item.fseiban)) return previous.value;
    // 区分内に工程が無い登録製番も機種名を出せるよう、サーバーが返す全製番分を土台にする。
    const result = new Map<string, string | null>(Object.entries(boardMachineNames ?? {}));
    for (const item of displayItems) if (item.machineName) result.set(item.fseiban, item.machineName);
    return result;
  });
  const visibleItems = useFilteredItems(displayItems, [activeFseibans], item => activeFseibans.has(item.fseiban));
  const kindOf = (item: PlanningBoardDisplayItem) => item.pendingSpecialDue !== undefined ? item.pendingSpecialDue : item.specialDue?.kind;
  const specialDueCounts = useItemPass<{ overnight: number; today: number }>(visibleItems, [], previous => {
    if (previous) {
      const counts = { ...previous.value };
      for (const { before, item } of previous.changes) {
        const old = kindOf(before), next = kindOf(item);
        if (old) counts[old]--;
        if (next) counts[next]++;
      }
      return counts.today === previous.value.today && counts.overnight === previous.value.overnight ? previous.value : counts;
    }
    const counts = { overnight: 0, today: 0 };
    for (const item of visibleItems) {
      const kind = kindOf(item);
      if (kind) counts[kind] += 1;
    }
    return counts;
  });
  const previousSelection = useRef<ReadonlySet<string>>(new Set<string>());
  const selectedItemIds = useItemPass<ReadonlySet<string>>(visibleItems, [category, selectedItemIdsByCategory], pass => {
    if (pass?.changes.every(({ before, item }) => before.isCompleted === item.isCompleted)) return pass.value;
    const selectedItemIdsForCategory = selectedItemIdsByCategory[category] ?? new Set<string>();
    const next = new Set(visibleItems.filter((item) => !item.isCompleted && selectedItemIdsForCategory.has(item.itemId)).map((item) => item.itemId));
    const previous = previousSelection.current;
    return next.size === previous.size && [...next].every((id) => previous.has(id)) ? previous : next;
  });
  useLayoutEffect(() => { previousSelection.current = selectedItemIds; }, [selectedItemIds]);
  const selectedVisibleItems = useFilteredItems(visibleItems, [selectedItemIds], item => !item.isCompleted && selectedItemIds.has(item.itemId));
  return { itemsBySeiban, sortedItemsBySeiban, machineNames, visibleItems, specialDueCounts, selectedItemIds, selectedVisibleItems };
}
