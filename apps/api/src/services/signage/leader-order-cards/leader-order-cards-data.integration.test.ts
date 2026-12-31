import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { env } from '../../../config/env.js';
import { prisma } from '../../../lib/prisma.js';
import {
  PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId,
  PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID as sourceCsvDashboardId,
} from '../../production-schedule/constants.js';
import { buildLeaderOrderCardViewModels } from './leader-order-cards-data.service.js';
import { maxLeaderOrderCardRows } from './leader-order-cards-svg-card.js';
import { resolveSignageLeaderOrderQueryKeys } from './resolve-signage-leader-order-location.js';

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
    const dashboard = await prisma.csvDashboard.findUnique({ where: { id: csvDashboardId } });
    if (!dashboard) {
      await prisma.csvDashboard.create({
        data: { id: csvDashboardId, name: 'SignageTest', columnDefinitions: [], templateConfig: {} },
      });
    }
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
});
