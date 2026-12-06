import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';

import { getKioskSameModelResourceGroups, replaceKioskSameModelResourceGroups, getKioskGrindingPlanningBoardResourceMinutes, updateKioskGrindingPlanningBoardResourceMinutesSource, updateKioskGrindingPlanningBoardResourcePartMinutes } from '../../client';
import { planningBoardDataQueries, productionScheduleQueryKeys } from '../../queryKeys/productionSchedule';

import type { GrindingPlanningBoardResourceMinutesResponse as Settings, GrindingPlanningBoardResourceMinutesSourceRequest as Source, GrindingPlanningBoardResourcePartMinutesRequest as Value } from '@raspi-system/shared-types';
import type { QueryClient } from '@tanstack/react-query';

const key = productionScheduleQueryKeys.planningBoardResourceMinutesAll;
// Preserve refresh requests when a later optimistic save cancels the fetch.
const needsRefresh = new WeakSet<QueryClient>();
const empty: Settings = { ownSourceResourceCds: [], values: [] };
// The board stays open for days; pick up edits made on other kiosks.
export const PLANNING_BOARD_SETTINGS_REFETCH_MS = 60_000;
export function useKioskGrindingPlanningBoardResourceMinutes(enabled: boolean) {
  return useQuery({ queryKey: key, queryFn: getKioskGrindingPlanningBoardResourceMinutes, enabled, staleTime: 10 * 60_000, refetchInterval: PLANNING_BOARD_SETTINGS_REFETCH_MS });
}
function targetResourceCds(settings: Settings, resourceCd: string) {
  return settings.sameModelResourceGroups?.find((group) => group.resourceCds.includes(resourceCd))?.resourceCds ?? [resourceCd];
}
function mergeTarget(current: Settings, next: Settings, payload: Source | Value): Settings {
  const resourceCds = [...new Set([...targetResourceCds(current, payload.resourceCd), ...targetResourceCds(next, payload.resourceCd)])];
  const metadata = { siteKey: next.siteKey ?? current.siteKey, sameModelResourceGroups: next.sameModelResourceGroups ?? current.sameModelResourceGroups };
  if ('source' in payload) return { ...current, ...metadata, ownSourceResourceCds: [
    ...current.ownSourceResourceCds.filter((cd) => !resourceCds.includes(cd)),
    ...next.ownSourceResourceCds.filter((cd) => resourceCds.includes(cd))
  ] };
  const matches = (value: Settings['values'][number]) => resourceCds.includes(value.resourceCd) && value.fhincd === payload.fhincd;
  return { ...current, ...metadata, values: [...current.values.filter((value) => !matches(value)), ...next.values.filter(matches)] };
}
function useUpdateMinutes<T extends Source | Value>(mutationFn: (payload: T) => Promise<Settings>, scope: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn, scope: { id: scope },
    onMutate: async (payload) => {
      if (client.isFetching({ queryKey: key })) needsRefresh.add(client);
      await client.cancelQueries({ queryKey: key });
      const previous = client.getQueryData<Settings>(key) ?? empty;
      const next: Settings = 'source' in payload
        ? { ...empty, ownSourceResourceCds: payload.source === 'own' ? targetResourceCds(previous, payload.resourceCd) : [] }
        : { ...empty, values: payload.perUnitMinutes === null ? [] : targetResourceCds(previous, payload.resourceCd).map((resourceCd) => ({ resourceCd, fhincd: (payload as Value).fhincd, setupMinutes: (payload as Value).setupMinutes, ops: (payload as Value).ops, perUnitMinutes: (payload as Value).perUnitMinutes! })) };
      client.setQueryData<Settings>(key, (current = empty) => mergeTarget(current, next, payload));
      return { previous };
    },
    onError: (error, payload, context) => {
      client.setQueryData<Settings>(key, (current = empty) => mergeTarget(current, context?.previous ?? empty, payload));
      if (isAxiosError(error) && error.response && error.response.status >= 400 && error.response.status < 500) {
        needsRefresh.add(client);
        void client.invalidateQueries({ queryKey: key });
      }
    },
    onSuccess: (response, payload) => {
      client.setQueryData<Settings>(key, (current = empty) => mergeTarget(current, response, payload));
      if ('perUnitMinutes' in payload && payload.perUnitMinutes !== null) {
        client.setQueryData<Settings>(key, (current = empty) => mergeTarget(current, response, { resourceCd: payload.resourceCd, source: 'own' }));
      }
      if (needsRefresh.has(client) || client.isFetching({ queryKey: key })) {
        needsRefresh.delete(client);
        void client.invalidateQueries({ queryKey: key });
      }
      void client.invalidateQueries(planningBoardDataQueries);
      void client.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardLoadAll });
    }
  });
}
export function useUpdateKioskGrindingPlanningBoardResourceMinutesSource() {
  return useUpdateMinutes(updateKioskGrindingPlanningBoardResourceMinutesSource, 'planning-board-minutes-source');
}
export function useUpdateKioskGrindingPlanningBoardResourcePartMinutes(resourceCd: string, fhincd: string, siteKey?: string) {
  const client = useQueryClient();
  const settings = client.getQueryData<Settings>(key) ?? empty;
  const representative = [...targetResourceCds(settings, resourceCd)].sort()[0];
  return useUpdateMinutes(updateKioskGrindingPlanningBoardResourcePartMinutes, `planning-board-minutes:${siteKey ?? settings.siteKey ?? ''}:${representative}:${fhincd}`);
}

const groupsKey = ['kiosk-same-model-resource-groups'] as const;
export function useKioskSameModelResourceGroups(enabled: boolean) {
  return useQuery({ queryKey: groupsKey, queryFn: getKioskSameModelResourceGroups, enabled, refetchInterval: PLANNING_BOARD_SETTINGS_REFETCH_MS });
}
export function useReplaceKioskSameModelResourceGroups() {
  const client = useQueryClient();
  return useMutation({ mutationFn: replaceKioskSameModelResourceGroups, onSuccess: async (response) => {
    client.setQueryData(groupsKey, response);
    await Promise.all([
      client.invalidateQueries({ queryKey: key }),
      client.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardAll })
    ]);
  } });
}
