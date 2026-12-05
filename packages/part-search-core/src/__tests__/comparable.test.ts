import { describe, expect, it } from 'vitest';

import { normalizePartSearchQuery, toPartSearchComparable } from '../normalize.js';

/** The original one-character-at-a-time definition; the fast version must give the same text. */
const reference = (value: string): string =>
  [...value.normalize('NFKC')].map((ch) => {
    const code = ch.codePointAt(0)!;
    const hira = code >= 0x30a1 && code <= 0x30f6 ? String.fromCodePoint(code - 0x60) : ch;
    return normalizePartSearchQuery(hira);
  }).join('').toUpperCase();

describe('toPartSearchComparable', () => {
  it.each([
    ['きゃ', 'キヤ'],
    ['キャ', 'キヤ'],
    ['A B', 'AB'],
    ['ａｂ　ｃ', 'ABC'],
    ['ｶﾞｲﾄﾞ', 'カイト'],
    ['ローラー', 'ロラ'],
    ['カップ', 'カツフ'],
    ['𠮷野', '𠮷野']
  ])('%s → %s', (input, expected) => {
    expect(toPartSearchComparable(input)).toBe(expected);
  });

  it('matches the one-character definition', () => {
    const samples = ['ベアリングｶﾊﾞｰ　Ｍ６', 'しゅうせい ちょうせい', 'ギヤボックス-02', 'ヴァイス', 'ぢゃぢゅ', 'ゕゖっ', '', '  '];
    for (const s of samples) expect(toPartSearchComparable(s)).toBe(reference(s));
  });
});
