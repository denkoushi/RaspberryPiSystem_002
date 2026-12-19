import fc from 'fast-check';
import { expect, it } from 'vitest';

import { normalizeShelfQuery } from './procedure-material-shelf-search';

it('keeps shelf comparison stable after folding kana, spaces and full-width part-number characters', () => {
  const text = fc.array(fc.constantFrom('あ', 'ャ', 'ッ', 'ふ', 'ﾌﾞ', 'ぶ', 'ー', '　', 'Ａ', '－', '１', '.'));
  fc.assert(fc.property(text, (characters) => {
    const compared = normalizeShelfQuery(characters.join(''));
    expect(normalizeShelfQuery(compared)).toBe(compared);
    expect(compared).not.toMatch(/[ゃャっッ\s]/u);
  }));
});
