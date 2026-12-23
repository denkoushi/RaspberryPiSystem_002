import { useMemo } from 'react';

import {
  useKioskGrindingPlanningBoardProgressive,
  useKioskGrindingPlanningBoardResourceCapacity,
  useKioskGrindingPlanningBoardResourceMinutes
} from '../../api/hooks';
import { buildPlanningBoardGanttLayout, planningBoardVisibleBars } from '../kiosk/grindingPlanningBoard/gantt/planningBoardGanttLayout';
import { usePersistedPlanningBoardGanttMode } from '../kiosk/grindingPlanningBoard/gantt/usePersistedPlanningBoardGanttMode';
import { planningBoardSeibanStarts, usePlanningBoardSeibanShelf } from '../kiosk/grindingPlanningBoard/gantt/usePlanningBoardSeibanShelf';
import { usePlanningBoardNow } from '../kiosk/grindingPlanningBoard/offline/usePlanningBoardNow';
import { EMPTY_ORDER, todayJst } from '../kiosk/grindingPlanningBoard/planningBoardPageModel';
import { usePersistedPlanningBoardScawMode } from '../kiosk/grindingPlanningBoard/usePersistedPlanningBoardScawMode';
import { usePlanningBoardPageData } from '../kiosk/grindingPlanningBoard/usePlanningBoardPageData';
import { usePlanningBoardScheduleSource } from '../kiosk/grindingPlanningBoard/usePlanningBoardScheduleSource';
import { usePersistedArrivalFilter } from '../kiosk/usePersistedArrivalFilter';

import type { LaneSelection } from '../kiosk/grindingPlanningBoard/gantt/planningBoardAlternateOrder';

export type ShelfCategory = 'grinding' | 'cutting';

export function usePalletShelfColumns(category: ShelfCategory) {
  const { scheduleSource } = usePlanningBoardScheduleSource();
  const { scawEnabled } = usePersistedPlanningBoardScawMode();
  const dueSource = scawEnabled ? 'scaw' : 'excel';
  const board = useKioskGrindingPlanningBoardProgressive({
    scheduleSource, category, view: 'resource', completionFilter: 'incomplete', dueSource, includePieces: true
  });
  const { data } = usePlanningBoardPageData(board.data?.category === category ? board.data : undefined, category);
  const minutes = useKioskGrindingPlanningBoardResourceMinutes(true);
  const capacity = useKioskGrindingPlanningBoardResourceCapacity(true);
  const { mode } = usePersistedPlanningBoardGanttMode();
  const { arrivalFilterEnabled } = usePersistedArrivalFilter('kiosk-planning-board-arrival-filter');
  const nowMs = usePlanningBoardNow();
  const selection: Pick<LaneSelection, 'alternatePartKeys' | 'alternateRows' | 'category'> | undefined = data;
  const order = data?.registeredFseibans ?? EMPTY_ORDER;
  const items = useMemo(() => {
    const unchecked = new Set(data?.uncheckedFseibans ?? data?.excelNonMachineFseibans);
    const active = new Set(order.filter(seiban => !unchecked.has(seiban)));
    return data?.items.filter(item => active.has(item.fseiban)) ?? [];
  }, [data, order]);

  // ガントを描画せず、製番ボードの配置・遅れと並び順だけを棚に渡す。
  const layout = useMemo(() => buildPlanningBoardGanttLayout({
    items, alternatePartKeys: selection?.alternatePartKeys, alternateRows: selection?.alternateRows, testBars: data?.testBars, allocation: 'alternate', view: 'resource', seibanOrder: order,
    resources: data?.resources ?? EMPTY_ORDER, resourceCategories: data?.resourceCategories, category,
    resourceMinutes: minutes.data, dailyHoursByResource: capacity.data?.dailyHoursByResource ?? {},
    runsThroughBreaks: new Set(capacity.data?.runsThroughBreaksResources),
    mode, scale: 1, today: todayJst(), now: new Date(nowMs), arrivalFilterEnabled
  }), [items, data, selection, order, category, minutes.data, capacity.data, mode, nowMs, arrivalFilterEnabled]);
  const resources = useMemo(() => layout.groups.flatMap(({ resource }) => resource && resource !== '未設定' ? [resource] : []), [layout]);
  const starts = useMemo(() => planningBoardSeibanStarts(planningBoardVisibleBars(layout)), [layout]);
  const columns = usePlanningBoardSeibanShelf(layout, items, resources, order, starts, true, category, true);
  return { columns, failed: board.isError || Boolean(board.appendError) };
}
