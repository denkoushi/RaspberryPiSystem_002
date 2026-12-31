import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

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

const snapshotKey = ['mobile-placement', 'haizen-overview', 'snapshot'];

/** 受け取りは表示の種類ごと、控えは1か所。切り替えや失敗のときも、最後に受け取った一覧を出す。 */
export function useHaizenOverview(mode: 'placed' | 'due' | 'material') {
  const client = useQueryClient();
  const { data, dataUpdatedAt } = useQuery<Overview>({ queryKey: snapshotKey, queryFn: skipToken, structuralSharing: false });
  const { isError, isPending, refetch } = useQuery({
    queryKey: ['mobile-placement', 'haizen-overview', mode], refetchInterval: 60_000,
    queryFn: async ({ signal }) => {
      const previous = client.getQueryData<Overview>(snapshotKey);
      const diff = await syncHaizenOverview({
        placed: previous?.placed.versions ?? [],
        ...(mode !== 'placed' && { unplaced: previous?.unplaced?.versions ?? [] }),
        ...(mode === 'material' && { material: previous?.material?.versions ?? [] })
      }, signal);
      client.setQueryData<Overview>(snapshotKey, {
        placed: applyBucketDiff(previous?.placed, diff.placed),
        truncated: diff.placed.truncated,
        unplaced: diff.unplaced ? applyBucketDiff(previous?.unplaced, diff.unplaced) : previous?.unplaced,
        material: diff.material && 'changes' in diff.material
          ? applyBucketDiff(previous?.material, diff.material) : previous?.material,
        materialError: diff.material ? 'error' in diff.material : !!previous?.materialError
      });
      return null;
    }
  });
  return { data, dataUpdatedAt, isError, isPending, refetch };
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
      ? deleteHaizenCurrentPlacement(row.id, row.updatedAt)
      : deleteOrderPlacementBranch(row.id, row.updatedAt),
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
