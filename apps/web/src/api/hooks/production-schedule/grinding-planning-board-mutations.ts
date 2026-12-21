import { useMutation, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';

import {
  splitKioskSessakuPieceOps,
  mergeKioskSessakuPieceOps,
  splitKioskSessakuPieces,
  mergeKioskSessakuPieces,
  setKioskSessakuPieceCompletion,
  setKioskSessakuPieceOpCompletion,
  updateKioskGrindingPlanningBoardResourceCapacity,
  updateKioskGrindingPlanningBoardArrival,
  updateKioskGrindingPlanningBoardFirstProcessArrival,
  updateKioskGrindingPlanningBoardOverrides,
  updateKioskGrindingPlanningBoardPins,
  updateKioskGrindingPlanningBoardRank,
  updateKioskGrindingPlanningBoardResourceOrder,
  updateKioskGrindingPlanningBoardResourceMove,
  updateKioskGrindingPlanningBoardResourceOrderBulk,
  updateKioskGrindingPlanningBoardSeibanOrder,
  updateKioskGrindingPlanningBoardSeibanChecks,
  updateKioskGrindingPlanningBoardDueScope
} from '../../client';
import { configureKioskSessakuPieceOps, clearKioskSessakuPieceOps } from '../../domains/production-schedule/grinding-planning-board';
import { planningBoardDataQueries, productionScheduleQueryKeys } from '../../queryKeys/productionSchedule';

import type {
  SessakuPieceOpsConfigureRequest,
  SessakuPieceOpsClearRequest,
  SessakuPieceOpSplitRequest,
  SessakuPieceOpMergeRequest,
  SessakuPiecesSplitRequest,
  SessakuPiecesMergeRequest,
  SessakuPieceCompletionRequest,
  GrindingPlanningBoardFirstProcessArrivalRequest,
  GrindingPlanningBoardArrivalRequest,
  GrindingPlanningBoardResourceCapacityRequest,
  GrindingPlanningBoardResourceCapacityResponse,
  GrindingPlanningBoardOverridesRequest,
  GrindingPlanningBoardRankRequest,
  GrindingPlanningBoardRankResponse,
  GrindingPlanningBoardResourceOrderRequest,
  GrindingPlanningBoardResourceMoveRequest,
  GrindingPlanningBoardResourceOrderBulkRequest,
  GrindingPlanningBoardPinsRequest,
  GrindingPlanningBoardResourceOrderResponse,
  GrindingPlanningBoardSeibanChecksRequest,
  GrindingPlanningBoardDueScopeRequest
} from '@raspi-system/shared-types';

const planningBoardCapacityKey = productionScheduleQueryKeys.planningBoardResourceCapacityAll;

type PlanningBoardDueSource = 'excel' | 'scaw';

// Sends the board's due source only when the terminal set one, so the API keeps its 'excel' default otherwise.
function withDueSource<T extends object>(payload: T, dueSource: PlanningBoardDueSource | undefined): T & { dueSource?: PlanningBoardDueSource } {
  return dueSource == null ? payload : { ...payload, dueSource };
}
export function useUpdateKioskGrindingPlanningBoardOverrides(options?: { invalidateOnSuccess?: boolean; dueSource?: PlanningBoardDueSource }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: GrindingPlanningBoardOverridesRequest) => updateKioskGrindingPlanningBoardOverrides(withDueSource(payload, options?.dueSource)),
    onSuccess: () => {
      if (options?.invalidateOnSuccess === false) return;
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardAll });
    }
  });
}

export function useUpdateKioskGrindingPlanningBoardPins(options?: { invalidateOnSuccess?: boolean; dueSource?: PlanningBoardDueSource }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: GrindingPlanningBoardPinsRequest) => updateKioskGrindingPlanningBoardPins(withDueSource(payload, options?.dueSource)),
    onSuccess: () => {
      if (options?.invalidateOnSuccess === false) return;
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardAll });
    }
  });
}

export function useUpdateKioskGrindingPlanningBoardRank(options?: { invalidateOnSuccess?: boolean; dueSource?: PlanningBoardDueSource }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: GrindingPlanningBoardRankRequest) => updateKioskGrindingPlanningBoardRank(withDueSource(payload, options?.dueSource)),
    onSuccess: (_result: GrindingPlanningBoardRankResponse) => {
      if (options?.invalidateOnSuccess === false) return;
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardAll });
    }
  });
}

export function useUpdateKioskGrindingPlanningBoardResourceOrder(options?: { invalidateOnSuccess?: boolean; dueSource?: PlanningBoardDueSource }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: GrindingPlanningBoardResourceOrderRequest) => updateKioskGrindingPlanningBoardResourceOrder(withDueSource(payload, options?.dueSource)),
    onSuccess: (_result: GrindingPlanningBoardResourceOrderResponse) => {
      if (options?.invalidateOnSuccess === false) return;
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardAll });
    }
  });
}

export function useUpdateKioskGrindingPlanningBoardResourceMove(options?: { invalidateOnSuccess?: boolean; dueSource?: PlanningBoardDueSource }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: GrindingPlanningBoardResourceMoveRequest) => updateKioskGrindingPlanningBoardResourceMove(withDueSource(payload, options?.dueSource)),
    onSuccess: () => {
      if (options?.invalidateOnSuccess === false) return;
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardAll });
    }
  });
}

export function useUpdateKioskGrindingPlanningBoardResourceOrderBulk(options?: { invalidateOnSuccess?: boolean; dueSource?: PlanningBoardDueSource }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: GrindingPlanningBoardResourceOrderBulkRequest) => updateKioskGrindingPlanningBoardResourceOrderBulk(withDueSource(payload, options?.dueSource)),
    onSuccess: (_result: GrindingPlanningBoardResourceOrderResponse) => {
      if (options?.invalidateOnSuccess === false) return;
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardAll });
    }
  });
}

export function useUpdateKioskGrindingPlanningBoardSeibanOrder(options?: { invalidateOnSuccess?: boolean }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof updateKioskGrindingPlanningBoardSeibanOrder>[0]) => updateKioskGrindingPlanningBoardSeibanOrder(payload),
    onSuccess: () => {
      if (options?.invalidateOnSuccess === false) return;
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardAll });
    }
  });
}

export function useUpdateKioskGrindingPlanningBoardSeibanChecks(options?: { invalidateOnSuccess?: boolean }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: GrindingPlanningBoardSeibanChecksRequest) => updateKioskGrindingPlanningBoardSeibanChecks(payload),
    onSuccess: () => {
      if (options?.invalidateOnSuccess === false) return;
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardAll });
    }
  });
}

export function useUpdateKioskGrindingPlanningBoardDueScope(options?: { invalidateOnSuccess?: boolean; dueSource?: PlanningBoardDueSource }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      fseiban,
      payload
    }: {
      fseiban: string;
      payload: GrindingPlanningBoardDueScopeRequest;
    }) => updateKioskGrindingPlanningBoardDueScope(fseiban, withDueSource(payload, options?.dueSource)),
    onSuccess: (_data, variables) => {
      if (options?.invalidateOnSuccess === false) return;
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardDueDetail(variables.fseiban) });
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardAll });
    }
  });
}

export function useUpdateKioskGrindingPlanningBoardResourceCapacity(options?: { invalidateOnSuccess?: boolean }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: GrindingPlanningBoardResourceCapacityRequest) => updateKioskGrindingPlanningBoardResourceCapacity(payload),
    onMutate: async ({ resourceCd, dailyHours, runsThroughBreaks, unitSplitEnabled }) => {
      await queryClient.cancelQueries({ queryKey: planningBoardCapacityKey });
      const previous = queryClient.getQueryData<GrindingPlanningBoardResourceCapacityResponse>(planningBoardCapacityKey);
      const flags = { ...previous?.unitSplitEnabledByResource };
      if (unitSplitEnabled === null) delete flags[resourceCd];
      else if (typeof unitSplitEnabled === 'boolean') flags[resourceCd] = unitSplitEnabled;
      queryClient.setQueryData<GrindingPlanningBoardResourceCapacityResponse>(planningBoardCapacityKey, {
        ...previous,
        ...(unitSplitEnabled !== undefined ? { unitSplitEnabledByResource: flags } : {}),
        dailyHoursByResource: { ...previous?.dailyHoursByResource, ...(dailyHours !== undefined ? { [resourceCd]: dailyHours } : {}) },
        runsThroughBreaksResources: runsThroughBreaks === undefined ? previous?.runsThroughBreaksResources ?? []
          : [...(previous?.runsThroughBreaksResources ?? []).filter((resource) => resource !== resourceCd), ...(runsThroughBreaks ? [resourceCd] : [])]
      });
      return { previous };
    },
    onError: (_error, _variables, context) => {
      queryClient.setQueryData(planningBoardCapacityKey, context?.previous ?? { dailyHoursByResource: {}, runsThroughBreaksResources: [] });
    },
    onSuccess: (response, variables) => {
      // A periodic fetch that started before this save would overwrite the saved value with an older one.
      const refetching = queryClient.isFetching({ queryKey: planningBoardCapacityKey }) > 0;
      queryClient.setQueryData(planningBoardCapacityKey, response);
      if (refetching) void queryClient.invalidateQueries({ queryKey: planningBoardCapacityKey });
      if (variables.unitSplitEnabled !== undefined && options?.invalidateOnSuccess !== false) {
        // This prefix includes both board and load queries.
        void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardAll });
      }
    }
  });
}

export function useUpdateKioskGrindingPlanningBoardArrival(dueSource?: PlanningBoardDueSource) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: GrindingPlanningBoardArrivalRequest & { recorded: boolean }) => updateKioskGrindingPlanningBoardArrival(withDueSource(payload, dueSource)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardAll });
    }
  });
}

export function useKioskSessakuPieceMutations(dueSource?: PlanningBoardDueSource, boardManaged = false) {
  const client = useQueryClient();
  const onSuccess = () => {
    if (!boardManaged) {
      void client.invalidateQueries({ ...planningBoardDataQueries, refetchType: 'none' });
      void client.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardLoadAll });
    }
  };
  const split = useMutation({ mutationFn: (payload: SessakuPiecesSplitRequest) => splitKioskSessakuPieces(withDueSource(payload, dueSource)), retry: false, onSuccess });
  const merge = useMutation({ mutationFn: (payload: SessakuPiecesMergeRequest) => mergeKioskSessakuPieces(withDueSource(payload, dueSource)), retry: false, onSuccess });
  const completion = useMutation({ mutationFn: ({ pieceId, ...payload }: SessakuPieceCompletionRequest & { pieceId: string }) =>
    setKioskSessakuPieceCompletion(pieceId, withDueSource(payload, dueSource)), retry: false, onSuccess });
  const opCompletion = useMutation({ mutationFn: ({ pieceId, opNo, ...payload }: SessakuPieceCompletionRequest & { pieceId: string; opNo: number }) =>
    setKioskSessakuPieceOpCompletion(pieceId, opNo, withDueSource(payload, dueSource)), retry: false, onSuccess });
  const opSplit = useMutation({ mutationFn: (payload: SessakuPieceOpSplitRequest) => splitKioskSessakuPieceOps(withDueSource(payload, dueSource)), retry: false, onSuccess });
  const opMerge = useMutation({ mutationFn: (payload: SessakuPieceOpMergeRequest) => mergeKioskSessakuPieceOps(withDueSource(payload, dueSource)), retry: false, onSuccess });
  return { split, merge, completion, opCompletion, opSplit, opMerge };
}

export function useUpdateKioskGrindingPlanningBoardFirstProcessArrival(dueSource?: PlanningBoardDueSource) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: GrindingPlanningBoardFirstProcessArrivalRequest) => updateKioskGrindingPlanningBoardFirstProcessArrival(withDueSource(payload, dueSource)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardAll });
    }
  });
}

export function useConfigureKioskSessakuPieceOps(dueSource?: PlanningBoardDueSource, boardManaged = false) {
  const client = useQueryClient();
  const invalidateBoard = () => {
    void client.invalidateQueries({
      ...planningBoardDataQueries, ...(boardManaged ? { refetchType: 'none' as const } : {})
    });
    void client.invalidateQueries({ queryKey: productionScheduleQueryKeys.planningBoardResourceMinutesAll });
    if (!boardManaged) void client.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardLoadAll });
  };
  return useMutation({ retry: false,
    mutationFn: (payload: SessakuPieceOpsConfigureRequest | SessakuPieceOpsClearRequest) => 'minutes' in payload
      ? configureKioskSessakuPieceOps({ ...payload, dueSource }) : clearKioskSessakuPieceOps({ ...payload, dueSource }),
    onError: (error) => { if (isAxiosError(error) && error.response?.status === 409) invalidateBoard(); },
    onSuccess: invalidateBoard
  });
}
