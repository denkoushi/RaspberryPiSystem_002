import { toPartSearchComparable } from '@raspi-system/part-search-core';

import { normalizeHaizenSearch, searchValue } from '../haizen/haizenSearch';
import { haizenShelfName } from '../haizen/haizenShelfName';

import type { HaizenOverviewRow } from '../../../api/domains/mobile-placement';
import type { RegisteredShelfEntryDto } from '../../mobile-placement/registeredShelves/types';

export type ViewerSearchField = 'all' | 'machine' | 'name' | 'seiban';
export const viewerSearchFields: [ViewerSearchField, string][] = [['all', 'すべて'], ['machine', '機種名'], ['name', '部品名'], ['seiban', '製番']];

export const kanaRows = ['あかさたなはまやらわ', 'いきしちにひみ　り　', 'うくすつぬふむゆる　', 'えけせてねへめ　れん', 'おこそとのほもよろ　', '゛゜ー　　　　　　　'];
export const alnumRows = ['1234567890', 'ABCDEFGHIJ', 'KLMNOPQRST', 'UVWXYZ-　　　'];

const dakuten: Record<string, string> = { か: 'が', き: 'ぎ', く: 'ぐ', け: 'げ', こ: 'ご', さ: 'ざ', し: 'じ', す: 'ず', せ: 'ぜ', そ: 'ぞ', た: 'だ', ち: 'ぢ', つ: 'づ', て: 'で', と: 'ど', は: 'ば', ひ: 'び', ふ: 'ぶ', へ: 'べ', ほ: 'ぼ' };
const handakuten: Record<string, string> = { は: 'ぱ', ひ: 'ぴ', ふ: 'ぷ', へ: 'ぺ', ほ: 'ぽ' };

/** Adds one pressed key to the draft; ゛ and ゜ change the last character instead. */
export function pressViewerKey(draft: string, key: string): string {
  const last = draft.slice(-1);
  if (key === '゛') return dakuten[last] ? draft.slice(0, -1) + dakuten[last] : draft;
  if (key === '゜') return handakuten[last] ? draft.slice(0, -1) + handakuten[last] : draft;
  return draft + key;
}

export const normalizeViewerValue = (value: string): string => normalizeHaizenSearch(toPartSearchComparable(value));

export type ViewerSearchEntry = { row: HaizenOverviewRow; machine: string; name: string; seiban: string; all: string };

/** The compared values of every row, made once so a key press only runs the comparison. */
export function buildViewerSearchIndex(rows: HaizenOverviewRow[], shelves: RegisteredShelfEntryDto[] = []): ViewerSearchEntry[] {
  const shelfNames = new Map(shelves.map(shelf => [shelf.shelfCodeRaw, normalizeViewerValue(haizenShelfName(shelf))]));
  return rows.map(row => {
    const machine = normalizeViewerValue(searchValue(row, 'machineName'));
    const name = normalizeViewerValue(row.fhinmei ?? '');
    const seiban = normalizeViewerValue(row.fseiban ?? '');
    const all = [machine, name, seiban, normalizeViewerValue(row.fhincd ?? ''), normalizeViewerValue(row.manufacturingOrderBarcodeRaw ?? ''),
      shelfNames.get(row.shelfCodeRaw) ?? normalizeViewerValue(row.shelfCodeRaw)].join('\n');
    return { row, machine, name, seiban, all };
  });
}

/** `needle` is the search word already passed through normalizeViewerValue, so a key press normalizes it once. */
export function matchesViewerSearch(entry: ViewerSearchEntry, field: ViewerSearchField, needle: string): boolean {
  return !needle || entry[field === 'all' ? 'all' : field].includes(needle);
}
