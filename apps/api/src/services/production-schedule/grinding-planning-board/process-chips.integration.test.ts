import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../constants.js';
import { buildLeaderboardPartFooterChipLookupKey } from '../leaderboard/leaderboard-part-footer-chip-key.js';
import { buildLeaderboardFooterChipsByPartKeyForScheduleRows } from '../leaderboard/leaderboard-part-footer-processes.service.js';
import { readPlanningBoardProcessChips } from './process-chips.js';

const dedicated = await vi.hoisted(async () => {
  const { ciWorkerDatabaseUrl } = await import('../../../test/ci-worker-database.js');
  const url = process.env.TEST_DATABASE_URL || ciWorkerDatabaseUrl();
  if (!url || ['/borrow_return', '/postgres', '/template1'].includes(new URL(url).pathname)) return false;
  process.env.DATABASE_URL = url;
  return true;
});

it.skipIf(!dedicated)('matches uncached footer chips after each completion and row change', async () => {
  const siteKey = randomUUID();
  const scope = { siteKey, locationKey: siteKey };
  const fseiban = 'PC' + siteKey.slice(-8);
  const parts = new Map(['A', 'B', 'missing'].map(fhincd => {
    const productNo = fhincd === 'B' ? '123' : '';
    const key = buildLeaderboardPartFooterChipLookupKey({ seibanJoinKey: fseiban, productNo, fhincd });
    return [key, { fseiban, productNo, fhincd }];
  }));
  const ids: string[] = [];
  async function add(fields: Record<string, string>, createdAt = new Date()) {
    const row = await prisma.csvDashboardRow.create({ data: {
      csvDashboardId, dataHash: randomUUID(), occurredAt: new Date(), createdAt,
      rowData: { FSEIBAN: ' ' + fseiban + ' ', FHINCD: ' A ', ProductNo: '', FSIGENCD: '021', FKOJUN: '1', ...fields }
    } });
    ids.push(row.id);
    return row.id;
  }
  async function check(request = parts) {
    const actual = await readPlanningBoardProcessChips({ ...scope, parts: request });
    const expected = await buildLeaderboardFooterChipsByPartKeyForScheduleRows({
      ...scope, preferredDisplayRowIds: [],
      rows: [...request].map(([id, part]) => ({
        id, seibanJoinKey: fseiban, rowData: { FSEIBAN: fseiban, ProductNo: part.productNo, FHINCD: part.fhincd }
      }))
    });
    expect(actual).toStrictEqual(expected);
    return actual;
  }
  try {
    await prisma.csvDashboard.upsert({ where: { id: csvDashboardId }, update: {},
      create: { id: csvDashboardId, name: 'chips', columnDefinitions: [], templateConfig: {} } });
    await add({}, new Date(0));
    const winner = await add({});
    const other = await add({ FHINCD: 'B', ProductNo: ' 123 ' });
    await add({ FSEIBAN: fseiban, FHINCD: 'A' });
    await check(new Map([...parts].slice(0, 1)));
    await check();
    await prisma.productionScheduleProgress.create({ data: { csvDashboardId, csvDashboardRowId: winner, isCompleted: true } });
    await check();
    await prisma.productionScheduleExternalCompletion.create({
      data: { csvDashboardId, csvDashboardRowId: other, isExternallyCompleted: true }
    });
    await check();
    await add({ FKOJUN: '2' });
    await check();
    await prisma.csvDashboardRow.update({ where: { id: winner }, data: { supersededAt: new Date() } });
    await check();
  } finally {
    await prisma.csvDashboardRow.deleteMany({ where: { id: { in: ids } } });
  }
});
