import { useQuery } from '@tanstack/react-query';

import { mobileLocalDataStore } from '../local-data/mobileLocalDataStore';
import { mobilePlacementQueryKeys } from '../mobilePlacementQueryKeys';
import { getCachedPartShelfHistory, readCachedPartShelfHistory } from '../shelfListCache';

export function usePartShelfHistory(slip: { kind: 'mo' | 'po'; number: string } | null, verifiedCode?: string) {
  const { data } = useQuery({
    queryKey: mobilePlacementQueryKeys.partShelfHistory,
    queryFn: getCachedPartShelfHistory,
    initialData: readCachedPartShelfHistory,
    initialDataUpdatedAt: 0,
    networkMode: 'always',
    retry: false,
    staleTime: 60_000
  });
  const local = useQuery({
    queryKey: ['mobile-placement', 'place-part', slip?.kind, slip?.number],
    enabled: Boolean(slip?.number),
    networkMode: 'always',
    retry: false,
    queryFn: async () => {
      if (!slip?.number) return null;
      if (slip.kind === 'mo') {
        const [row] = await mobileLocalDataStore.listScheduleByProductNo(slip.number);
        return row?.fhincd ?? null;
      }
      const purchase = await mobileLocalDataStore.lookupPurchase(slip.number);
      return purchase?.rows[0]?.purchasePartCodeRaw ?? null;
    }
  });
  const code = (slip ? local.data : verifiedCode)?.trim();
  return code ? data?.history?.[code] : undefined;
}
