import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { useEffect, useMemo, useState } from 'react';

import { deletePalletPartLink, getPalletPartLinks, savePalletPartLink } from '../../api/client';

import { partsByObject } from './palletTrackingDraw';

import type { PalletPartInput, PalletTrackingObject } from '../../api/client';

const LINKS = ['pallet-tracking', 'part-links'] as const;

export function usePalletPartLinks(objects: PalletTrackingObject[], refreshMs: number, atMs?: number) {
  const client = useQueryClient();
  const ids = useMemo(() => objects.map(object => object.id).sort(), [objects]);
  const query = useQuery({
    queryKey: [...LINKS, ids], queryFn: () => getPalletPartLinks(ids),
    placeholderData: keepPreviousData,
    enabled: ids.length > 0, refetchInterval: refreshMs
  });
  const parts = useMemo(() => partsByObject(query.data ?? [], atMs), [query.data, atMs]);
  const [failure, setFailure] = useState<string | null>(null);
  const communicationError = '結び付けの通信に失敗しました';
  useEffect(() => {
    if (query.isError) setFailure(communicationError);
  }, [query.isError, query.errorUpdatedAt]);
  useEffect(() => {
    if (!failure) return;
    const timer = window.setTimeout(() => setFailure(null), 4000);
    return () => window.clearTimeout(timer);
  }, [failure]);
  const change = useMutation({
    mutationFn: async (value: PalletPartInput | string) => {
      if (typeof value === 'string') await deletePalletPartLink(value);
      else await savePalletPartLink(value);
    },
    onSuccess: () => setFailure(null),
    onError: (error, value) => {
      const missing = typeof value === 'string' ? '結び付けが見つかりません' : 'パレットが見つかりません';
      setFailure(isAxiosError(error) && error.response?.status === 404 ? missing : communicationError);
    },
    onSettled: () => client.invalidateQueries({ queryKey: LINKS })
  });
  return { parts, change: change.mutate, failure };
}
