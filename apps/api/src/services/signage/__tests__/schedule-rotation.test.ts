import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { getWeightedRotation, isInSignagePeriod } from '../schedule-rotation.js';

describe('signage JST calendar bounds', () => {
  const startsOn = new Date('2026-12-10');
  const endsOn = new Date('2026-12-11');

  it.each([
    ['2026-12-09T14:59:59.999Z', false],
    ['2026-12-09T15:00:00.000Z', true],
    ['2026-12-11T14:59:59.999Z', true],
    ['2026-12-11T15:00:00.000Z', false],
  ])('checks both inclusive dates at %s', (instant, expected) => {
    expect(isInSignagePeriod({ startsOn, endsOn }, new Date(instant))).toBe(expected);
  });

  it('allows missing calendar bounds', () => {
    expect(isInSignagePeriod({ startsOn, endsOn: null }, new Date('2026-12-25'))).toBe(true);
    expect(isInSignagePeriod({ startsOn: null, endsOn }, new Date('2026-12-01'))).toBe(true);
  });
});

describe('weighted schedule rotation', () => {
  it.each([
    [0, 0, 15],
    [14, 0, 1],
    [15, 1, 30],
    [44, 1, 1],
    [45, 2, 60],
    [105, 0, 15],
  ])('selects the weighted slot and countdown at second %i', (second, currentIndex, secondsUntilSwitch) => {
    expect(getWeightedRotation([{ displaySeconds: 15 }, { displaySeconds: null }, { displaySeconds: 60 }], 30, new Date(second * 1000)))
      .toEqual({ currentIndex, secondsUntilSwitch });
  });

  it('matches the previous fixed interval formula for all-null schedules', () => {
    fc.assert(fc.property(fc.integer({ min: 2, max: 100 }), fc.integer({ min: 10, max: 3600 }), fc.nat(), (count, interval, second) => {
      const position = second % (count * interval);
      expect(getWeightedRotation(Array.from({ length: count }, () => ({ displaySeconds: null })), interval, new Date(second * 1000)))
        .toEqual({ currentIndex: Math.floor(position / interval), secondsUntilSwitch: interval - position % interval });
    }));
  });
});
