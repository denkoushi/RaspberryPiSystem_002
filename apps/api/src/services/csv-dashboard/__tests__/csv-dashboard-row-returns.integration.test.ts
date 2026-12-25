import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../production-schedule/constants.js';
import { calculateProductionScheduleDataHash } from '../../production-schedule/row-resolver/index.js';
import { CsvDashboardIngestor } from '../csv-dashboard-ingestor.js';

vi.mock('../../production-schedule/production-schedule-part-name-lookup-rebuild.js', () => ({
  requestProductionSchedulePartNameLookupRebuild: vi.fn().mockResolvedValue(undefined),
}));

const D = PRODUCTION_SCHEDULE_DASHBOARD_ID;
const columns = ['ProductNo', 'FSEIBAN', 'FHINCD', 'FKOJUN', 'FSIGENCD', 'FSTTYOTEIYMD'];
const plannedAt = new Date().toISOString();
const order = ['0003950301', 'BA1S6351', 'MD004250000', '200', '305', plannedAt];
const other = ['0003950302', 'BA1S6352', 'MD004250000', '200', '305', plannedAt];
const hashes = [order, other].map((values) =>
  calculateProductionScheduleDataHash(Object.fromEntries(columns.map((name, i) => [name, values[i]!]))));
const ingestor = new CsvDashboardIngestor();

let mailSeq = 0;
const ingest = (receivedAt: string, ...rows: string[][]) =>
  ingestor.ingestFromGmail(D, [columns, ...rows].map((row) => row.join(',')).join('\n'),
    `row-returns-${++mailSeq}`, undefined, undefined, new Date(receivedAt));
const revision = async () =>
  (await prisma.csvDashboardRawRevision.findUniqueOrThrow({ where: { csvDashboardId: D } })).revision;

describe('生産日程から消えた注文が同じ中身で戻る取り込み (PostgreSQL)', () => {
  beforeAll(async () => {
    await prisma.csvDashboard.deleteMany({ where: { id: D } });
    await prisma.csvDashboard.create({
      data: {
        id: D,
        name: 'ProductionSchedule_Test',
        ingestMode: 'DEDUP',
        columnDefinitions: columns.map((name) => ({
          internalName: name, displayName: name, csvHeaderCandidates: [name], dataType: 'string',
        })),
        dateColumnName: 'FSTTYOTEIYMD',
        templateType: 'TABLE',
        templateConfig: { rowsPerPage: 10, fontSize: 14, displayColumns: [] },
      },
    });
  });

  afterAll(async () => {
    await prisma.csvDashboard.deleteMany({ where: { id: D } });
    await prisma.productionScheduleRowSeen.deleteMany({ where: { dataHash: { in: hashes } } });
    await prisma.$disconnect();
  });

  it('advances the row revision only when the order comes back', async () => {
    await ingest('2026-12-20T00:00:00Z', order, other);
    const day = await ingest('2026-12-22T00:00:00Z', other);
    await prisma.csvDashboardIngestRun.update({ where: { id: day.ingestRunId }, data: { scheduleDayCompletedAt: new Date() } });
    const dropped = await revision();

    const returned = await ingest('2026-12-23T00:00:00Z', order, other);
    expect(returned.rowsAdded).toBe(0);
    const afterReturn = await revision();
    expect(afterReturn).toBeGreaterThan(dropped);

    await ingest('2026-12-24T00:00:00Z', order, other);
    expect(await revision()).toBe(afterReturn);
  });
});
