import { normalizePurchaseFhinCdForMatching, stocktakePartKey, type StocktakeTargetDto } from '@raspi-system/slip-match-core';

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

/** Same part ignoring a numeric branch suffix: the stocktake list gives MD005044132 where the placed slip says MD005044132-002. */
const branchlessPartKey = (part: { fseiban: string | null; fhincd: string | null }) =>
  part.fseiban && part.fhincd ? part.fseiban.toUpperCase() + '\0' + normalizePurchaseFhinCdForMatching(part.fhincd).toUpperCase() : null;

/** Targets per shelf: linked to the shelf, or not linked yet but their part is placed there. */
export function countStocktakeTargetsByShelf(targets: StocktakeTargetDto[], rows: HaizenOverviewRow[]) {
  const ids = new Map<string, Set<string>>();
  const add = (shelf: string, id: string) => ids.set(shelf, (ids.get(shelf) ?? new Set()).add(id));
  const unlinked = new Map<string, string[]>();
  for (const target of targets) {
    const shelf = target.shelfCodeRaw?.toUpperCase();
    if (shelf) { add(shelf, target.id); continue; }
    const key = branchlessPartKey(target);
    if (key) unlinked.set(key, [...unlinked.get(key) ?? [], target.id]);
  }
  for (const row of rows) {
    const key = branchlessPartKey(row);
    for (const id of key ? unlinked.get(key) ?? [] : []) add(row.shelfCodeRaw.toUpperCase(), id);
  }
  return new Map([...ids].map(([shelf, set]) => [shelf, set.size]));
}
