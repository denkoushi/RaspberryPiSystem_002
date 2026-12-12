import { beforeEach, describe, expect, it, vi } from 'vitest';

const prismaMock = vi.hoisted(() => ({
  csvDashboard: { findFirst: vi.fn() },
  csvDashboardRow: { count: vi.fn(), findMany: vi.fn() },
}));

vi.mock('../../../lib/prisma.js', () => ({ prisma: prismaMock }));

import { CsvDashboardService } from '../csv-dashboard.service.js';

describe('CsvDashboardService.getPageData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.csvDashboard.findFirst.mockResolvedValue({
      id: 'dashboard-1',
      templateType: 'TABLE',
      templateConfig: { rowsPerPage: 50 },
    });
  });

  it('reads only the requested page from the database and counts all rows', async () => {
    prismaMock.csvDashboardRow.count.mockResolvedValue(1_026_277);
    prismaMock.csvDashboardRow.findMany.mockResolvedValue([{ rowData: { FKOJUN: '10' } }]);

    const page = await new CsvDashboardService().getPageData('dashboard-1', 3, 365);

    const findManyArgs = prismaMock.csvDashboardRow.findMany.mock.calls[0][0];
    expect(findManyArgs).toMatchObject({
      skip: 100,
      take: 50,
      select: { rowData: true },
      orderBy: [{ occurredAt: 'desc' }, { id: 'asc' }],
    });
    expect(findManyArgs.where).toEqual(prismaMock.csvDashboardRow.count.mock.calls[0][0].where);
    expect(findManyArgs.where.csvDashboardId).toBe('dashboard-1');
    expect(page).toEqual({ pageNumber: 3, totalPages: 20526, rows: [{ FKOJUN: '10' }] });
  });

  it('returns one empty page when the period has no rows', async () => {
    prismaMock.csvDashboardRow.count.mockResolvedValue(0);
    prismaMock.csvDashboardRow.findMany.mockResolvedValue([]);

    const page = await new CsvDashboardService().getPageData('dashboard-1', 1, 1);

    expect(prismaMock.csvDashboardRow.findMany.mock.calls[0][0]).toMatchObject({ skip: 0, take: 50 });
    expect(page).toEqual({ pageNumber: 1, totalPages: 1, rows: [] });
  });

  it('skips counting when the caller does not use the page count', async () => {
    prismaMock.csvDashboardRow.findMany.mockResolvedValue([{ rowData: { FKOJUN: '10' } }]);

    const page = await new CsvDashboardService().getPageData('dashboard-1', 1, 365, { countPages: false });

    expect(prismaMock.csvDashboardRow.count).not.toHaveBeenCalled();
    expect(page).toEqual({ pageNumber: 1, totalPages: 1, rows: [{ FKOJUN: '10' }] });
  });
});
