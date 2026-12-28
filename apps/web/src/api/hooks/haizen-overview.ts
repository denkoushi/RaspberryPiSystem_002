import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { applyBucketDiff, type Snapshot } from '../bucketDiff';
import { deleteHaizenCurrentPlacement, deleteOrderPlacementBranch, getHaizenMaterialView, getMobilePlacementRegisteredShelves, syncHaizenOverview } from '../domains/mobile-placement';

import type { HaizenMaterialArrivalItem, HaizenOverviewRow, HaizenUnplacedPart } from '../domains/mobile-placement';
import type { GrindingPlanningBoardScheduleSource } from '@raspi-system/shared-types';

type Overview = {
  placed: Snapshot<HaizenOverviewRow>;
  truncated: boolean;
  unplaced?: Snapshot<HaizenUnplacedPart>;
  material?: Snapshot<HaizenMaterialArrivalItem>;
  materialError: boolean;
};

export function useHaizenOverview(mode: 'placed' | 'due' | 'material') {
  const client = useQueryClient();
  const queryKey = ['mobile-placement', 'haizen-overview', mode];
  return useQuery<Overview>({
    queryKey, refetchInterval: 60_000, structuralSharing: false,
    placeholderData: previous => previous,
    queryFn: async () => {
      const previous = client.getQueryData<Overview>(queryKey);
      const placed = previous?.placed ?? client.getQueryData<Overview>(
        ['mobile-placement', 'haizen-overview', mode === 'placed' ? 'due' : 'placed']
      )?.placed;
      const diff = await syncHaizenOverview({
        placed: placed?.versions ?? [],
        ...(mode !== 'placed' && { unplaced: previous?.unplaced?.versions ?? [] }),
        ...(mode === 'material' && { material: previous?.material?.versions ?? [] })
      });
      return {
        placed: applyBucketDiff(placed, diff.placed),
        truncated: diff.placed.truncated,
        unplaced: diff.unplaced && applyBucketDiff(previous?.unplaced, diff.unplaced),
        material: diff.material && 'changes' in diff.material
          ? applyBucketDiff(previous?.material, diff.material) : previous?.material,
        materialError: !!diff.material && 'error' in diff.material
      };
    }
  });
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

export function useHaizenMaterialView(scheduleSource: GrindingPlanningBoardScheduleSource) {
  return useQuery({
    queryKey: ['mobile-placement', 'haizen-material-view', scheduleSource],
    queryFn: () => getHaizenMaterialView(scheduleSource),
    refetchInterval: 60_000
  });
}
