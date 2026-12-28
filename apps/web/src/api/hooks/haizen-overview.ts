import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useBucketQuery } from '../bucketDiff';
import { deleteHaizenCurrentPlacement, deleteOrderPlacementBranch, getHaizenMaterialArrival, getHaizenMaterialView, getHaizenOverview, getHaizenUnplacedParts, getMobilePlacementRegisteredShelves } from '../domains/mobile-placement';

import type { HaizenOverviewRow } from '../domains/mobile-placement';
import type { GrindingPlanningBoardScheduleSource } from '@raspi-system/shared-types';

export function useHaizenOverview() {
  return useQuery({ queryKey: ['mobile-placement', 'haizen-overview'], queryFn: getHaizenOverview, refetchInterval: 60_000 });
}

export function useHaizenShelves() {
  return useQuery({ queryKey: ['mobile-placement', 'registered-shelves'], queryFn: getMobilePlacementRegisteredShelves, refetchInterval: 60_000 });
}

export function useDeleteOrderPlacementBranch() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteOrderPlacementBranch(id),
    onSuccess: () => client.invalidateQueries({ queryKey: ['mobile-placement', 'haizen-overview'] })
  });
}

export function useDeleteHaizenPlacement() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (row: HaizenOverviewRow) => row.source === 'zero2w'
      ? deleteHaizenCurrentPlacement(row.id)
      : deleteOrderPlacementBranch(row.id),
    onSuccess: () => client.invalidateQueries({ queryKey: ['mobile-placement', 'haizen-overview'] })
  });
}

export function useHaizenUnplacedParts(enabled: boolean) {
  return useBucketQuery(['mobile-placement', 'haizen-overview', 'unplaced-parts'], getHaizenUnplacedParts, enabled);
}

export function useHaizenMaterialView(scheduleSource: GrindingPlanningBoardScheduleSource) {
  return useQuery({
    queryKey: ['mobile-placement', 'haizen-material-view', scheduleSource],
    queryFn: () => getHaizenMaterialView(scheduleSource),
    refetchInterval: 60_000
  });
}

export function useHaizenMaterialArrival(enabled: boolean) {
  return useBucketQuery(['mobile-placement', 'haizen-overview', 'material-arrival'], getHaizenMaterialArrival, enabled);
}
