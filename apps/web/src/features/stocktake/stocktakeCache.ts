import { isStocktakeComplete, type StocktakeTargetDto } from '@raspi-system/slip-match-core';

import { stocktakeTargetsQuery } from '../../api/domains/stocktake';

import type { QueryClient } from '@tanstack/react-query';

export function updateStocktakeTargetsCache(client: QueryClient, update: (targets: StocktakeTargetDto[]) => StocktakeTargetDto[]) {
  client.setQueryData(stocktakeTargetsQuery.queryKey, old => {
    const targets = update(old?.targets ?? []);
    return { ...old, mailDomain: old?.mailDomain ?? null, targets, completed: targets.filter(isStocktakeComplete).length };
  });
}
