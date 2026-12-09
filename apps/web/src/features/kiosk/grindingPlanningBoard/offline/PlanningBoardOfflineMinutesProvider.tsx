import { useKioskDScheduleMinutes } from '../../../../api/hooks/production-schedule/d-schedule-minutes';
import { DScheduleMinutesValueProvider } from '../../productionSchedule/DScheduleMinutesContext';

import { usePlanningBoardOffline } from './planningBoardOfflineContext';
import { useOfflineDScheduleMinutes } from './planningBoardOfflineQueries';

import type { ReactNode } from 'react';

export function PlanningBoardOfflineMinutesProvider({ dueSource, children }: { dueSource: 'excel' | 'scaw'; children: ReactNode }) {
  const { enabled } = usePlanningBoardOffline();
  const offlineMinutes = useOfflineDScheduleMinutes();
  const onlineMinutes = useKioskDScheduleMinutes(!enabled);
  const { data } = enabled ? offlineMinutes : onlineMinutes;
  return <DScheduleMinutesValueProvider dueSource={dueSource} data={data}>{children}</DScheduleMinutesValueProvider>;
}
