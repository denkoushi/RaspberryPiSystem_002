import { useQuery } from '@tanstack/react-query';

import { getPalletTrackingTimeline } from '../client';
import { palletTrackingQueryKeys } from '../queryKeys/palletTracking';

const STALE_MS = 25_000;

export function usePalletTrackingTimeline(params: { from: string; to: string }) {
  return useQuery({
    queryKey: palletTrackingQueryKeys.timeline(params.from, params.to),
    queryFn: () => getPalletTrackingTimeline(params),
    staleTime: STALE_MS,
    placeholderData: (previous) => previous,
    refetchOnWindowFocus: false
  });
}
