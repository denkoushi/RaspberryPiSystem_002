import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { getDueManagementSeibanDetail, listDueManagementSummaries } from '../due-management-query.service.js';
import { getProductionScheduleProgressOverview } from '../progress-overview-query.service.js';

const prefix = `SEEN${randomUUID().slice(0, 8).toUpperCase()}`;
const mixedSeiban = `${prefix}-A`;
const vanishedSeiban = `${prefix}-B`;
const cutoff = new Date('2026-11-29T15:00:00Z');

// 基準日を DB に作ると、同じ DB を使うほかのテストの行まで隠れるため差し替える
const state = vi.hoisted(() => ({ cutoff: null as Date | null, history: [] as string[] }));
vi.mock('../schedule-row-presence.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../schedule-row-presence.service.js')>()),
  readScheduleRowPresence: vi.fn(async () => ({ key: 'test', cutoff: state.cutoff })),
}));
vi.mock('../production-schedule-search-state.service.js', () => ({
  getProductionScheduleSearchState: vi.fn(async () => ({
    state: { history: state.history },
    updatedAt: null,
    etag: 'test',
  })),
}));

const rowIds: string[] = [];
let createdDashboard = false;

async function seedRow(
  suffix: string,
  fseiban: string,
  options: { fhincd: string; lastSeenAt: Date | null; completed?: 'manual' | 'external' }
) {
  const id = `${prefix}-${suffix}`;
  await prisma.csvDashboardRow.create({
    data: {
      id, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, occurredAt: cutoff, dataHash: id,
      rowData: {
        ProductNo: `${prefix}${suffix}`, FSEIBAN: fseiban, FHINCD: options.fhincd, FHINMEI: `${prefix} ${suffix}`,
        FSIGENCD: 'MC01', FKOJUN: '10', FSIGENSHOYORYO: '5',
      },
    },
  });
  rowIds.push(id);
  if (options.lastSeenAt) {
    await prisma.productionScheduleRowSeen.create({ data: { dataHash: id, lastSeenAt: options.lastSeenAt } });
  }
  const key = { csvDashboardRowId: id, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID };
  if (options.completed === 'manual') {
    await prisma.productionScheduleProgress.create({ data: { ...key, isCompleted: true } });
  }
  if (options.completed === 'external') {
    await prisma.productionScheduleExternalCompletion.create({ data: { ...key, isExternallyCompleted: true } });
  }
}

async function readAll() {
  const summaries = await listDueManagementSummaries('test-location');
  const detail = await getDueManagementSeibanDetail({ locationKey: 'test-location', fseiban: mixedSeiban });
  const overview = await getProductionScheduleProgressOverview('test-location');
  const overviewItem = [...overview.scheduled, ...overview.unscheduled].find((item) => item.fseiban === mixedSeiban);
  return {
    summary: summaries.find((item) => item.fseiban === mixedSeiban),
    hasVanishedSeiban: summaries.some((item) => item.fseiban === vanishedSeiban),
    detailMachineName: detail.machineName,
    detailParts: detail.parts.map((part) => part.fhincd).sort(),
    overviewMachineName: overviewItem?.machineName,
    overviewParts: overviewItem?.parts.map((part) => part.fhincd).sort(),
  };
}

describe('納期管理と進捗一覧: 生産日程に無くなった未完了の行を隠す (PostgreSQL)', () => {
  beforeAll(async () => {
    if (!(await prisma.csvDashboard.findUnique({ where: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID } }))) {
      await prisma.csvDashboard.create({
        data: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID, name: prefix, columnDefinitions: [], templateConfig: {} },
      });
      createdDashboard = true;
    }
    const before = new Date(cutoff.getTime() - 1);
    await seedRow('1', mixedSeiban, { fhincd: 'P-SEEN', lastSeenAt: cutoff });
    await seedRow('2', mixedSeiban, { fhincd: 'P-OLD', lastSeenAt: before });
    await seedRow('3', mixedSeiban, { fhincd: 'P-NEVER', lastSeenAt: null });
    await seedRow('4', mixedSeiban, { fhincd: 'P-MANUAL', lastSeenAt: before, completed: 'manual' });
    await seedRow('5', mixedSeiban, { fhincd: 'P-EXTERNAL', lastSeenAt: before, completed: 'external' });
    await seedRow('6', mixedSeiban, { fhincd: 'MH-001', lastSeenAt: before });
    await seedRow('7', vanishedSeiban, { fhincd: 'P-GONE', lastSeenAt: before });
    state.history = [mixedSeiban, vanishedSeiban];
  });

  afterAll(async () => {
    const where = { csvDashboardRowId: { in: rowIds } };
    await prisma.productionScheduleProgress.deleteMany({ where });
    await prisma.productionScheduleExternalCompletion.deleteMany({ where });
    await prisma.productionScheduleRowSeen.deleteMany({ where: { dataHash: { in: rowIds } } });
    await prisma.csvDashboardRow.deleteMany({ where: { id: { in: rowIds } } });
    if (createdDashboard) {
      await prisma.csvDashboard.delete({ where: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID } });
    }
    await prisma.$disconnect();
  });

  it('今ある行と完了した行だけを残し、機種名は隠れた MH 行からも取る', async () => {
    state.cutoff = cutoff;
    const result = await readAll();
    const expected = ['P-EXTERNAL', 'P-MANUAL', 'P-SEEN'];
    const machineName = `${prefix} 6`;
    expect(result.summary).toMatchObject({ partsCount: 3, processCount: 3, totalRequiredMinutes: 15, machineName });
    expect(result).toMatchObject({
      hasVanishedSeiban: false,
      detailMachineName: machineName,
      overviewMachineName: machineName,
    });
    expect(result.detailParts).toEqual(expected);
    expect(result.overviewParts).toEqual(expected);
  });

  it('基準日が無いときは何も隠さない', async () => {
    state.cutoff = null;
    const result = await readAll();
    expect(result.summary?.processCount).toBe(6);
    expect(result.hasVanishedSeiban).toBe(true);
    expect(result.detailParts).toHaveLength(5);
    expect(result.overviewParts).toContain('P-OLD');
  });
});
