import { isStocktakeComplete, type StocktakeTargetDto } from '@raspi-system/slip-match-core';

import { stocktakeTargetsQuery } from '../../api/domains/stocktake';

import type { QueryClient } from '@tanstack/react-query';

export function updateStocktakeTargetsCache(client: QueryClient, update: (targets: StocktakeTargetDto[]) => StocktakeTargetDto[]) {
  client.setQueryData(stocktakeTargetsQuery.queryKey, old => {
    const targets = update(old?.targets ?? []);
    return { ...old, mailDomain: old?.mailDomain ?? null, targets, completed: targets.filter(isStocktakeComplete).length };
  });
}

/** Replaces the record with the same id, or adds it at the end. */
export const upsertStocktakeTarget = <T extends { id: string }>(records: T[], saved: T) => records.some(record => record.id === saved.id)
  ? records.map(record => record.id === saved.id ? saved : record) : [...records, saved];
