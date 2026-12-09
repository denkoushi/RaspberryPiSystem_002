import { useQuery } from '@tanstack/react-query';

import { api } from '../../http';

export type DScheduleMinutesExtras = {
  fseiban: string;
  outsourceMarks: string[];
  surfaceSendOutDates: Array<{ date: string; note: string | null }>;
  memo: string | null;
};

export type DScheduleMinutesReceivedAt = { D_COMPANY: string | null; INTERNAL: string | null };
export type DScheduleMinutesData = { rows: DScheduleMinutesExtras[]; latestReceivedAt?: DScheduleMinutesReceivedAt };

export function useKioskDScheduleMinutes(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['kiosk-production-schedule', 'd-schedule-minutes'],
    queryFn: async () => (await api.get<DScheduleMinutesData>('/kiosk/production-schedule/d-schedule-minutes')).data,
    refetchInterval: 30000,
    refetchOnWindowFocus: false
  });
}
