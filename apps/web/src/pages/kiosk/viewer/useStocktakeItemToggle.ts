import { stocktakePartMatchKey } from '@raspi-system/slip-match-core';
import { useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { useCallback, useMemo, useRef, useState } from 'react';

import {
  addStocktakeTargetAtShelf, deleteStocktakeTargetIfBlank, stocktakeErrorMessage, stocktakeTargetsQuery, viewerStocktakeTargetKeysQuery,
  type StocktakeTargetKey
} from '../../../api/domains/stocktake';
import { isLocalLinkOffline } from '../../../features/mobile-placement/connectivity';
import { updateStocktakeTargetsCache } from '../../../features/stocktake/stocktakeCache';
import { findStocktakeTargetOf, hasStocktakePart } from '../../../features/stocktake/stocktakeItemTarget';

import type { HaizenOverviewRow } from '../../../api/domains/mobile-placement';

const queryKey = stocktakeTargetsQuery.queryKey;
const keysQueryKey = viewerStocktakeTargetKeysQuery.queryKey;
const itemKey = (row: HaizenOverviewRow) => JSON.stringify([stocktakePartMatchKey(row), row.shelfCodeRaw.toUpperCase()]);
const upsert = <T extends StocktakeTargetKey>(records: T[], saved: T) => records.some(record => record.id === saved.id)
  ? records.map(record => record.id === saved.id ? saved : record) : [...records, saved];

/** Puts a placed part on the stocktake list or takes it off again, keeping the cached list in step. */
export function useStocktakeItemToggle(targets: StocktakeTargetKey[] | undefined, onError: (text: string) => void, keysOnly = false) {
  const client = useQueryClient();
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const running = useRef(new Set<string>());

  const toggle = useCallback(async (row: HaizenOverviewRow) => {
    const key = itemKey(row);
    if (!targets || !hasStocktakePart(row) || running.current.has(key)) return;
    running.current.add(key);
    setPending(new Set(running.current));
    try {
      if (isLocalLinkOffline()) { onError('オフラインです'); return; }
      const known = client.getQueryData(keysOnly ? keysQueryKey : queryKey)?.targets ?? targets;
      const existing = findStocktakeTargetOf(known, row);
      if (existing?.shelfCodeRaw) {
        try {
          await deleteStocktakeTargetIfBlank(existing.id);
        } catch (failure) {
          if (!isAxiosError(failure) || failure.response?.status !== 404) throw failure;
        }
        await client.cancelQueries({ queryKey: keysOnly ? keysQueryKey : queryKey, exact: true });
        // 取り込んだ対象は消えずに棚から外れるだけ。
        if (client.getQueryData(queryKey)) {
          updateStocktakeTargetsCache(client, records => records.flatMap(record => {
            if (record.id !== existing.id) return [record];
            return record.listed ? [{ ...record, shelfCodeRaw: null, shelfName: null }] : [];
          }));
        }
        // The keys do not carry listed. Read the saved result to tell removal from unlinking.
        if (keysOnly) {
          // The full list is not polled on the shelf list: mark it so 棚卸 reads it again when opened.
          void client.invalidateQueries({ queryKey, exact: true, refetchType: 'none' });
          await client.invalidateQueries({ queryKey: keysQueryKey });
        } else {
          await client.invalidateQueries({ queryKey: keysQueryKey });
        }
      } else {
        const saved = await addStocktakeTargetAtShelf({ fseiban: row.fseiban, fhincd: row.fhincd, shelfCodeRaw: row.shelfCodeRaw });
        await client.cancelQueries({ queryKey: keysOnly ? keysQueryKey : queryKey, exact: true });
        if (client.getQueryData(queryKey)) updateStocktakeTargetsCache(client, records => upsert(records, saved));
        const { id, fseiban, fhincd, shelfCodeRaw } = saved;
        client.setQueryData(keysQueryKey, old => old && { ...old, targets: upsert(old.targets, { id, fseiban, fhincd, shelfCodeRaw }) });
        // The full list may be minutes old on the shelf list: still read it again when 棚卸 opens.
        if (keysOnly) void client.invalidateQueries({ queryKey, exact: true, refetchType: 'none' });
      }
    } catch (failure) {
      onError(stocktakeErrorMessage(failure, '対象を変えられませんでした'));
    } finally {
      running.current.delete(key);
      setPending(new Set(running.current));
    }
  }, [client, keysOnly, onError, targets]);

  return useMemo(() => ({
    toggle,
    ready: targets !== undefined,
    canToggle: (row: HaizenOverviewRow) => targets !== undefined && !pending.has(itemKey(row)),
    isTarget: (row: HaizenOverviewRow) => targets && Boolean(findStocktakeTargetOf(targets, row))
  }), [pending, targets, toggle]);
}

export type StocktakeItemToggle = ReturnType<typeof useStocktakeItemToggle>;
