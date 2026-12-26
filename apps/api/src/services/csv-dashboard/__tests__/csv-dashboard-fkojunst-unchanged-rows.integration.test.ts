import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import {
  PRODUCTION_SCHEDULE_DASHBOARD_ID as SCHEDULE,
  PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID as MAIL,
} from '../../production-schedule/constants.js';
import { buildProductionScheduleFkojunstStatusMailDashboardDefinition } from '../../production-schedule/fkojunst-status-mail-dashboard.definition.js';
import {
  loadFkojunstMailSyncSnapshot,
  runFkojunstMailReplacementTransaction,
} from '../../production-schedule/fkojunst-status-mail-sync.pipeline.js';
import { CsvDashboardIngestor } from '../csv-dashboard-ingestor.js';

const PRODUCT_NO = '0003950301';
const DATE = '12/01/2026 10:00:00';
const scheduleColumns = ['ProductNo', 'FSEIBAN', 'FHINCD', 'FKOJUN', 'FSIGENCD'];

/** 見出しは FKOJUN,FKOJUNST,FKOTEICD,FSEZONO,FUPDTEDT。 */
const mailRow = (status: string, resource: string, date = DATE, productNo = PRODUCT_NO) =>
  ['10', status, resource, productNo, date];

let mailSeq = 0;
const publish = async () =>
  runFkojunstMailReplacementTransaction(prisma, await loadFkojunstMailSyncSnapshot(prisma));
/** 取り込みだけ(反映しない)。 */
const receive = (...rows: string[][]) => {
  const csv = [['FKOJUN', 'FKOJUNST', 'FKOTEICD', 'FSEZONO', 'FUPDTEDT'], ...rows].map((row) => row.join(',')).join('\n');
  return new CsvDashboardIngestor().ingestFromGmail(MAIL, csv, `fkojunst-unchanged-${++mailSeq}`);
};
const ingest = async (...rows: string[][]) => {
  const result = await receive(...rows);
  await publish();
  return result;
};

const currentStatus = async (resource: string) => {
  const where = { sourceCsvDashboardId: MAIL };
  const found = resource === '021'
    ? await prisma.productionScheduleFkojunstMailStatus.findFirst({ where: { ...where, fkoteicd: resource } })
    : await prisma.productionScheduleFkojunstResourceSwapEvidence.findFirst({ where: { ...where, resourceCd: resource } });
  return found?.statusCode;
};

const storedRows = async () => new Map(
  (await prisma.csvDashboardRow.findMany({ where: { csvDashboardId: MAIL } })).map((row) => {
    const data = row.rowData as Record<string, string>;
    return [`${data.FKOTEICD}:${data.FSEZONO}`, row];
  })
);

const addScheduleRow = (productNo: string, seiban: string) =>
  prisma.csvDashboardRow.create({
    data: {
      csvDashboardId: SCHEDULE,
      occurredAt: new Date(),
      rowData: { ProductNo: productNo, FSEIBAN: seiban, FHINCD: 'MD004250000', FKOJUN: '10', FSIGENCD: '021' },
    },
  });

const cleanup = async () => {
  await prisma.csvDashboard.deleteMany({ where: { id: { in: [SCHEDULE, MAIL] } } });
  await prisma.productionScheduleFkojunstResourceSwapEvidence.deleteMany({ where: { sourceCsvDashboardId: MAIL } });
};

describe('状態メールの中身が同じ行は書き直さない (PostgreSQL)', () => {
  beforeEach(async () => {
    await cleanup();
    await prisma.csvDashboard.create({
      data: {
        id: SCHEDULE,
        name: 'ProductionSchedule_Test',
        ingestMode: 'DEDUP',
        columnDefinitions: scheduleColumns.map((name) => ({
          internalName: name, displayName: name, csvHeaderCandidates: [name], dataType: 'string',
        })),
        templateType: 'TABLE',
        templateConfig: { rowsPerPage: 10, fontSize: 14, displayColumns: [] },
      },
    });
    await prisma.csvDashboard.create({ data: { id: MAIL, ...buildProductionScheduleFkojunstStatusMailDashboardDefinition() } });
    await addScheduleRow(PRODUCT_NO, 'BA1S6351');
  });

  afterAll(async () => {
    await cleanup();
    await prisma.$disconnect();
  });

  it('writes only new and changed rows', async () => {
    await ingest(mailRow('S', '021'), mailRow('S', '301'));
    const before = await storedRows();

    const result = await ingest(mailRow('R', '021'), mailRow('S', '301'), mailRow('S', '021', DATE, '0003950302'));

    expect(result).toMatchObject({ rowsAdded: 2, rowsSkipped: 1 });
    const after = await storedRows();
    const unchanged = `301:${PRODUCT_NO}`;
    expect(after.get(unchanged)?.updatedAt).toEqual(before.get(unchanged)?.updatedAt);
    expect(after.get(unchanged)?.sourceIngestRunId).toBe(before.get(unchanged)?.sourceIngestRunId);
    expect(after.get(`021:${PRODUCT_NO}`)?.sourceIngestRunId).toBe(result.ingestRunId);
    expect(after.has('021:0003950302')).toBe(true);
    expect(await currentStatus('021')).toBe('R');
    expect(await currentStatus('301')).toBe('S');
  });

  it.each(['021', '301'])('takes back a stored row after an unparseable row (resource %s)', async (resource) => {
    await ingest(mailRow('S', resource));
    expect(await currentStatus(resource)).toBe('S');
    await ingest(mailRow('R', resource, 'unparseable'));
    expect(await currentStatus(resource)).toBe('R');
    await ingest(mailRow('S', resource));
    expect(await currentStatus(resource)).toBe('S');
  });

  it('prefers a stored row that follows an unparseable row in the same mail', async () => {
    await ingest(mailRow('S', '021'));
    await ingest(mailRow('R', '021', 'unparseable'), mailRow('S', '021'));
    expect(await currentStatus('021')).toBe('S');
  });

  it('takes back a stored row for a product that is not yet scheduled', async () => {
    const productNo = '0003950309';
    for (const [status, date] of [['S', DATE], ['R', 'unparseable'], ['S', DATE]]) {
      await ingest(mailRow(status!, '021', date, productNo));
    }
    await addScheduleRow(productNo, 'BA1S6359');
    await publish();
    expect(await currentStatus('021')).toBe('S');
  });

  it('takes back a stored row when the unparseable run was never published', async () => {
    await ingest(mailRow('S', '021'));
    await receive(mailRow('R', '021', 'unparseable'));
    await ingest(mailRow('S', '021'));
    expect(await currentStatus('021')).toBe('S');
  });

  it('takes back the newer readable row after an unparseable row and an older readable row', async () => {
    const p1 = mailRow('S', '021', '12/10/2026 10:00:00');
    await ingest(p1);
    await ingest(mailRow('R', '021', 'unparseable'));
    await ingest(mailRow('P', '021', '12/05/2026 10:00:00'));
    await ingest(p1);
    expect(await currentStatus('021')).toBe('S');
  });

  it('keeps skipping other processes while one has an unparseable row', async () => {
    await ingest(mailRow('S', '021'), mailRow('S', '301'));
    const key = `301:${PRODUCT_NO}`;
    const before = (await storedRows()).get(key);

    const result = await ingest(mailRow('R', '021', 'unparseable'), mailRow('S', '021'), mailRow('S', '301'));

    const after = (await storedRows()).get(key);
    expect(after?.updatedAt).toEqual(before?.updatedAt);
    expect(after?.sourceIngestRunId).toBe(before?.sourceIngestRunId);
    expect(after?.sourceIngestRunId).not.toBe(result.ingestRunId);
  });
});
