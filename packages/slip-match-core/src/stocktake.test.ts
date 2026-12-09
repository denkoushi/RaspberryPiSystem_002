import { describe, expect, it } from 'vitest';

import { stocktakePartKey, stocktakePartMatchKey } from './stocktake.js';

describe('stocktakePartMatchKey', () => {
  const base = { fseiban: 'AB1', fhincd: 'MD005044132' };

  it('matches numeric suffixes and annotations while the exact key retains them', () => {
    const part = { fseiban: 'ab1', fhincd: 'md005044132-002(A)-1' };
    expect(stocktakePartMatchKey(part)).toBe(stocktakePartMatchKey(base));
    expect(stocktakePartKey(part)).not.toBe(stocktakePartKey(base));
  });

  it.each(['MD005044132-SA', 'MD005044132-002T'])('keeps %s distinct', fhincd => {
    expect(stocktakePartMatchKey({ ...base, fhincd })).not.toBe(stocktakePartMatchKey(base));
  });
});
