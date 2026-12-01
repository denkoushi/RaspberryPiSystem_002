import { hasPlanningBoardMinutesRow } from '../planningBoardItemResource';

import { usePlanningBoardMinutesFailures } from './planningBoardMinutesFailures';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

export function PlanningBoardGanttAlerts({ minutesError, capacityError, siteKey, items = [] }: {
  minutesError: boolean; capacityError: boolean; siteKey?: string; items?: readonly GrindingPlanningBoardItem[];
}) {
  // A part that left the machine has no row to fix, so its failure would never clear.
  const failures = usePlanningBoardMinutesFailures(siteKey).filter(({ resourceCd, fhincd }) =>
    items.some((item) => item.fhincd.trim() === fhincd && hasPlanningBoardMinutesRow(item, [resourceCd])));
  return <>
    {minutesError && <p role="alert" className="absolute right-0 top-10 z-[70] bg-slate-950 px-2 py-1 text-xs text-rose-200">所要時間を保存・取得できませんでした。</p>}
    {!minutesError && failures.length > 0 && <p role="alert" className="pointer-events-none absolute right-0 top-10 z-[70] bg-slate-950 px-2 py-1 text-xs text-rose-200">
      {failures[0].resourceCd} {failures[0].fhincd} の所要時間を保存できませんでした。{failures.length > 1 && `ほか${failures.length - 1}件`}
    </p>}
    {capacityError && <p role="alert" className="absolute right-0 top-0 z-40 px-2 py-1 text-xs text-rose-200">稼働時間を保存できませんでした。</p>}
  </>;
}
