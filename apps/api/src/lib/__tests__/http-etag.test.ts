import { describe, expect, it } from 'vitest';

import { ifNoneMatchSatisfied } from '../http-etag.js';

describe('ifNoneMatchSatisfied', () => {
  it.each([
    ['"a"', '"a"'],
    ['W/"a"', 'W/"a"'],
    ['W/"a"', '"a"'],
    ['"a"', 'W/"a"'],
    ['"b", W/"a", "c"', '"a"'],
    ['"b", "a,b"', 'W/"a,b"'],
    ['*', 'W/"a"']
  ])('matches %s against %s', (header, tag) => {
    expect(ifNoneMatchSatisfied(header, tag)).toBe(true);
  });

  it('accepts repeated headers', () => {
    expect(ifNoneMatchSatisfied(['"b"', '"a"'], 'W/"a"')).toBe(true);
  });

  it.each([
    ['W/"b"', '"a"'],
    ['"a,*,b"', '"a"'],
    ['*, "b"', '"a"'],
    ['"b", *', '"a"'],
    [['*', '"b"'], '"a"'],
    ['abc', '"abc"'],
    ['', '"a"'],
    [undefined, '"a"'],
    ['*', '']
  ])('rejects %s against %s', (header, tag) => {
    expect(ifNoneMatchSatisfied(header, tag)).toBe(false);
  });
});
