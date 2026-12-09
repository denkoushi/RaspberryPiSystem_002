import { useMemo } from 'react';

import { useKioskDScheduleMinutes } from '../../../../api/hooks/production-schedule/d-schedule-minutes';
import { DScheduleMinutesContext } from '../../productionSchedule/DScheduleMinutesContext';
import { usePlanningBoardQueryData } from '../usePlanningBoardQueryData';

import { usePlanningBoardOffline } from './planningBoardOfflineContext';
import { useOfflineDScheduleMinutes } from './planningBoardOfflineQueries';

import type { ReactNode } from 'react';

export function PlanningBoardOfflineMinutesProvider({ dueSource, children }: { dueSource: 'excel' | 'scaw'; children: ReactNode }) {
  const { enabled } = usePlanningBoardOffline();
  const offlineMinutes = useOfflineDScheduleMinutes();
  const onlineMinutes = useKioskDScheduleMinutes(!enabled);
  const { data } = enabled ? offlineMinutes : onlineMinutes;
  const rows = usePlanningBoardQueryData(data?.rows);
  const value = useMemo(() => ({ dueSource, rows: new Map(rows?.map((row) => [row.fseiban, row])), latestReceivedAt: data?.latestReceivedAt }), [dueSource, rows, data?.latestReceivedAt]);
  return <DScheduleMinutesContext.Provider value={value}>{children}</DScheduleMinutesContext.Provider>;
}
