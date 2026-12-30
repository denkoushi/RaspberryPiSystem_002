import { describe, expect, it, vi } from 'vitest';

import { readCurrentMailStatuses } from '../fkojunst-mail-status-projection.reader.js';

describe('readCurrentMailStatuses', () => {
  it.each([0, 1, 20_000, 45_000])('%i 行を、分けて読んでも抜けも重なりもなく返す', async (total) => {
    const all = Array.from({ length: total }, (_, i) => ({ csvDashboardRowId: String(i).padStart(6, '0') }));
    const findMany = vi.fn(async ({ where, take }: { where: { csvDashboardRowId: { gt: string } }; take: number }) =>
      all.filter((row) => row.csvDashboardRowId > where.csvDashboardRowId.gt).slice(0, take));
    const current = await readCurrentMailStatuses({ productionScheduleFkojunstMailStatus: { findMany } } as never,
      { csvDashboardId: 'schedule', sourceCsvDashboardId: 'mail' });
    expect([...current.keys()]).toEqual(all.map((row) => row.csvDashboardRowId));
    expect(findMany).toHaveBeenCalledTimes(Math.floor(total / 20_000) + 1);
  });
});
