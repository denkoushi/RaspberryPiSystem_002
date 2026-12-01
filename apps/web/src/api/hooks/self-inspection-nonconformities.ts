import { useQuery } from '@tanstack/react-query';

import { normalizeWorkInstructionPartNumber } from '../../lib/workInstructionRules';
import { getMachineShopNonconformities, getSelfInspectionNonconformities } from '../client';
import { selfInspectionQueryKeys } from '../queryKeys/selfInspection';

export function useSelfInspectionNonconformities(
  partNumber: string | null | undefined,
  options: { enabled?: boolean } = {}
) {
  const normalizedPartNumber = normalizeWorkInstructionPartNumber(partNumber);
  const enabled = Boolean(normalizedPartNumber) && (options.enabled ?? true);

  return useQuery({
    queryKey: selfInspectionQueryKeys.nonconformities(normalizedPartNumber),
    queryFn: ({ signal }) => getSelfInspectionNonconformities(normalizedPartNumber, signal),
    enabled,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    retry: 1
  });
}

const TEN_MINUTES_MS = 10 * 60 * 1000;

export function useMachineShopNonconformities() {
  return useQuery({
    queryKey: selfInspectionQueryKeys.machineShopNonconformities,
    queryFn: ({ signal }) => getMachineShopNonconformities(signal),
    refetchInterval: TEN_MINUTES_MS,
    staleTime: TEN_MINUTES_MS,
    refetchOnWindowFocus: false,
    retry: 1
  });
}
