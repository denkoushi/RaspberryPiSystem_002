import { stocktakePartMatchKey, stocktakeSamePartTargets } from '@raspi-system/slip-match-core';

import { stocktakeSearchWords, type StocktakeSearchWords } from './stocktakeSearch';

import type { HaizenOverviewRow } from '../../api/domains/mobile-placement';
import type { StocktakeTargetKey } from '../../api/domains/stocktake';

export type StocktakeItem = HaizenOverviewRow & { fseiban: string; fhincd: string };
export type StocktakeItemEntry = StocktakeSearchWords & { row: StocktakeItem };

export const hasStocktakePart = (row: HaizenOverviewRow): row is StocktakeItem => Boolean(row.fseiban && row.fhincd);

/** The record that stands for this placed part on this shelf: linked to the shelf, or not linked to any shelf yet. */
export function findStocktakeTargetOf<T extends StocktakeTargetKey>(targets: T[], row: HaizenOverviewRow) {
  const shelf = row.shelfCodeRaw.toUpperCase();
  // 棚の無い対象も、品物が置かれた棚では対象とみなす(棚のバッジと同じ数え方)。
  return stocktakeSamePartTargets(targets.filter(target => target.shelfCodeRaw?.toUpperCase() === shelf), row)[0]
    ?? stocktakeSamePartTargets(targets.filter(target => !target.shelfCodeRaw), row)[0];
}

export function buildStocktakeItemSearchIndex(rows: HaizenOverviewRow[], shelfName: (code: string) => string): StocktakeItemEntry[] {
  return rows.filter(hasStocktakePart).map(row => ({
    row, ...stocktakeSearchWords({ ...row, partName: row.fhinmei, shelfName: shelfName(row.shelfCodeRaw) })
  }));
}

/** Targets per shelf: linked to the shelf, or not linked yet but their part is placed there. */
export function countStocktakeTargetsByShelf(targets: StocktakeTargetKey[], rows: HaizenOverviewRow[]) {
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
