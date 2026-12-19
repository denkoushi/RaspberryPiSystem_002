import { toPartSearchComparable } from '@raspi-system/part-search-core';

import { normalizeHaizenSearch, searchValue } from '../haizen/haizenSearch';
import { haizenShelfName } from '../haizen/haizenShelfName';

import type { HaizenOverviewRow } from '../../../api/domains/mobile-placement';
import type { RegisteredShelfEntryDto } from '../../mobile-placement/registeredShelves/types';

export type ViewerSearchField = 'all' | 'machine' | 'name' | 'seiban' | 'shelf';
export const viewerSearchFields: [ViewerSearchField, string][] = [['all', 'すべて'], ['machine', '機種名'], ['name', '部品名'], ['seiban', '製番'], ['shelf', '棚']];

/** An empty spot on a keyboard row. */
export const BLANK_KEY = '　';
const cells = (text: string) => text.split('');
const kanaTop = ['あかさたなはまやらわ', 'いきしちにひみ　り　', 'うくすつぬふむゆる　', 'えけせてねへめ　れん', 'おこそとのほもよろ　'].map(cells);
const functionRow = (head: string[]) => [...head, ...Array<string>(8 - head.length).fill(BLANK_KEY), 'クリア', '⌫'];
/** Every row has 10 cells; a full-width space is an empty spot. The keyboard is always 6 rows. */
export const kanaRows: string[][] = [...kanaTop, functionRow(['゛', '゜', 'ー'])];
export const alnumRows: string[][] = [cells('1234567890'), cells('ABCDEFGHIJ'), cells('KLMNOPQRST'), [...cells('UVWXYZ-'), '　', '　', '　'],
  Array<string>(10).fill('　'), functionRow([])];

/** Keys of the 棚 keyboard: the characters used in shelf names (digits, A-Z, others), at least 5 rows of 10, and the function row. No character is dropped. */
export function viewerShelfKeyRows(shelves: RegisteredShelfEntryDto[]): string[][] {
  const chars = [...new Set(shelves.flatMap(shelf => cells(normalizeViewerValue(haizenShelfName(shelf)))))];
  const groups = [chars.filter(char => /^[0-9]$/.test(char)).sort(), chars.filter(char => /^[A-Z]$/.test(char)).sort(), chars.filter(char => !/^[0-9A-Z]$/.test(char)).sort()];
  const chunk = (list: string[]) => Array.from({ length: Math.ceil(list.length / 10) }, (_, i) => list.slice(i * 10, i * 10 + 10));
  let rows = groups.flatMap(chunk);
  if (rows.length > 5) rows = chunk(groups.flat());
  const padded = [...rows, ...Array.from({ length: Math.max(0, 5 - rows.length) }, () => [] as string[])];
  return [...padded.map(row => [...row, ...Array<string>(10 - row.length).fill(BLANK_KEY)]), functionRow([])];
}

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

export type ViewerSearchEntry = { row: HaizenOverviewRow; machine: string; name: string; seiban: string; shelf: string; all: string };

/** Shelf code → the compared shelf name; build once and read with `viewerShelfValue`. */
export const viewerShelfNames = (shelves: RegisteredShelfEntryDto[]): Map<string, string> =>
  new Map(shelves.map(shelf => [shelf.shelfCodeRaw, normalizeViewerValue(haizenShelfName(shelf))]));

/** The compared shelf name of a shelf code; an unregistered code is compared as itself. */
export const viewerShelfValue = (shelfNames: Map<string, string>, code: string | null | undefined): string =>
  code ? shelfNames.get(code) ?? normalizeViewerValue(code) : '';

/** The compared values of every row, made once so a key press only runs the comparison. */
export function buildViewerSearchIndex(rows: HaizenOverviewRow[], shelves: RegisteredShelfEntryDto[] = []): ViewerSearchEntry[] {
  const shelfNames = viewerShelfNames(shelves);
  return rows.map(row => {
    const machine = normalizeViewerValue(searchValue(row, 'machineName'));
    const name = normalizeViewerValue(row.fhinmei ?? '');
    const seiban = normalizeViewerValue(row.fseiban ?? '');
    const shelf = viewerShelfValue(shelfNames, row.shelfCodeRaw);
    const all = [machine, name, seiban, normalizeViewerValue(row.fhincd ?? ''), normalizeViewerValue(row.manufacturingOrderBarcodeRaw ?? ''), shelf].join('\n');
    return { row, machine, name, seiban, shelf, all };
  });
}

export type ViewerSearchWords = Record<ViewerSearchField, string>;
export const emptyViewerSearchWords: ViewerSearchWords = { all: '', machine: '', name: '', seiban: '', shelf: '' };

/** Normalizes every word once, so a key press does not normalize per entry. */
export function normalizeViewerWords<F extends string>(words: Record<F, string>, normalize = normalizeViewerValue): Record<F, string> {
  const result = {} as Record<F, string>;
  for (const field of Object.keys(words) as F[]) result[field] = normalize(words[field]);
  return result;
}

/** `needles` are already normalized; every non-empty one must be in its own field. */
export function matchesViewerSearch<F extends string>(entry: Record<F, string>, needles: Record<F, string>): boolean {
  return (Object.keys(needles) as F[]).every(field => !needles[field] || entry[field].includes(needles[field]));
}

/** Characters that can follow the word of `field` in an entry that still matches the other words. */
export function viewerNextChars<F extends string>(index: Record<F, string>[], words: Record<F, string>, field: F, normalize = normalizeViewerValue): Set<string> {
  const needles = normalizeViewerWords(words, normalize);
  const own = needles[field];
  const others = { ...needles, [field]: '' };
  return nextViewerChars(index.filter(entry => matchesViewerSearch(entry, others)).map(entry => entry[field]), own);
}

/** Compared values and the word use the same normalization. */
/** Whether a following character is the voiced (が) or semi-voiced (ぱ) form of `key`, which is pressed before ゛ or ゜. */
export function voicedFollows(next: Set<string>, key: string): boolean {
  return next.has(dakuten[key]) || next.has(handakuten[key]);
}

export function nextViewerChars(values: Iterable<string>, own: string): Set<string> {
  const next = new Set<string>();
  for (const value of values) {
    let at = value.indexOf(own);
    while (at >= 0 && at < value.length) {
      const char = value[at + own.length];
      if (char && char !== '\n') next.add(char);
      at = value.indexOf(own, at + 1);
    }
  }
  return next;
}
