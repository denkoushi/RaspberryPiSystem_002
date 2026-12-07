import { normalizeMachineName } from '../kiosk/productionSchedule/machineName';
import { normalizeViewerValue } from '../kiosk/viewer/viewerSearch';

export type StocktakeSearchField = 'all' | 'machine' | 'name' | 'seiban' | 'hin';
export type StocktakeSearchWords = Record<StocktakeSearchField, string>;
export const stocktakeSearchFields: [StocktakeSearchField, string][] = [['all', 'すべて'], ['machine', '機種名'], ['name', '品名'], ['seiban', '製番'], ['hin', '品番']];
export const emptyStocktakeSearchWords: StocktakeSearchWords = { all: '', machine: '', name: '', seiban: '', hin: '' };

type StocktakeSearchSource = { machineName: string | null; partName: string | null; fseiban: string | null; fhincd: string | null; shelfName: string | null; shelfCodeRaw: string | null };

/** The compared values of one part, shared by the record list and the shelf item list. */
export function stocktakeSearchWords(source: StocktakeSearchSource): StocktakeSearchWords {
  const machine = normalizeViewerValue(normalizeMachineName(source.machineName));
  const name = normalizeViewerValue(source.partName ?? '');
  const seiban = normalizeViewerValue(source.fseiban ?? '');
  const hin = normalizeViewerValue(source.fhincd ?? '');
  const all = [machine, name, seiban, hin, normalizeViewerValue(source.shelfName ?? ''), normalizeViewerValue(source.shelfCodeRaw ?? '')].join('\n');
  return { machine, name, seiban, hin, all };
}
