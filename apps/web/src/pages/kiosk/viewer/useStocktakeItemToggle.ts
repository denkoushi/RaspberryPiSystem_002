import { stocktakePartMatchKey } from '@raspi-system/slip-match-core';
import { useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { useCallback, useMemo, useRef, useState } from 'react';

import { addStocktakeTargetAtShelf, deleteStocktakeTargetIfBlank, stocktakeErrorMessage, stocktakeTargetsQuery } from '../../../api/domains/stocktake';
import { isLocalLinkOffline } from '../../../features/mobile-placement/connectivity';
import { updateStocktakeTargetsCache } from '../../../features/stocktake/stocktakeCache';
import { findStocktakeTargetOf, hasStocktakePart } from '../../../features/stocktake/stocktakeItemTarget';

import type { HaizenOverviewRow } from '../../../api/domains/mobile-placement';
import type { StocktakeTargetDto } from '@raspi-system/slip-match-core';

const queryKey = stocktakeTargetsQuery.queryKey;
const itemKey = (row: HaizenOverviewRow) => JSON.stringify([stocktakePartMatchKey(row), row.shelfCodeRaw.toUpperCase()]);

/** Puts a placed part on the stocktake list or takes it off again, keeping the cached list in step. */
export function useStocktakeItemToggle(targets: StocktakeTargetDto[] | undefined, onError: (text: string) => void) {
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
      await client.cancelQueries({ queryKey });
      const known = client.getQueryData(queryKey)?.targets ?? targets;
      const existing = findStocktakeTargetOf(known, row);
      if (existing?.shelfCodeRaw) {
        try {
          await deleteStocktakeTargetIfBlank(existing.id);
        } catch (failure) {
          if (!isAxiosError(failure) || failure.response?.status !== 404) throw failure;
        }
        await client.cancelQueries({ queryKey });
        // 取り込んだ対象は消えずに棚から外れるだけ。
        updateStocktakeTargetsCache(client, records => existing.listed
          ? records.map(record => record.id === existing.id ? { ...record, shelfCodeRaw: null, shelfName: null } : record)
          : records.filter(record => record.id !== existing.id));
      } else {
        const saved = await addStocktakeTargetAtShelf({ fseiban: row.fseiban, fhincd: row.fhincd, shelfCodeRaw: row.shelfCodeRaw });
        await client.cancelQueries({ queryKey });
        updateStocktakeTargetsCache(client, records => records.some(record => record.id === saved.id)
          ? records.map(record => record.id === saved.id ? saved : record) : [...records, saved]);
      }
    } catch (failure) {
      onError(stocktakeErrorMessage(failure, '対象を変えられませんでした'));
    } finally {
      running.current.delete(key);
      setPending(new Set(running.current));
    }
  }, [client, onError, targets]);

  return useMemo(() => ({
    toggle,
    ready: targets !== undefined,
    canToggle: (row: HaizenOverviewRow) => targets !== undefined && !pending.has(itemKey(row)),
    isTarget: (row: HaizenOverviewRow) => targets && Boolean(findStocktakeTargetOf(targets, row))
  }), [pending, targets, toggle]);
}

export type StocktakeItemToggle = ReturnType<typeof useStocktakeItemToggle>;
