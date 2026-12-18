import { describe, expect, it } from 'vitest';

import { BLANK_KEY } from '../viewer/viewerSearch';

import {
  buildTagDeskSearchIndex,
  canPressTagDeskKey,
  highlightOrg,
  emptyTagDeskWords,
  highlightYomi,
  matchesTagDeskSearch,
  normalizeKana,
  tagDeskOrgKeyRows,
  type TagDeskSearchWords
} from './tagDeskSearch';



import type { TagDeskRow } from '../../../api/domains/tag-desk';

const row = (code: string, nameKana: string | null, sub: string, sub2: string | null): TagDeskRow =>
  ({ kind: 'employee', id: code, code, name: code, nameKana, sub, sub2, status: 'ACTIVE', tags: [], record: {} });
const entries = buildTagDeskSearchIndex([
  row('1001', 'ガクト　ハジメ', '東 製造部', 'HRC課'),
  row('1002', 'カクト　ナオ', '東 製造部', '組立課'),
  row('2001', 'ッヤ　ミナ', '西 管理部', null),
  row('3001', null, '東 製造部', '組立課')
]);
const words = (patch: Partial<TagDeskSearchWords>): TagDeskSearchWords => ({ ...emptyTagDeskWords, ...patch });
const codes = (w: TagDeskSearchWords) => entries.filter((e) => matchesTagDeskSearch(e, w)).map((e) => e.row.code);

describe('tagDeskSearch', () => {
  it('normalizes katakana, small kana and spaces', () => {
    expect(normalizeKana('ヤマダ　タ ロウ')).toBe('やまだたろう');
    expect(normalizeKana('ッャュョァ')).toBe('つやゆよあ');
  });

  it('matches the organization with skipped characters', () => {
    expect(codes(words({ org: '東HRC' }))).toEqual(['1001']);
    expect(codes(words({ org: '管' }))).toEqual(['2001']);
  });

  it('matches the code by prefix, and the reading anywhere', () => {
    expect(codes(words({ code: '10' }))).toEqual(['1001', '1002']);
    expect(codes(words({ code: '01' }))).toEqual([]);
    expect(codes(words({ yomi: 'かくと' }))).toEqual(['1002']);
    expect(codes(words({ yomi: 'つや' }))).toEqual(['2001']);
  });

  it('ANDs the three words and rejects people without a reading when a reading is typed', () => {
    expect(codes(words({ code: '1', org: '組' }))).toEqual(['1002']);
    expect(codes(words({ yomi: 'な', code: '1', org: '組' }))).toEqual(['1002']);
    expect(codes(words({ yomi: 'な' }))).not.toContain('3001');
  });

  it('enables only keys that can follow', () => {
    const press = (key: string, field: 'yomi' | 'code' | 'org', w: TagDeskSearchWords) => canPressTagDeskKey(key, field, w, entries);
    // か is followed by が/か -> く; the voiced key が's base か is enabled, ゛ needs the voiced word to exist
    expect(press('か', 'yomi', words({}))).toBe(true);
    expect(press('ん', 'yomi', words({}))).toBe(false);
    expect(press('く', 'yomi', words({ yomi: 'か' }))).toBe(true);
    expect(press('か', 'yomi', words({ yomi: 'が' }))).toBe(false);
    expect(press('゛', 'yomi', words({ yomi: 'か' }))).toBe(true);
    expect(press('゛', 'yomi', words({ yomi: 'かく' }))).toBe(false);
    expect(press('ー', 'yomi', words({}))).toBe(false);
    expect(press('1', 'code', words({}))).toBe(true);
    expect(press('0', 'code', words({ code: '1' }))).toBe(true);
    expect(press('5', 'code', words({ code: '1' }))).toBe(false);
    expect(press('H', 'org', words({ org: '東' }))).toBe(true);
    expect(press('管', 'org', words({ org: '東' }))).toBe(false);
    expect(press('⌫', 'org', words({}))).toBe(false);
    expect(press('クリア', 'org', words({ code: '1' }))).toBe(true);
  });

  it('builds organization keys in first-appearance order of sorted organizations, at least 5 rows', () => {
    const rows = tagDeskOrgKeyRows(entries);
    expect(rows).toHaveLength(5);
    expect(rows.every((r) => r.length === 10)).toBe(true);
    const chars = rows.flat().filter((c) => c !== BLANK_KEY);
    expect(new Set(chars).size).toBe(chars.length);
    expect(chars).toContain('H');
    expect(chars).toContain('管');
  });

  it('marks the matched part of the reading', () => {
    expect(highlightYomi('ガクト　ハジメ', 'くと')).toEqual([
      { text: 'ガ', marked: false }, { text: 'クト', marked: true }, { text: '　ハジメ', marked: false }
    ]);
  });

  it('marks only the organization characters matched in order, across 部門 and 部署', () => {
    const marked = (pieces: { text: string; marked: boolean }[]) => pieces.filter((piece) => piece.marked).map((piece) => piece.text).join('');
    const [sub, sub2] = highlightOrg('仙台 製造部', 'HRC課', '仙H');
    expect(marked(sub)).toBe('仙');
    expect(marked(sub2)).toBe('H');
    const [again] = highlightOrg('仙台工場仙台', '', '台仙');
    expect(again.map((piece) => piece.text)).toEqual(['仙', '台', '工場', '仙', '台']);
    expect(marked(again)).toBe('台仙');
    expect(highlightOrg('仙台', '総務課', '課仙').flat().some((piece) => piece.marked)).toBe(false);
  });
  it('does not treat names of object properties as keys', () => {
    for (const key of ['toString', 'constructor', 'hasOwnProperty']) {
      expect(canPressTagDeskKey(key, 'yomi', emptyTagDeskWords, entries)).toBe(false);
    }
  });
});
