import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useRef } from 'react';

import { serverAnswered } from '../../features/mobile-placement/connectivity';
import { getScheduleSeiban, getScheduleSeibans, type ScheduleSeibanView } from '../domains/schedule-seibans';

import { readSavedSchedule, saveSchedule } from './scheduleSeibanStorage';

export const scheduleSeibanQueryKey = ['mobile-placement', 'schedule-seibans'] as const;

/** No HTTP answer came back: the link dropped or the request timed out. */
export const isConnectionFailure = (error: unknown) => Boolean(error) && !serverAnswered(error);

/** Stays true while a query without content tries again, because TanStack Query clears its error meanwhile. */
export function useDisconnected({ error, isPending, errorUpdateCount }: Pick<UseQueryResult, 'error' | 'isPending' | 'errorUpdateCount'>) {
  const last = useRef(false);
  if (!isPending || errorUpdateCount === 0) last.current = isConnectionFailure(error);
  return last.current;
}

/** Shows the copy saved on the device at once; a dropped link is reported without retries, and the next poll tries again. */
function savedScheduleOptions<T>(id: string, fetch: () => Promise<T>) {
  return {
    queryFn: async () => {
      const data = await fetch();
      saveSchedule(id, data);
      return data;
    },
    initialData: () => readSavedSchedule<T>(id)?.data,
    initialDataUpdatedAt: () => readSavedSchedule<T>(id)?.savedAt,
    refetchInterval: 60_000,
    networkMode: 'always' as const,
    refetchOnReconnect: true,
    retry: (count: number, error: Error) => !isConnectionFailure(error) && count < 3
  };
}

export function useScheduleSeibans(view: ScheduleSeibanView = { source: 'both', range: 'all' }) {
  return useQuery({ queryKey: [...scheduleSeibanQueryKey, view], ...savedScheduleOptions(`list:${view.source}:${view.range}`, () => getScheduleSeibans(view)) });
}

export function useScheduleSeiban(fseiban?: string) {
  return useQuery({ queryKey: [...scheduleSeibanQueryKey, fseiban], enabled: Boolean(fseiban), ...savedScheduleOptions(`detail:${fseiban}`, () => getScheduleSeiban(fseiban!)) });
}
