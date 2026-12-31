import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { env } from '../../../config/env.js';
import { prisma } from '../../../lib/prisma.js';
import {
  PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId,
  PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID,
  PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID as sourceCsvDashboardId,
} from '../../production-schedule/constants.js';
import { buildLeaderOrderCardViewModels } from './leader-order-cards-data.service.js';
import { maxLeaderOrderCardRows } from './leader-order-cards-svg-card.js';
import { resolveSignageLeaderOrderQueryKeys } from './resolve-signage-leader-order-location.js';

async function ensureDashboard() {
  const dashboard = await prisma.csvDashboard.findUnique({ where: { id: csvDashboardId } });
  if (!dashboard) {
    await prisma.csvDashboard.create({
      data: { id: csvDashboardId, name: 'SignageTest', columnDefinitions: [], templateConfig: {} },
    });
  }
  return dashboard;
}

describe('buildLeaderOrderCardViewModels', () => {
  it('製番順で表示上限を超える順位1番を先頭にし、資源別に未完だけを数える', async () => {
    const limit = maxLeaderOrderCardRows(env.SIGNAGE_RENDER_WIDTH, env.SIGNAGE_RENDER_HEIGHT);
    const deviceScopeKey = 'SignageTest';
    const { locationKey } = await resolveSignageLeaderOrderQueryKeys(deviceScopeKey);
    const prefix = randomUUID().slice(0, 6).toUpperCase();
    const resourceCds = [prefix + 'A', prefix + 'B'];
    const rows = Array.from({ length: limit + 3 }, (_, i) => {
      const id = randomUUID();
      const key = prefix + String(i).padStart(4, '0');
      return {
        id, csvDashboardId, dataHash: id, occurredAt: new Date(),
        rowData: {
          FSEIBAN: key, ProductNo: key, FHINCD: key, FKOJUN: '10',
          FSIGENCD: resourceCds[i === limit + 2 ? 1 : 0], progress: '',
        },
      };
    });
    const completed = rows[0];
    const first = rows[limit + 1];
    const other = rows[limit + 2];
    const dashboard = await ensureDashboard();
    try {
      await prisma.csvDashboardRow.createMany({ data: rows });
      await prisma.productionScheduleFkojunstMailStatus.createMany({
        data: rows.map(({ id, rowData }) => ({
          csvDashboardId, csvDashboardRowId: id, sourceCsvDashboardId,
          fkojun: rowData.FKOJUN, fkoteicd: rowData.FSIGENCD, fsezono: rowData.ProductNo,
          statusCode: 'S', sourceUpdatedAt: new Date(),
        })),
      });
      await prisma.productionScheduleProgress.create({
        data: { csvDashboardId, csvDashboardRowId: completed.id, isCompleted: true },
      });
      await prisma.productionScheduleOrderAssignment.create({
        data: {
          csvDashboardId, csvDashboardRowId: first.id, resourceCd: resourceCds[0],
          location: locationKey, siteKey: locationKey, orderNumber: 1,
        },
      });

      const [a, b] = await buildLeaderOrderCardViewModels({ deviceScopeKey, resourceCds });
      expect(a.total).toBe(limit + 1);
      expect(a.rows).toHaveLength(limit);
      expect(a.rows[0]).toMatchObject({ fseiban: first.rowData.FSEIBAN, hasManualOrder: true });
      expect(a.rows.map((row) => row.fseiban)).not.toContain(completed.rowData.FSEIBAN);
      expect(a.rows.map((row) => row.fseiban)).not.toContain(other.rowData.FSEIBAN);
      expect(b.total).toBe(1);
      expect(b.rows.map((row) => row.fseiban)).toEqual([other.rowData.FSEIBAN]);
    } finally {
      await prisma.csvDashboardRow.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
      if (!dashboard) await prisma.csvDashboard.delete({ where: { id: csvDashboardId } });
    }
  });

  it('順位なしの2品はExcel納期が逆順でも、表示する手入力納期と計画完了日の早い順に並べる', async () => {
    const resourceCd = randomUUID().slice(0, 7).toUpperCase();
    const [planned, manual] = ['A', 'B'].map((suffix) => {
      const id = randomUUID();
      const key = resourceCd + suffix;
      return {
        id, csvDashboardId, dataHash: id, occurredAt: new Date(),
        rowData: { FSEIBAN: key, ProductNo: key, FHINCD: key, FKOJUN: '10', FSIGENCD: resourceCd, progress: '' },
      };
    });
    const rows = [planned, manual];
    const runId = randomUUID();
    const dashboard = await ensureDashboard();
    try {
      await prisma.csvDashboardRow.createMany({ data: rows });
      await prisma.productionScheduleFkojunstMailStatus.createMany({
        data: rows.map(({ id, rowData }) => ({
          csvDashboardId, csvDashboardRowId: id, sourceCsvDashboardId,
          fkojun: rowData.FKOJUN, fkoteicd: resourceCd, fsezono: rowData.ProductNo,
          statusCode: 'S', sourceUpdatedAt: new Date(),
        })),
      });
      await prisma.productionScheduleOrderSupplement.createMany({
        data: rows.map(({ id, rowData }) => ({
          csvDashboardId, csvDashboardRowId: id, sourceCsvDashboardId: PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID,
          productNo: rowData.ProductNo, resourceCd, processOrder: rowData.FKOJUN,
          plannedEndDate: new Date(id === planned.id ? '2027-01-20' : '2027-01-25'),
        })),
      });
      await prisma.productionScheduleRowNote.create({
        data: { csvDashboardId, csvDashboardRowId: manual.id, note: '', dueDate: new Date('2027-01-10') },
      });
      await prisma.productionScheduleDScheduleMinutesImportRun.create({ data: {
        id: runId, gmailMessageId: runId, subject: 'excel', filename: 'fixture.xlsx',
        meetingDate: new Date(), receivedAt: new Date(), status: 'COMPLETED', warnings: [], autoRegisteredSeibans: [],
        latestValues: { create: {
          csvDashboardId, fseiban: planned.rowData.FSEIBAN, partsCompleteDate: new Date('2027-01-05'),
          excelChangedAt: new Date(), outsourceMarks: [], surfaceSendOutDates: [], sourceRow: 1,
        } },
      } });

      const [card] = await buildLeaderOrderCardViewModels({ deviceScopeKey: 'SignageTest', resourceCds: [resourceCd] });
      expect(card.rows).toMatchObject([
        { fseiban: manual.rowData.FSEIBAN, dueLabel: '1/10(日)', manualDue: true },
        { fseiban: planned.rowData.FSEIBAN, dueLabel: '1/20(水)', manualDue: false },
      ]);
    } finally {
      await prisma.productionScheduleDScheduleMinutes.deleteMany({ where: { sourceRunId: runId } });
      await prisma.productionScheduleDScheduleMinutesImportRun.deleteMany({ where: { id: runId } });
      await prisma.csvDashboardRow.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
      if (!dashboard) await prisma.csvDashboard.delete({ where: { id: csvDashboardId } });
    }
  });
});
