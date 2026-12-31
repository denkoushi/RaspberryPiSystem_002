import { planningBoardRankBand, planningBoardTestBarBand } from '@raspi-system/shared-types';

import { isPendingPlanningTestBar } from '../usePlanningBoardTestBars';

import { FOLDED_BAR_TOP, NORMAL_BAR_TOP, ganttBarGeometry } from './planningBoardGanttGeometry';
import { laneBars, type GanttReads } from './planningBoardGanttReads';
import { isMissingHoursMark } from './planningBoardMissingHoursMarks';

import type { GanttBar, GanttGroup } from './planningBoardGanttLayout';
import type { GanttBarLocation, GanttBarLocations } from './planningBoardSingleResourceWindows';
import type { GrindingPlanningBoardBar } from '@raspi-system/shared-types';

export type TestBarInsertionSlot = { left: number; after?: GrindingPlanningBoardBar };

type SlotOptions = {
  reads?: GanttReads;
  groups: readonly GanttGroup[];
  singleGroup?: GanttGroup;
  resources: readonly string[];
  barLocations: GanttBarLocations;
  insertionLane?: (resource: string) => readonly GrindingPlanningBoardBar[];
  dayWidth: number;
  nowLeft: number;
};

export function planningBoardTestBarInsertionSlots({ reads, groups, singleGroup, resources, barLocations, insertionLane, dayWidth, nowLeft }: SlotOptions) {
  const slotsByRow = new Map<string, TestBarInsertionSlot[]>();
  for (const group of groups) {
    const resource = group.resource;
    if (!resource || !resources.includes(resource)) continue;
    const bars = (reads ? laneBars(reads, resource) : (singleGroup ?? group).rows.flatMap(row => row.bars))
      .filter(bar => barLocations.has(bar.item.itemId)).sort((a, b) => a.start! - b.start!);
    const hidden = new Set(bars.filter(isMissingHoursMark).map(bar => bar.item.itemId));
    if (hidden.size === bars.length) hidden.clear();
    const visible = bars.filter(bar => !hidden.has(bar.item.itemId));
    const lane = insertionLane?.(resource)?.filter(item => !hidden.has(item.itemId));
    const { enteredFirst, testBand } = planningBoardTestBarBand(lane ?? visible.map(bar => bar.item));
    const inBand = (bar: GanttBar) => planningBoardRankBand(bar.item, enteredFirst) === testBand;
    const missing = (item?: GrindingPlanningBoardBar) => item?.kind !== 'test' && item?.standardHoursMissing;
    const add = (location?: GanttBarLocation, useEnd = false, after?: GrindingPlanningBoardBar) => {
      const rowKey = location?.rowKey ?? group.rows[0]?.key;
      if (!rowKey) return;
      const rect = location && ganttBarGeometry(location.bar, location.start, dayWidth, true, useEnd, Boolean(singleGroup));
      if (location && !rect) return;
      const left = rect ? rect.left + (useEnd ? rect.width : 0) : singleGroup ? 0 : nowLeft;
      const slots = slotsByRow.get(rowKey) ?? [];
      slots.push({ left, after });
      slotsByRow.set(rowKey, slots);
    };
    // Without a predecessor the API inserts at the start of the test band.
    const bandStart = visible.findIndex(inBand);
    const beforeBand = bandStart < 0 ? visible.at(-1) : visible[bandStart - 1];
    if (!missing(beforeBand?.item)) {
      if (bandStart >= 0) add(barLocations.get(visible[bandStart]!.item.itemId)?.first);
      else add(beforeBand && barLocations.get(beforeBand.item.itemId)?.last, Boolean(beforeBand));
    }
    for (const bar of visible) {
      if (inBand(bar) && !bar.item.isCompleted && !missing(bar.item) && !isPendingPlanningTestBar(bar.item)) {
        const last = barLocations.get(bar.item.itemId)?.last;
        if (last && !last.bar.continuesInNextWindow) add(last, true, bar.item);
      }
    }
  }
  return slotsByRow;
}

export function PlanningBoardTestBarInsertionMarkers({ slots, width, folded, onChoose }: {
  slots: readonly TestBarInsertionSlot[];
  width: number;
  folded: boolean;
  onChoose: (after?: GrindingPlanningBoardBar) => void;
}) {
  const sorted = [...slots].sort((a, b) => a.left - b.left);
  return <>{sorted.map(({ left, after }, index) => {
    // Share horizontal hit space with adjacent markers while keeping the full touch height.
    const hitStart = Math.max(0, left - 22, (left + (sorted[index - 1]?.left ?? -Infinity)) / 2);
    const hitEnd = Math.min(width, left + 22, (left + (sorted[index + 1]?.left ?? Infinity)) / 2);
    return <button key={after?.itemId ?? 'head'} type="button" aria-label="ここに差し込む"
      className="absolute z-[12] grid h-11 place-items-center rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-200"
      style={{ top: (folded ? FOLDED_BAR_TOP : NORMAL_BAR_TOP) + 12, left: Math.min(hitStart, width - 1), width: Math.max(1, hitEnd - hitStart) }}
      onClick={() => onChoose(after)}>
      <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-0.5 bg-violet-400" />
      <span aria-hidden="true" className="pointer-events-none z-10 grid size-5 place-items-center rounded-full border border-violet-300 bg-slate-950 text-sm font-bold leading-none text-violet-300">＋</span>
    </button>;
  })}</>;
}
