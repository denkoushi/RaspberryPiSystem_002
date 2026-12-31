import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as D } from '../constants.js';
import { pruneCompletedGrindingPlanningBoardSeibans, readMachiningCompletionBySeiban } from '../grinding-planning-board/completion.js';
import { readFseibansWithOpenRow } from '../grinding-planning-board/source.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';

process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/borrow_return';

const P = `ITPRN-${randomUUID().slice(0, 6)}`;
const siteKey = `${P}-site`;
const policy = { grindingResourceCds: ['305'], cuttingExcludedResourceCds: ['10', 'MSZ'] };

type Row = { resource?: string; part?: string; productNo?: string; manual?: boolean; external?: boolean;
  pieces?: boolean[]; missingProcess?: string; superseded?: boolean; createdAt?: string };
type Status = 'unfinished' | 'completed' | 'no-machining';
const cases: Array<{ name: string; status: Status; open: boolean; rows: Row[] }> = [
  { name: 'open', status: 'unfinished', open: true, rows: [{}] },
  { name: 'mixed', status: 'unfinished', open: true, rows: [{ manual: true }, { part: 'OTHER' }] },
  { name: 'manual', status: 'completed', open: false, rows: [{ manual: true }] },
  { name: 'external', status: 'completed', open: false, rows: [{ external: true }] },
  { name: 'false-flags', status: 'unfinished', open: true, rows: [{ manual: false, external: false }] },
  { name: 'pieces-done', status: 'completed', open: false, rows: [{ pieces: [true, true] }] },
  { name: 'pieces-open', status: 'unfinished', open: false, rows: [{ pieces: [true, false] }] },
  { name: 'pieces-empty', status: 'unfinished', open: true, rows: [{ pieces: [] }] },
  { name: 'machine', status: 'no-machining', open: false, rows: [{ part: '  MH-1 ' }, { part: '\tsh-2\u3000' }] },
  { name: 'outside', status: 'no-machining', open: false, rows: [{ resource: '10' }, { resource: ' msz ', part: 'B' }, { resource: '', part: 'C' }] },
  { name: 'blank', status: 'no-machining', open: false, rows: [{ resource: '\t\u3000' }] },
  { name: 'older-duplicate', status: 'completed', open: false, rows: [{ createdAt: '2026-12-01' }, { createdAt: '2026-12-02', manual: true }] },
  { name: 'newer-duplicate', status: 'unfinished', open: true, rows: [{ createdAt: '2026-12-01', manual: true }, { createdAt: '2026-12-02' }] },
  { name: 'superseded', status: 'completed', open: false, rows: [{ productNo: '1', superseded: true }, { productNo: '2', manual: true }] },
  { name: 'missing-hours', status: 'unfinished', open: false, rows: [{ manual: true, missingProcess: '990' }] }
];
const seiban = (name: string) => `${P}-${name}`;
const rowIds: string[] = [];

async function createRow(fseiban: string, row: Row) {
  const key = { FSEIBAN: fseiban, FHINCD: row.part ?? 'PART', FSIGENCD: row.resource ?? '305', FKOJUN: '10',
    ProductNo: row.productNo ?? '1' };
  const { id } = await prisma.csvDashboardRow.create({
    data: { csvDashboardId: D, occurredAt: new Date('2026-12-01T00:00:00Z'), dataHash: `${P}-${randomUUID()}`, rowData: key,
      ...(row.createdAt && { createdAt: new Date(row.createdAt) }),
      supersededAt: row.superseded ? new Date('2026-12-02T00:00:00Z') : null },
    select: { id: true }
  });
  rowIds.push(id);
  const link = { csvDashboardRowId: id, csvDashboardId: D };
  if (row.manual !== undefined) await prisma.productionScheduleProgress.create({ data: { ...link, isCompleted: row.manual } });
  if (row.external !== undefined) {
    await prisma.productionScheduleExternalCompletion.create({ data: { ...link, isExternallyCompleted: row.external } });
  }
  if (row.pieces) {
    await prisma.productionScheduleSessakuPieceSet.create({ data: {
      csvDashboardId: D, fseiban, fhincd: key.FHINCD, fsigencd: key.FSIGENCD, fkojun: key.FKOJUN, productNo: key.ProductNo,
      pieces: { create: row.pieces.map((isCompleted, i) => ({ position: i + 1, quantity: 1, isCompleted, completedAt: isCompleted ? new Date() : null })) }
    } });
  }
  if (row.missingProcess) {
    await prisma.productionScheduleMissingStandardHoursProcess.create({ data: {
      ...link, fsezono: `${P}-M`, fkojun: row.missingProcess, fkoteicd: '305', statusCode: 'S', sourceUpdatedAt: new Date()
    } });
  }
}

describe('completed seiban pruning against the database', () => {
  beforeAll(async () => {
    await prisma.csvDashboard.upsert({
      where: { id: D },
      create: { id: D, name: 'prune-completed-seibans-integration', columnDefinitions: [], templateType: 'TABLE',
        templateConfig: {}, ingestMode: 'DEDUP', dedupKeyColumns: ['FSEIBAN', 'FHINCD', 'FSIGENCD', 'FKOJUN'], enabled: true },
      update: {}
    });
    await prisma.productionScheduleResourceCategoryConfig.create({
      data: { csvDashboardId: D, location: siteKey, cuttingExcludedResourceCds: policy.cuttingExcludedResourceCds }
    });
    for (const { name, rows } of cases) for (const row of rows) await createRow(seiban(name), row);
    await createRow(seiban('by-policy'), { resource: 'ZZ9' });
  });

  afterAll(async () => {
    await prisma.productionScheduleGrindingPlanningBoardState.deleteMany({ where: { siteKey } });
    await prisma.productionScheduleResourceCategoryConfig.deleteMany({ where: { location: siteKey } });
    await prisma.productionScheduleSessakuPieceSet.deleteMany({ where: { fseiban: { startsWith: P } } });
    await prisma.productionScheduleMissingStandardHoursProcess.deleteMany({ where: { csvDashboardRowId: { in: rowIds } } });
    await prisma.csvDashboardRow.deleteMany({ where: { id: { in: rowIds } } });
  });

  it.each(cases)('$name: $status, returned as open: $open', async ({ name, status, open }) => {
    const fseiban = seiban(name);
    const judged = (await readMachiningCompletionBySeiban(siteKey, [fseiban], policy)).get(fseiban);
    const found = (await readFseibansWithOpenRow(prisma, [fseiban], policy)).has(fseiban);
    expect({ status: judged, open: found }).toEqual({ status, open });
  });

  it('classifies resources by the given policy', async () => {
    const fseiban = seiban('by-policy');
    await expect(readFseibansWithOpenRow(prisma, [fseiban], policy)).resolves.toEqual(new Set([fseiban]));
    await expect(readFseibansWithOpenRow(prisma, [fseiban], { ...policy, cuttingExcludedResourceCds: ['ZZ9'] }))
      .resolves.toEqual(new Set());
  });

  it('unregisters only the completed seibans and keeps the order of the rest', async () => {
    await expect(getResourceCategoryPolicy({ siteKey })).resolves.toMatchObject({
      cuttingExcludedResourceCds: policy.cuttingExcludedResourceCds });
    const order = cases.map(({ name }) => seiban(name));
    const board = { csvDashboardId: D, siteKey };
    await prisma.productionScheduleGrindingPlanningBoardState.create({ data: { ...board, seibanOrder: [] } });
    const key = { ...board, process: 'grinding' };
    await prisma.productionScheduleGrindingPlanningBoardProcessState.upsert({
      where: { csvDashboardId_siteKey_process: key }, create: { ...key, seibanOrder: order }, update: { seibanOrder: order }
    });
    await pruneCompletedGrindingPlanningBoardSeibans();
    const saved = await prisma.productionScheduleGrindingPlanningBoardProcessState.findUniqueOrThrow({
      where: { csvDashboardId_siteKey_process: key } });
    expect(saved.seibanOrder).toEqual(cases.filter(({ status }) => status !== 'completed').map(({ name }) => seiban(name)));
  });
});
