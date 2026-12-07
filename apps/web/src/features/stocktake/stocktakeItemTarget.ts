import { stocktakePartKey, type StocktakeTargetDto } from '@raspi-system/slip-match-core';

import { stocktakeSearchWords, type StocktakeSearchWords } from './stocktakeSearch';

import type { HaizenOverviewRow } from '../../api/domains/mobile-placement';

export type StocktakeItem = HaizenOverviewRow & { fseiban: string; fhincd: string };
export type StocktakeItemEntry = StocktakeSearchWords & { row: StocktakeItem };

export const hasStocktakePart = (row: HaizenOverviewRow): row is StocktakeItem => Boolean(row.fseiban && row.fhincd);

/** The record that already stands for this placed part on this shelf, if any. */
export function findStocktakeTargetOf(targets: StocktakeTargetDto[], row: HaizenOverviewRow) {
  const key = stocktakePartKey(row);
  const shelf = row.shelfCodeRaw.toUpperCase();
  return key ? targets.find(target => stocktakePartKey(target) === key && target.shelfCodeRaw?.toUpperCase() === shelf) : undefined;
}

export function buildStocktakeItemSearchIndex(rows: HaizenOverviewRow[], shelfName: (code: string) => string): StocktakeItemEntry[] {
  return rows.filter(hasStocktakePart).map(row => ({
    row, ...stocktakeSearchWords({ ...row, partName: row.fhinmei, shelfName: shelfName(row.shelfCodeRaw) })
  }));
}
