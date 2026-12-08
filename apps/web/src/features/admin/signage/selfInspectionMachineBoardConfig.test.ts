import { describe, expect, it } from 'vitest';

import { parseSelfInspectionSlideInterval } from './selfInspectionMachineBoardConfig';

describe('parseSelfInspectionSlideInterval', () => {
  it.each([
    ['', undefined],
    ['30', 30],
    ['３０', 30],
    ['0', null],
    ['1.5', null],
    ['数字以外', null]
  ])('reads %j as %j', (input, expected) => {
    expect(parseSelfInspectionSlideInterval(input)).toBe(expected);
  });
});
