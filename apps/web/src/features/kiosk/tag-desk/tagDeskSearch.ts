import { katakanaToHiragana } from '@raspi-system/part-search-core';

import { BLANK_KEY, dakuten, handakuten, nextViewerChars } from '../viewer/viewerSearch';

import type { TagDeskRow } from '../../../api/domains/tag-desk';

export type TagDeskSearchField = 'yomi' | 'code' | 'org';
export type TagDeskSearchWords = Record<TagDeskSearchField, string>;
export const tagDeskSearchFields: [TagDeskSearchField, string][] = [['yomi', '読み'], ['code', '社員コード'], ['org', '組織']];
export const emptyTagDeskWords: TagDeskSearchWords = { yomi: '', code: '', org: '' };

export type TagDeskSearchEntry = { row: TagDeskRow; yomi: string | null; code: string; org: string };

const SMALL: Record<string, string> = { ぁ: 'あ', ぃ: 'い', ぅ: 'う', ぇ: 'え', ぉ: 'お', っ: 'つ', ゃ: 'や', ゅ: 'ゆ', ょ: 'よ', ゎ: 'わ' };
const DAKU_BASE: Record<string, string> = {};
for (const table of [dakuten, handakuten]) for (const [base, voiced] of Object.entries(table)) DAKU_BASE[voiced] = base;

/** Katakana to hiragana, small kana to large, spaces removed. One character in, at most one out. */
export function normalizeKana(text: string): string {
  return [...katakanaToHiragana(text.replace(/\s/g, ''))].map((char) => SMALL[char] ?? char).join('');
}

export const orgOf = (row: TagDeskRow): string => `${row.sub ?? ''}${row.sub2 ?? ''}`.replace(/\s/g, '');

export function buildTagDeskSearchIndex(rows: TagDeskRow[]): TagDeskSearchEntry[] {
  return rows.map((row) => ({ row, yomi: row.nameKana ? normalizeKana(row.nameKana) : null, code: row.code, org: orgOf(row) }));
}

/** Positions of the characters of `word` found in order (gaps allowed) in `value`, or null when it does not appear. */
export function subsequencePositions(value: string, word: string): number[] | null {
  const positions: number[] = [];
  let at = 0;
  for (const char of word) {
    at = value.indexOf(char, at);
    if (at < 0) return null;
    positions.push(at);
    at += 1;
  }
  return positions;
}

/** Index just after the last matched character when `word` appears in order (gaps allowed) in `value`, else -1. */
export function subsequenceEnd(value: string, word: string): number {
  const positions = subsequencePositions(value, word);
  if (!positions) return -1;
  return positions.length > 0 ? positions[positions.length - 1] + 1 : 0;
}

/** All non-empty words must match; `skip` leaves one field out. */
export function matchesTagDeskSearch(entry: TagDeskSearchEntry, words: TagDeskSearchWords, skip?: TagDeskSearchField): boolean {
  if (skip !== 'yomi' && words.yomi && !(entry.yomi ?? '').includes(words.yomi)) return false;
  if (skip !== 'code' && words.code && !entry.code.startsWith(words.code)) return false;
  if (skip !== 'org' && words.org && subsequenceEnd(entry.org, words.org) < 0) return false;
  return true;
}

export const hasTagDeskWords = (words: TagDeskSearchWords): boolean => Boolean(words.yomi || words.code || words.org);

/** Characters that can follow the word of `field` among the entries that match the other fields. */
export function nextTagDeskChars(entries: TagDeskSearchEntry[], words: TagDeskSearchWords, field: TagDeskSearchField): Set<string> {
  const own = words[field];
  const next = new Set<string>();
  for (const entry of entries) {
    if (!matchesTagDeskSearch(entry, words, field)) continue;
    if (field === 'org') {
      const end = subsequenceEnd(entry.org, own);
      if (end >= 0) for (const char of entry.org.slice(end)) next.add(char);
    } else if (field === 'code') {
      if (entry.code.startsWith(own) && entry.code.length > own.length) next.add(entry.code[own.length]);
    } else {
      for (const char of nextViewerChars([entry.yomi ?? ''], own)) next.add(char);
    }
  }
  return next;
}

/**
 * Key checker for one state of the search: the characters that can follow are gathered once,
 * so checking every key of the keyboard costs one pass over the entries, not one per key.
 */
export function tagDeskKeyChecker(field: TagDeskSearchField, words: TagDeskSearchWords, entries: TagDeskSearchEntry[]): (key: string) => boolean {
  const word = words[field];
  const last = word.slice(-1);
  const convert = (table: Record<string, string>) =>
    Boolean(table[last]) && entries.some((entry) => matchesTagDeskSearch(entry, words, field) && (entry.yomi ?? '').includes(word.slice(0, -1) + table[last]));
  let pressable: Set<string> | null = null;
  const fixed = new Map<string, () => boolean>([
    ['クリア', () => hasTagDeskWords(words)],
    ['⌫', () => word !== ''],
    ['゛', () => convert(dakuten)],
    ['゜', () => convert(handakuten)],
  ]);
  return (key) => {
    const check = fixed.get(key);
    if (check) return check();
    if (!pressable) {
      const next = nextTagDeskChars(entries, words, field);
      pressable = new Set(next);
      // A voiced character (が) also enables its base key (か), which is pressed before ゛.
      for (const char of next) if (DAKU_BASE[char]) pressable.add(DAKU_BASE[char]);
    }
    return pressable.has(key);
  };
}

/** Whether a key can be pressed: only keys with something to follow are enabled. */
export function canPressTagDeskKey(key: string, field: TagDeskSearchField, words: TagDeskSearchWords, entries: TagDeskSearchEntry[]): boolean {
  return tagDeskKeyChecker(field, words, entries)(key);
}

/** Organization keys: characters of the sorted distinct organizations in order of first appearance, 10 per row, at least 5 rows. */
export function tagDeskOrgKeyRows(entries: TagDeskSearchEntry[]): string[][] {
  const chars = [...new Set([...new Set(entries.map((entry) => entry.org))].sort().flatMap((org) => [...org]))];
  const rows: string[][] = [];
  for (let i = 0; i < chars.length; i += 10) rows.push(chars.slice(i, i + 10));
  while (rows.length < 5) rows.push([]);
  return rows.map((row) => [...row, ...Array<string>(10 - row.length).fill(BLANK_KEY)]);
}

export const tagDeskNumberKeyRows: string[][] = [[...'1234567890']];

/** Text split into plain and marked pieces. */
export type TextPiece = { text: string; marked: boolean };

function pieces(chars: string[], marked: (index: number) => boolean): TextPiece[] {
  const out: TextPiece[] = [];
  chars.forEach((char, index) => {
    const flag = marked(index);
    const last = out[out.length - 1];
    if (last && last.marked === flag) last.text += char;
    else out.push({ text: char, marked: flag });
  });
  return out;
}

export function highlightCode(code: string, word: string): TextPiece[] {
  return pieces([...code], (index) => Boolean(word) && code.startsWith(word) && index < [...word].length);
}

export function highlightYomi(raw: string, word: string): TextPiece[] {
  const chars = [...raw];
  if (!word) return pieces(chars, () => false);
  const map: number[] = [];
  let normalized = '';
  chars.forEach((char, index) => {
    const n = normalizeKana(char);
    if (n) {
      map.push(index);
      normalized += n;
    }
  });
  const at = normalized.indexOf(word);
  if (at < 0) return pieces(chars, () => false);
  const from = map[at];
  const to = map[at + [...word].length - 1];
  return pieces(chars, (index) => index >= from && index <= to);
}

/**
 * Marks, in the 部門 and 部署 texts, the characters where the word matched in order over the two joined
 * (the walk of `subsequencePositions`; spaces never match). Nothing is marked without a match.
 */
export function highlightOrg(sub: string, sub2: string, word: string): [TextPiece[], TextPiece[]] {
  const hit = new Set(subsequencePositions(sub + sub2, word) ?? []);
  const split = [...sub].length;
  return [pieces([...sub], (index) => hit.has(index)), pieces([...sub2], (index) => hit.has(split + index))];
}
