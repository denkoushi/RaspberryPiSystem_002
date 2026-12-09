import { stocktakePartKey, stocktakePartMatchKey, type StocktakeTargetDto } from '@raspi-system/slip-match-core';

import { stocktakeSearchWords, type StocktakeSearchWords } from './stocktakeSearch';

import type { HaizenOverviewRow } from '../../api/domains/mobile-placement';

export type StocktakeItem = HaizenOverviewRow & { fseiban: string; fhincd: string };
export type StocktakeItemEntry = StocktakeSearchWords & { row: StocktakeItem };

export const hasStocktakePart = (row: HaizenOverviewRow): row is StocktakeItem => Boolean(row.fseiban && row.fhincd);

/** The record that already stands for this placed part on this shelf, if any. */
export function findStocktakeTargetOf(targets: StocktakeTargetDto[], row: HaizenOverviewRow) {
  const key = stocktakePartMatchKey(row);
  if (!key) return undefined;
  const exactKey = stocktakePartKey(row);
  const shelf = row.shelfCodeRaw.toUpperCase();
  const sameShelf = targets.filter(target => target.shelfCodeRaw?.toUpperCase() === shelf);
  return sameShelf.find(target => stocktakePartKey(target) === exactKey)
    ?? sameShelf.find(target => stocktakePartMatchKey(target) === key);
}

export function buildStocktakeItemSearchIndex(rows: HaizenOverviewRow[], shelfName: (code: string) => string): StocktakeItemEntry[] {
  return rows.filter(hasStocktakePart).map(row => ({
    row, ...stocktakeSearchWords({ ...row, partName: row.fhinmei, shelfName: shelfName(row.shelfCodeRaw) })
  }));
}

/** Targets per shelf: linked to the shelf, or not linked yet but their part is placed there. */
export function countStocktakeTargetsByShelf(targets: StocktakeTargetDto[], rows: HaizenOverviewRow[]) {
  const partsByShelf = new Map<string, Set<string>>();
  const add = (shelf: string, key: string) => partsByShelf.set(shelf, (partsByShelf.get(shelf) ?? new Set()).add(key));
  const unlinked = new Set<string>();
  for (const target of targets) {
    const shelf = target.shelfCodeRaw?.toUpperCase();
    const key = stocktakePartMatchKey(target);
    if (shelf) add(shelf, key ?? target.id);
    else if (key) unlinked.add(key);
  }
  for (const row of rows) {
    const key = stocktakePartMatchKey(row);
    if (key && unlinked.has(key)) add(row.shelfCodeRaw.toUpperCase(), key);
  }
  return new Map([...partsByShelf].map(([shelf, set]) => [shelf, set.size]));
}
