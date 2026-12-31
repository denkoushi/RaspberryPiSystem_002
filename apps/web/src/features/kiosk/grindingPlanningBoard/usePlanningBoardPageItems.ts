import { useLayoutEffect, useMemo, useRef } from 'react';

import { isVisibleByArrival } from '../isVisibleByArrival';

import { grouped, inItemOrder, sameRows, useGroupPass, useSeibanGroups } from './planningBoardSeibanGroups';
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

/** The kept rows with their groups attached. A group whose rows all stay is the same array. */
function useFilteredItems(items: Item[], conditions: unknown[], keep: (item: Item) => boolean) {
  const groups = useSeibanGroups(items);
  const kept = useGroupPass(groups, conditions, rows => {
    const next = rows.filter(keep);
    return next.length === rows.length ? rows : next;
  });
  const last = useRef<Item[]>(undefined);
  const result = useMemo(() => {
    const rows = items.filter(keep);
    if (rows.length === items.length) return items;
    if (last.current && sameRows(last.current, rows)) return last.current;
    grouped.set(rows, { parts: [new Map([...kept].filter(([, group]) => group.length))] });
    return rows;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, kept]);
  useLayoutEffect(() => { last.current = result; }, [result]);
  return result;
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
  const boardMachineNames = data?.machineNames;
  const last = useRef<{ itemsBySeiban: Map<string, Item[]>; machineNames: Map<string, string | null> }>(undefined);
  // Both depend on the order of the rows, which the groups do not keep, so one pass reads the list.
  const seibanContent = useMemo(() => {
    const itemsBySeiban = new Map<string, Item[]>();
    // 区分内に工程が無い登録製番も機種名を出せるよう、サーバーが返す全製番分を土台にする。
    let machineNames = new Map<string, string | null>(Object.entries(boardMachineNames ?? {}));
    for (const item of displayItems) {
      const group = itemsBySeiban.get(item.fseiban);
      if (group) group.push(item);
      else itemsBySeiban.set(item.fseiban, [item]);
      if (item.machineName) machineNames.set(item.fseiban, item.machineName);
    }
    // An unchanged seiban keeps its array, and so its sorted rows.
    for (const [fseiban, group] of itemsBySeiban) {
      const old = last.current?.itemsBySeiban.get(fseiban);
      if (old && sameRows(old, group)) itemsBySeiban.set(fseiban, old);
    }
    const old = last.current?.machineNames;
    if (old && old.size === machineNames.size && [...machineNames].every(([key, value]) => old.has(key) && old.get(key) === value)) machineNames = old;
    return { itemsBySeiban, machineNames };
  }, [displayItems, boardMachineNames]);
  useLayoutEffect(() => { last.current = seibanContent; }, [seibanContent]);
  const { itemsBySeiban, machineNames } = seibanContent;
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
  const visibleItems = useFilteredItems(displayItems, [activeFseibans], item => activeFseibans.has(item.fseiban));
  const visibleGroups = useSeibanGroups(visibleItems);
  const kindOf = (item: PlanningBoardDisplayItem) => item.pendingSpecialDue !== undefined ? item.pendingSpecialDue : item.specialDue?.kind;
  const dueByGroup = useGroupPass(visibleGroups, [], rows => {
    const counts = { overnight: 0, today: 0 };
    for (const item of rows) {
      const kind = kindOf(item);
      if (kind) counts[kind] += 1;
    }
    return counts;
  });
  const previousCounts = useRef<{ overnight: number; today: number }>(undefined);
  const specialDueCounts = useMemo(() => {
    const counts = { overnight: 0, today: 0 };
    for (const group of dueByGroup.values()) { counts.overnight += group.overnight; counts.today += group.today; }
    const old = previousCounts.current;
    return old && old.today === counts.today && old.overnight === counts.overnight ? old : counts;
  }, [dueByGroup]);
  useLayoutEffect(() => { previousCounts.current = specialDueCounts; }, [specialDueCounts]);
  const selectedForCategory = selectedItemIdsByCategory[category];
  const selectedByGroup = useGroupPass(visibleGroups, [selectedForCategory], rows =>
    selectedForCategory?.size ? rows.filter(item => !item.isCompleted && selectedForCategory.has(item.itemId)) : []);
  const previousSelection = useRef<ReadonlySet<string>>(new Set<string>());
  const selectedItemIds = useMemo<ReadonlySet<string>>(() => {
    // List order: the last selected ID is the highlighted one.
    const next = new Set(inItemOrder(visibleItems, [...selectedByGroup.values()].flat()).map((item) => item.itemId));
    const previous = previousSelection.current;
    return next.size === previous.size && [...next].every((id) => previous.has(id)) ? previous : next;
  }, [selectedByGroup, visibleItems]);
  useLayoutEffect(() => { previousSelection.current = selectedItemIds; }, [selectedItemIds]);
  const selectedVisibleItems = useFilteredItems(visibleItems, [selectedItemIds], item => !item.isCompleted && selectedItemIds.has(item.itemId));
  return { itemsBySeiban, sortedItemsBySeiban, machineNames, visibleItems, specialDueCounts, selectedItemIds, selectedVisibleItems };
}
