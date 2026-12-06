import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';

import { addStocktakeTargetAtShelf, deleteStocktakeTargetIfBlank, stocktakeErrorMessage, stocktakeTargetsQuery } from '../../../api/domains/stocktake';
import { updateStocktakeTargetsCache } from '../../../features/stocktake/stocktakeCache';
import { findStocktakeTargetOf, hasStocktakePart } from '../../../features/stocktake/stocktakeItemTarget';

import type { HaizenOverviewRow } from '../../../api/domains/mobile-placement';
import type { StocktakeTargetDto } from '@raspi-system/slip-match-core';

/** Puts a placed part on the stocktake list or takes it off again, keeping the cached list in step. */
export function useStocktakeItemToggle(targets: StocktakeTargetDto[] | undefined, onError: (text: string) => void) {
  const client = useQueryClient();
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const running = useRef(new Set<string>());

  async function toggle(row: HaizenOverviewRow) {
    if (!hasStocktakePart(row) || running.current.has(row.id)) return;
    running.current.add(row.id);
    setPending(new Set(running.current));
    try {
      if (navigator.onLine === false) { onError('オフラインです'); return; }
      await client.cancelQueries({ queryKey: stocktakeTargetsQuery.queryKey });
      const known = client.getQueryData(stocktakeTargetsQuery.queryKey)?.targets ?? targets ?? [];
      const existing = findStocktakeTargetOf(known, row);
      if (existing) {
        await deleteStocktakeTargetIfBlank(existing.id);
        updateStocktakeTargetsCache(client, records => records.filter(record => record.id !== existing.id));
      } else {
        const saved = await addStocktakeTargetAtShelf({ fseiban: row.fseiban, fhincd: row.fhincd, shelfCodeRaw: row.shelfCodeRaw });
        updateStocktakeTargetsCache(client, records => records.some(record => record.id === saved.id)
          ? records.map(record => record.id === saved.id ? saved : record) : [...records, saved]);
      }
    } catch (failure) {
      onError(stocktakeErrorMessage(failure, '対象を変えられませんでした'));
    } finally {
      running.current.delete(row.id);
      setPending(new Set(running.current));
    }
  }

  return {
    toggle,
    pending,
    isTarget: (row: HaizenOverviewRow) => Boolean(targets && findStocktakeTargetOf(targets, row))
  };
}

export type StocktakeItemToggle = ReturnType<typeof useStocktakeItemToggle>;
