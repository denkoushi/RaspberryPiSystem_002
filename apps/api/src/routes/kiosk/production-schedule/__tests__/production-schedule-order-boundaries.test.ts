import { describe, expect, it } from 'vitest';

import {
  productionScheduleAutoRankBodySchema,
  productionScheduleLeaderboardBoardContinueBodySchema,
  productionScheduleOrderBodySchema
} from '../shared.js';

const id = '00000000-0000-4000-8000-000000000001';
const resourceCd = '021';

describe('manual order and auto rank', () => {
  it.each([null, 1, 10])('allows clear or an endpoint of the manual rank range (%s)', orderNumber => {
    expect(productionScheduleOrderBodySchema.parse({ resourceCd, orderNumber })).toEqual({ resourceCd, orderNumber });
  });

  it.each([0, 11, 1.5, '1', NaN, Infinity])('rejects invalid ranks in both paths (%s)', orderNumber => {
    expect(productionScheduleOrderBodySchema.safeParse({ resourceCd, orderNumber }).success).toBe(false);
    const assignments = [{ rowId: id, orderNumber }];
    expect(productionScheduleAutoRankBodySchema.safeParse({ resourceCd, assignments }).success).toBe(false);
  });

  it('accepts a full permutation, but never clearing or aliasing one of the ten rows', () => {
    const assignments = Array.from({ length: 10 }, (_, i) => ({ rowId: id.slice(0, -1) + i, orderNumber: 10 - i }));
    const parse = (rows: unknown[]) => productionScheduleAutoRankBodySchema.safeParse({ resourceCd, assignments: rows }).success;
    expect(parse(assignments)).toBe(true);
    expect(parse([{ rowId: id, orderNumber: null }])).toBe(false);
    expect(parse([{ rowId: id, orderNumber: 10 }, ...assignments.slice(1)])).toBe(false);
    expect(parse([{ ...assignments[0], orderNumber: 9 }, ...assignments.slice(1)])).toBe(false);
  });
});

describe('leader board per-resource continuation', () => {
  const first = { resourceCd, hasMore: false };
  const next = { resourceCd: '022', hasMore: true };
  const parse = (resourceSlices: unknown[]) => productionScheduleLeaderboardBoardContinueBodySchema.safeParse({
    boardResourceCds: '021,022', resourceSlices
  }).success;

  it.each([{ cursor: 0, snapshotId: id }, { cursor: 5_000_000, snapshotId: id }, { excludeRowIds: [id] }])(
    'allows a finished slice followed by a resumable slice %j', resume => {
      expect(parse([first, { ...next, ...resume }])).toBe(true);
    }
  );

  it.each([
    {}, { cursor: 0 }, { snapshotId: id }, { snapshotId: id, cursor: -1 },
    { snapshotId: id, cursor: 5_000_001 }, { snapshotId: id, cursor: 1.5 }, { excludeRowIds: [] }
  ])('refuses an unusable continuation on the second resource %j', resume => {
    expect(parse([first, { ...next, ...resume }])).toBe(false);
  });

  it('checks resource identity and order even if every slice is finished', () => {
    const second = { ...next, hasMore: false };
    expect(parse([first, second])).toBe(true);
    expect(parse([second, first])).toBe(false);
    expect(parse([first, first])).toBe(false);
    expect(parse([first])).toBe(false);
  });
});
