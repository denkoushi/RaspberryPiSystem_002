import { toPartSearchComparable } from '@raspi-system/part-search-core';

import { normalizeHaizenSearch, searchValue } from '../haizen/haizenSearch';
import { haizenShelfName } from '../haizen/haizenShelfName';

import type { HaizenOverviewRow } from '../../../api/domains/mobile-placement';
import type { RegisteredShelfEntryDto } from '../../mobile-placement/registeredShelves/types';

export type ViewerSearchField = 'all' | 'machine' | 'name' | 'seiban';
export const viewerSearchFields: [ViewerSearchField, string][] = [['all', 'すべて'], ['machine', '機種名'], ['name', '部品名'], ['seiban', '製番']];

const cells = (text: string) => text.split('');
const kanaTop = ['あかさたなはまやらわ', 'いきしちにひみ　り　', 'うくすつぬふむゆる　', 'えけせてねへめ　れん', 'おこそとのほもよろ　'].map(cells);
const functionRow = (head: string[]) => [...head, ...Array<string>(8 - head.length).fill('　'), 'クリア', '⌫'];
/** Every row has 10 cells; a full-width space is an empty spot. The keyboard is always 6 rows. */
export const kanaRows: string[][] = [...kanaTop, functionRow(['゛', '゜', 'ー'])];
export const alnumRows: string[][] = [cells('1234567890'), cells('ABCDEFGHIJ'), cells('KLMNOPQRST'), [...cells('UVWXYZ-'), '　', '　', '　'],
  Array<string>(10).fill('　'), functionRow([])];

export const dakuten: Record<string, string> = { か: 'が', き: 'ぎ', く: 'ぐ', け: 'げ', こ: 'ご', さ: 'ざ', し: 'じ', す: 'ず', せ: 'ぜ', そ: 'ぞ', た: 'だ', ち: 'ぢ', つ: 'づ', て: 'で', と: 'ど', は: 'ば', ひ: 'び', ふ: 'ぶ', へ: 'べ', ほ: 'ぼ' };
export const handakuten: Record<string, string> = { は: 'ぱ', ひ: 'ぴ', ふ: 'ぷ', へ: 'ぺ', ほ: 'ぽ' };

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

export type ViewerSearchWords = Record<ViewerSearchField, string>;
export const emptyViewerSearchWords: ViewerSearchWords = { all: '', machine: '', name: '', seiban: '' };

/** Normalizes every word once, so a key press does not normalize per entry. */
export const normalizeViewerWords = (words: ViewerSearchWords): ViewerSearchWords =>
  ({ all: normalizeViewerValue(words.all), machine: normalizeViewerValue(words.machine), name: normalizeViewerValue(words.name), seiban: normalizeViewerValue(words.seiban) });

/** `needles` are already normalized; every non-empty one must be in its own field. */
export function matchesViewerSearch(entry: ViewerSearchEntry, needles: ViewerSearchWords): boolean {
  return viewerSearchFields.every(([field]) => !needles[field] || entry[field].includes(needles[field]));
}

/** Characters that can follow the word of `field` in an entry that still matches the other three words. */
export function viewerNextChars(index: ViewerSearchEntry[], words: ViewerSearchWords, field: ViewerSearchField): Set<string> {
  const needles = normalizeViewerWords(words);
  const own = needles[field];
  const others = { ...needles, [field]: '' };
  const next = new Set<string>();
  for (const entry of index) {
    if (!matchesViewerSearch(entry, others)) continue;
    const value = entry[field];
    let at = value.indexOf(own);
    while (at >= 0 && at < value.length) {
      const char = value[at + own.length];
      if (char && char !== '\n') next.add(char);
      at = value.indexOf(own, at + 1);
    }
  }
  return next;
}
