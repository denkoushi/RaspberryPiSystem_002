import { useQuery } from '@tanstack/react-query';

import { getPalletTrackingTimeline } from '../client';
import { palletTrackingQueryKeys } from '../queryKeys/palletTracking';

const STALE_MS = 25_000;

export function usePalletTrackingTimeline(params: { from: string; to: string }) {
  // 日付が変わった直後は終了時刻の30秒丸めで「今日」の範囲が空になる。
  const enabled = Date.parse(params.from) < Date.parse(params.to);
  return useQuery({
    enabled,
    queryKey: palletTrackingQueryKeys.timeline(params.from, params.to),
    queryFn: () => getPalletTrackingTimeline(params),
    staleTime: STALE_MS,
    placeholderData: (previous) => enabled ? previous : undefined,
    refetchOnWindowFocus: false
  });
}
