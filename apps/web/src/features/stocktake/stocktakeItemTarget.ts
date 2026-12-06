import { stocktakePartKey, type StocktakeTargetDto } from '@raspi-system/slip-match-core';

import { normalizeMachineName } from '../kiosk/productionSchedule/machineName';
import { normalizeViewerValue } from '../kiosk/viewer/viewerSearch';

import type { StocktakeSearchWords } from './stocktakeView';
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
  return rows.filter(hasStocktakePart).map(row => {
    const machine = normalizeViewerValue(normalizeMachineName(row.machineName));
    const name = normalizeViewerValue(row.fhinmei ?? '');
    const seiban = normalizeViewerValue(row.fseiban);
    const hin = normalizeViewerValue(row.fhincd);
    const all = [machine, name, seiban, hin, normalizeViewerValue(shelfName(row.shelfCodeRaw)), normalizeViewerValue(row.shelfCodeRaw)].join('\n');
    return { row, machine, name, seiban, hin, all };
  });
}
