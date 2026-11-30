import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { isFeedbackItemVisible } from './procedureFeedbackPages';

const page = fc.integer({ min: 1, max: 60 });

describe('isFeedbackItemVisible の性質', () => {
  it('どんな文でも、どこかのページを開けば必ず読める', () => {
    const text = fc.oneof(fc.string(), fc.array(fc.oneof(
      fc.nat(200).map(String), fc.constantFrom('ページ目', 'ページ', '、', '〜', 'から', 'まで', '以降', 'の写真', '１'),
    )).map(parts => parts.join('')));
    fc.assert(fc.property(text, page, (value, pageCount) => {
      expect(Array.from({ length: pageCount }, (_, index) => index + 1)
        .some(current => isFeedbackItemVisible(value, [current], pageCount))).toBe(true);
    }));
  });

  it('見開きで出る感想は、2ページのどちらかで出る感想と同じ', () => {
    fc.assert(fc.property(page, page, fc.integer({ min: 2, max: 60 }), (named, start, pageCount) => {
      const left = Math.min(start, pageCount - 1);
      const value = `${named}ページ目の写真`;
      expect(isFeedbackItemVisible(value, [left, left + 1], pageCount))
        .toBe(isFeedbackItemVisible(value, [left], pageCount) || isFeedbackItemVisible(value, [left + 1], pageCount));
    }));
  });
});
