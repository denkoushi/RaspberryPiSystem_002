import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';

import { deletePalletPartLink, getPalletPartLinks, savePalletPartLink } from '../../api/client';

import { partsByObject } from './palletTrackingDraw';

import type { PalletPartInput, PalletTrackingObject } from '../../api/client';

const LINKS = ['pallet-tracking', 'part-links'] as const;

export function usePalletPartLinks(objects: PalletTrackingObject[], refreshMs: number) {
  const client = useQueryClient();
  const ids = useMemo(() => objects.map(object => object.id).sort(), [objects]);
  const query = useQuery({
    queryKey: [...LINKS, ids], queryFn: () => getPalletPartLinks(ids),
    enabled: ids.length > 0, refetchInterval: refreshMs
  });
  const parts = useMemo(() => partsByObject(query.data ?? []), [query.data]);
  const change = useMutation({
    mutationFn: async (value: PalletPartInput | string) => {
      if (typeof value === 'string') await deletePalletPartLink(value);
      else await savePalletPartLink(value);
    },
    onSettled: () => client.invalidateQueries({ queryKey: LINKS })
  });
  return { parts, change: change.mutate, failed: query.isError || change.isError };
}
