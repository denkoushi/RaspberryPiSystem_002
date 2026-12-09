import { createContext, useContext, useMemo, type ReactNode } from 'react';

import { useKioskDScheduleMinutes, type DScheduleMinutesExtras, type DScheduleMinutesReceivedAt } from '../../../api/hooks/production-schedule/d-schedule-minutes';
import { usePlanningBoardQueryData } from '../grindingPlanningBoard/usePlanningBoardQueryData';

export type BoardDueSource = 'excel' | 'scaw';
export type DScheduleMinutesData = { rows: DScheduleMinutesExtras[]; latestReceivedAt?: DScheduleMinutesReceivedAt };
export const DScheduleMinutesContext = createContext<{ dueSource: BoardDueSource; rows: ReadonlyMap<string, DScheduleMinutesExtras>; latestReceivedAt?: DScheduleMinutesReceivedAt }>({ dueSource: 'excel', rows: new Map() });

export function DScheduleMinutesValueProvider({ dueSource, data, children }: { dueSource: BoardDueSource; data?: DScheduleMinutesData; children: ReactNode }) {
  const rows = usePlanningBoardQueryData(data?.rows);
  const value = useMemo(() => ({ dueSource, rows: new Map(rows?.map((row) => [row.fseiban, row])), latestReceivedAt: data?.latestReceivedAt }), [dueSource, rows, data?.latestReceivedAt]);
  return <DScheduleMinutesContext.Provider value={value}>{children}</DScheduleMinutesContext.Provider>;
}

export function DScheduleMinutesProvider({ dueSource, children }: { dueSource: BoardDueSource; children: ReactNode }) {
  const query = useKioskDScheduleMinutes();
  return <DScheduleMinutesValueProvider dueSource={dueSource} data={query.data}>{children}</DScheduleMinutesValueProvider>;
}

export function useDScheduleMinutesExtras(fseiban: string) {
  const { dueSource, rows } = useContext(DScheduleMinutesContext);
  return { extras: rows.get(fseiban), dueSource };
}

export function useDScheduleMinutesReceivedDates() {
  return useContext(DScheduleMinutesContext).latestReceivedAt;
}

export function DScheduleMinutesChips({ extras, dueSource, large = false }: { extras: DScheduleMinutesExtras; dueSource: BoardDueSource; large?: boolean }) {
  return <>
    {dueSource === 'excel' && extras.outsourceMarks.length > 0 && <span className="font-mono font-bold text-amber-300">({extras.outsourceMarks.join('')})</span>}
    {extras.surfaceSendOutDates.map(({ date, note }, index) => <span key={`${date}:${index}`} className={`rounded bg-violet-500/25 px-1 font-mono ${large ? 'text-[13px]' : 'text-[10px]'} font-bold text-violet-100`}>
      ★{Number(date.slice(5, 7))}/{Number(date.slice(8, 10))}{note && <span className="font-sans font-normal text-violet-200/80">{note}</span>}
    </span>)}
  </>;
}
