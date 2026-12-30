import { buildTokenGroupsForSearch, normalizePartSearchQuery } from '@raspi-system/part-search-core';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';

it('keeps only real word boundaries when folding spacing voice marks', () => {
  const word = fc.array(fc.constantFrom('ハ', 'ね', 'ボ', 'ﾊﾟ', 'Ａ', '2', '軸'), { minLength: 1 })
    .map((chars) => chars.join(''));
  fc.assert(fc.property(
    word, word, word, fc.constantFrom('゛', '゜'), fc.constantFrom(' ', '　', '\t'),
    (left, right, next, mark, space) => {
      const query = left + mark + right + space + next;
      const first = normalizePartSearchQuery(left + right);
      const second = normalizePartSearchQuery(next);
      expect(normalizePartSearchQuery(query).split(/\s+/)).toEqual([first, second]);
      expect(buildTokenGroupsForSearch(query).tokenGroups).toEqual([[first], [second]]);
    }
  ));
});
