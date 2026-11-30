import { describe, expect, it } from 'vitest';

import { isFeedbackItemVisible, readFeedbackPageRanges } from './procedureFeedbackPages';

describe('readFeedbackPageRanges', () => {
  it.each<[string, number[][]]>([
    ['3ページ目の写真はどちら向きですか', [[3, 3]]],
    ['１２ページ目の値', [[12, 12]]],
    ['1、2ページ目の手順', [[1, 1], [2, 2]]],
    ['1ページ目と3ページ目の写真', [[1, 1], [3, 3]]],
    ['1ページ目の写真と、4ページ目の図', [[1, 1], [4, 4]]],
    ['1〜3ページ目の手順', [[1, 3]]],
    ['1ページ目から3ページ目までの手順', [[1, 3]]],
    ['1～2、5ページ目', [[1, 2], [5, 5]]],
    ['2ページ目まで', []],
    ['3ページ目以降の写真', []],
    ['1ページ目と、3ページ目以降の写真', []],
    ['全部で3ページあります', []],
    ['全体に写真が少ない', []],
    ['三ページ目の写真', []],
  ])('%s', (text, expected) => {
    expect(readFeedbackPageRanges(text)).toEqual(expected);
  });
});

it('今の文書に無いページだけの感想は常に出す', () => {
  expect(isFeedbackItemVisible('9ページ目の写真', [1], 3)).toBe(true);
  expect(isFeedbackItemVisible('0ページ目の写真', [1], 3)).toBe(true);
  expect(isFeedbackItemVisible('2ページ目と9ページ目の写真', [1], 3)).toBe(false);
  expect(isFeedbackItemVisible('2ページ目と9ページ目の写真', [2], 3)).toBe(true);
});
