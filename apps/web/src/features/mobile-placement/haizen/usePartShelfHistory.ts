import { normalizePurchaseFhinCdForMatching } from '@raspi-system/slip-match-core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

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
    staleTime: 10 * 60_000
  });
  const kind = slip?.kind;
  const [version, setVersion] = useState<string>();
  useEffect(() => {
    if (!kind) return;
    let active = true;
    const refresh = async () => {
      const versions = await mobileLocalDataStore.versions().catch(() => undefined);
      if (active && versions) setVersion(kind === 'mo' ? versions.schedule?.version
        : JSON.stringify([versions.purchase?.version, versions.purchaseEnrichment?.version]));
    };
    const unsubscribe = mobileLocalDataStore.subscribe(() => void refresh());
    void refresh();
    return () => { active = false; unsubscribe(); };
  }, [kind]);
  const local = useQuery({
    queryKey: ['mobile-placement', 'place-part', kind, slip?.number, version],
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
  const code = normalizePurchaseFhinCdForMatching((slip ? local.data : verifiedCode) ?? '');
  return code ? data?.history?.[code] : undefined;
}
