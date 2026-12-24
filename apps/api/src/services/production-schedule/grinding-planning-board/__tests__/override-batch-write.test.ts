import { expect, it } from 'vitest';

import { changedRankOverride } from '../override-batch-write.js';

it('writes the rank and pin together, preserves omitted pins and allows undo at the same rank', () => {
  const row = changedRankOverride('site', new Map(), 'row:a', null, 3, true)!;
  expect(row).toMatchObject({ alternateRank: 3, orderPinned: true });
  const saved = new Map([['row:a', { ...row, csvDashboardId: 'board', version: 1, createdAt: new Date(), updatedAt: new Date() }]]);
  expect(changedRankOverride('site', saved, 'row:a', null, 2)).toMatchObject({ alternateRank: 2, orderPinned: true });
  expect(changedRankOverride('site', saved, 'row:a', null, 3, false)).toMatchObject({ alternateRank: 3, orderPinned: false });
});
