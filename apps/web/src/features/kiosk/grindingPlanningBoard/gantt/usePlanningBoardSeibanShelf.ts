import { useContext, useLayoutEffect, useMemo, useRef } from 'react';

import { planningBoardResourceMatches } from '../planningBoardTwoMachine';
import { planningBoardMachineIndex } from '../sortGrindingPlanningBoardItems';
import { PlanningBoardShelfCompletionContext } from '../usePlanningBoardShelfCompletion';

import { isNormalGanttBar } from './planningBoardGanttLayout';
import { planningBoardSeibanColor } from './planningBoardSeibanColor';
import { buildPlanningBoardSeibanShelf } from './planningBoardSeibanShelfData';

import type { GanttBar, GanttLayout, NormalGanttBar } from './planningBoardGanttLayout';
import type { SeibanShelfColumn } from './planningBoardSeibanShelfData';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const EMPTY_COLUMNS: SeibanShelfColumn[] = [];

export function planningBoardBarsOnResource(bars: readonly GanttBar[], resource?: string | null): NormalGanttBar[] {
  return bars.filter(isNormalGanttBar).filter(bar => !resource || bar.resource === resource || planningBoardResourceMatches(resource, bar.resource));
}

export function planningBoardSeibansWithVisibleBars(bars: readonly GanttBar[], resource?: string | null): ReadonlySet<string> {
  return new Set(planningBoardBarsOnResource(bars, resource).map(bar => bar.item.fseiban));
}

export type PlanningBoardSeibanStarts = ReadonlyMap<string, number>;
type VisibleSeibans = ReadonlySet<string> | PlanningBoardSeibanStarts;

/** Earliest bar start per seiban among the bars shown on the gantt (Infinity when a shown bar has no start). */
export function planningBoardSeibanStarts(bars: readonly GanttBar[], resource?: string | null): PlanningBoardSeibanStarts {
  const starts = new Map<string, number>();
  for (const bar of planningBoardBarsOnResource(bars, resource)) {
    const start = bar.segments?.[0]?.start ?? bar.start ?? bar.end ?? Infinity;
    const seiban = bar.item.fseiban;
    starts.set(seiban, Math.min(starts.get(seiban) ?? Infinity, start));
  }
  return starts;
}

/** Shown seibans first by earliest bar start, then the left pane order; stable for ties. Not shown seibans follow in left pane order. */
export function sortPlanningBoardSeibans(seibans: readonly string[], seibanOrder: readonly string[], visible: VisibleSeibans): string[] {
  const rank = (seiban: string) => { const index = seibanOrder.indexOf(seiban); return index < 0 ? seibanOrder.length : index; };
  const start = (seiban: string) => !visible.has(seiban) ? null : visible instanceof Map ? visible.get(seiban) ?? Infinity : Infinity;
  return seibans.map((seiban, position) => ({ seiban, position, shown: visible.has(seiban), start: start(seiban) ?? Infinity, rank: rank(seiban) }))
    .sort((a, b) => Number(!a.shown) - Number(!b.shown) || (a.start === b.start ? 0 : a.start < b.start ? -1 : 1) || a.rank - b.rank || a.position - b.position)
    .map(entry => entry.seiban);
}

export function usePlanningBoardSeibanShelf(layout: GanttLayout, items: readonly GrindingPlanningBoardItem[] | undefined,
  resources: readonly string[], seibanOrder: readonly string[], visibleSeibans: VisibleSeibans, enabled = true, category?: 'grinding' | 'cutting' | 'all', includeAllSeibans = false, enteredOnly = false) {
  const { items: completedAll, beacons } = useContext(PlanningBoardShelfCompletionContext);
  return useMemo(() => {
    if (!enabled) return EMPTY_COLUMNS;
    const bars = [...layout.groups.flatMap(group => group.rows.flatMap(row => row.bars)), ...(layout.forwardQueue ?? [])];
    const members = items ?? bars.filter(isNormalGanttBar).map(bar => bar.item);
    // Completing the last bar on the shown machine must not take away the column that can undo it.
    const onMachines = (item: GrindingPlanningBoardItem) => planningBoardMachineIndex(item, resources) >= 0;
    const undoable = new Set(completedAll.filter(item => item.completionSource !== 'import' && onMachines(item)).map(item => item.fseiban));
    const seibans = [...new Set(members.filter(item => includeAllSeibans || visibleSeibans.has(item.fseiban) || undoable.has(item.fseiban)).map(item => item.fseiban))];
    const completed = enteredOnly ? completedAll.filter(onMachines) : completedAll;
    const blinkingSeibans = completed.filter(item => beacons?.ids.has(item.itemId)).map(item => item.fseiban);
    const includedSeibans = [...new Set([...seibans, ...blinkingSeibans])];
    const colors = new Map(sortPlanningBoardSeibans(includedSeibans, seibanOrder, visibleSeibans).map(seiban => [seiban, planningBoardSeibanColor(seiban, seibanOrder)]));
    return buildPlanningBoardSeibanShelf(members, bars, resources, colors, category, enteredOnly, completed, beacons?.ids, beacons?.promoted);
  }, [layout, items, completedAll, resources, seibanOrder, visibleSeibans, enabled, category, includeAllSeibans, enteredOnly, beacons?.ids, beacons?.promoted]);
}

export function usePlanningBoardSeibanColors(visibleSeibans: VisibleSeibans, colorBySeiban: boolean, seibanOrder: readonly string[]) {
  const incomingColors = useMemo(() => {
    if (!colorBySeiban) return undefined;
    // The legend follows the gantt bar start order, then the left pane's seiban priority.
    const seibans = sortPlanningBoardSeibans([...visibleSeibans.keys()], seibanOrder, visibleSeibans);
    return new Map(seibans.map((seiban) => [seiban, planningBoardSeibanColor(seiban, seibanOrder)] as const));
  }, [colorBySeiban, visibleSeibans, seibanOrder]);
  const previousColors = useRef(incomingColors);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- previousColors is a ref read only to keep the prior identity.
  const seibanColors = useMemo(() => JSON.stringify([...(incomingColors ?? [])]) === JSON.stringify([...(previousColors.current ?? [])]) && Boolean(incomingColors) === Boolean(previousColors.current)
    ? previousColors.current : incomingColors, [incomingColors]);
  useLayoutEffect(() => { previousColors.current = seibanColors; }, [seibanColors]);
  return seibanColors;
}
