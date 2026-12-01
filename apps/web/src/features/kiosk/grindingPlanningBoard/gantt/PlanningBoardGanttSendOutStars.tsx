import { useContext } from 'react';

import { DScheduleMinutesContext } from '../../productionSchedule/DScheduleMinutesContext';

import { isNormalGanttBar, dateToDay } from './planningBoardGanttLayout';
import { singleResourceWindowTime } from './planningBoardSingleResourceWindows';

import type { GanttBar } from './planningBoardGanttLayout';
import type { SingleResourceWindow } from './planningBoardSingleResourceWindows';
import type { GanttWindow } from './usePlanningBoardGanttWindow';

/** 行に載る製番の処理出し日（★）を、その日の欄に1つずつ描く。 */
/** `foldedWindow` (a six-working-hour row) puts each star at the middle of its day's packed width, and leaves out days the row does not hold. */
export function PlanningBoardGanttSendOutStars({ bars, start, dayWidth, window = null, foldedWindow }: { bars: readonly GanttBar[]; start: number; dayWidth: number; window?: GanttWindow; foldedWindow?: SingleResourceWindow }) {
  const { rows } = useContext(DScheduleMinutesContext);
  const days = new Set<number>();
  for (const fseiban of new Set(bars.filter(isNormalGanttBar).filter((bar) => bar.item.lslhSurface && !bar.item.afterLslhSurface).map((bar) => bar.item.fseiban))) {
    for (const { date } of rows.get(fseiban)?.surfaceSendOutDates ?? []) days.add(dateToDay(date));
  }
  const place = (day: number) => {
    if (!foldedWindow) return { left: (day - start) * dayWidth, width: Math.max(dayWidth, 14) };
    const left = (singleResourceWindowTime(foldedWindow, day) - start) * dayWidth;
    return { left, width: (singleResourceWindowTime(foldedWindow, day + 1) - start) * dayWidth - left };
  };
  return <>{[...days].map((day) => ({ day, ...place(day) })).filter(({ left, width }) => (!foldedWindow || width > 1e-6) && (!window || left <= window.right && left + Math.max(width, 14) >= window.left)).map(({ day, left, width }) => <span key={day} data-testid="planning-gantt-send-out-star"
    className="pointer-events-none absolute inset-y-0 z-[1] grid place-items-center text-[14px] text-violet-300"
    style={{ left, width }}>★</span>)}</>;
}
