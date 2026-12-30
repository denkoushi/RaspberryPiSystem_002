import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import { CsvDashboardIngestor } from '../csv-dashboard-ingestor.js';
import { createCsvDashboardRows } from '../csv-dashboard-row-create.js';

const dashboardId = randomUUID();
const rowsOf = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ csvDashboardId: dashboardId, occurredAt: new Date(), rowData: { i } }));
const storedRows = () => prisma.csvDashboardRow.findMany({ where: { csvDashboardId: dashboardId } });

describe('CSV の行をまとめて足す (PostgreSQL)', () => {
  beforeAll(async () => {
    await prisma.csvDashboard.create({
      data: {
        id: dashboardId,
        name: 'RowCreate_Test',
        ingestMode: 'APPEND',
        columnDefinitions: [{ internalName: 'h1', displayName: 'h1', csvHeaderCandidates: ['h1'], dataType: 'string' }],
        templateType: 'TABLE',
        templateConfig: { rowsPerPage: 10, fontSize: 14, displayColumns: [] },
      },
    });
  });

  beforeEach(async () => {
    await prisma.csvDashboardRow.deleteMany({ where: { csvDashboardId: dashboardId } });
  });

  afterAll(async () => {
    await prisma.csvDashboard.deleteMany({ where: { id: dashboardId } });
    await prisma.$disconnect();
  });

  it('adds every row with one shared createdAt equal to updatedAt', async () => {
    await createCsvDashboardRows(rowsOf(401));

    const rows = await storedRows();
    expect(rows).toHaveLength(401);
    expect(new Set(rows.map((row) => row.createdAt.getTime())).size).toBe(1);
    expect(rows.every((row) => row.updatedAt?.getTime() === row.createdAt.getTime())).toBe(true);
  });

  it('keeps no rows when a later batch fails', async () => {
    const rows = rowsOf(401);
    rows[300] = { ...rows[300]!, csvDashboardId: randomUUID() };

    await expect(createCsvDashboardRows(rows)).rejects.toThrow();

    expect(await storedRows()).toHaveLength(0);
  });

  it('stamps appended rows between the start and completion of the ingest run', async () => {
    const csv = ['h1', ...Array.from({ length: 401 }, (_, i) => `v${i}`)].join('\n');

    const result = await new CsvDashboardIngestor().ingestFromGmail(dashboardId, csv);

    const run = await prisma.csvDashboardIngestRun.findUniqueOrThrow({ where: { id: result.ingestRunId } });
    const rows = await storedRows();
    expect(rows).toHaveLength(result.rowsAdded);
    expect(result.rowsAdded).toBe(401);
    for (const row of rows) {
      expect(row.createdAt.getTime()).toBeGreaterThanOrEqual(run.startedAt.getTime());
      expect(row.createdAt.getTime()).toBeLessThanOrEqual(run.completedAt!.getTime());
    }
  });
});
