import { beforeEach, describe, expect, it } from 'vitest';

import {
  clearLeaderboardCanonicalRowCacheForTests,
  getLeaderboardCanonicalRows,
  putLeaderboardCanonicalRows
} from '../leaderboard-canonical-row-cache.js';
import type { LeaderboardScheduleRowSql } from '../leaderboard-schedule-row.types.js';

const key = { siteKey: 'site-a', generationToken: 'generation-1' };

function row(id: string, overrides: Partial<LeaderboardScheduleRowSql> = {}): LeaderboardScheduleRowSql {
  return {
    id,
    seibanJoinKey: 'ORDER-A',
    occurredAt: new Date('2026-09-09T00:00:00.000Z'),
    updatedAt: new Date('2026-09-09T00:00:00.000Z'),
    rowData: { FSEIBAN: 'ORDER-A', FHINCD: id, FSIGENCD: '305', FKOJUN: '1' },
    processingOrder: null,
    globalRank: null,
    note: null,
    processingType: null,
    dueDate: null,
    plannedQuantity: null,
    plannedStartDate: null,
    plannedEndDate: null,
    ...overrides
  };
}

describe('leaderboard canonical row cache', () => {
  beforeEach(() => clearLeaderboardCanonicalRowCacheForTests());

  it('does not reuse another generation or rank context', () => {
    putLeaderboardCanonicalRows({ key: { ...key, rankContext: 'site-a|site-a' }, rows: [row('row-1')], coverage: 'rank' });
    expect(getLeaderboardCanonicalRows({ key, rowIds: ['row-1'], coverage: 'identity' }).missingIds).toEqual(['row-1']);
    expect(getLeaderboardCanonicalRows({ key: { ...key, generationToken: 'generation-2' }, rowIds: ['row-1'], coverage: 'identity' }).missingIds).toEqual(['row-1']);
    expect(getLeaderboardCanonicalRows({ key: { ...key, rankContext: 'site-b|site-b' }, rowIds: ['row-1'], coverage: 'rank' }).missingIds).toEqual(['row-1']);
  });

  it('uses only explicitly requested row ids', () => {
    putLeaderboardCanonicalRows({
      key,
      rows: [
        row('row-a', { rowData: { FSEIBAN: 'ORDER-A' } }),
        row('row-b', { rowData: { FSEIBAN: 'ORDER-B' } })
      ],
      coverage: 'identity'
    });
    const result = getLeaderboardCanonicalRows({ key, rowIds: ['row-b', 'row-c'], coverage: 'identity' });
    expect(result.rows.map((item) => item.id)).toEqual(['row-b']);
    expect(result.missingIds).toEqual(['row-c']);
  });
});
