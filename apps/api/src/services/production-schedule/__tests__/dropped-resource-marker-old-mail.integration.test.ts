import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as D } from '../constants.js';
import { refreshDroppedProductionScheduleResources } from '../dropped-resource-marker.js';

const productNo = '0003940203';
const base = { ProductNo: productNo, FSEIBAN: 'BA1S6345', FHINCD: 'MD004240000', FKOJUN: '200' };
// 末尾のオーダーは照合しないので、検証対象の後ろに別のオーダーを置く。
const tail = { ...base, ProductNo: '0009999999', FKOJUN: '100', FSIGENCD: '999' };
const oldMailAt = new Date('2026-12-01T00:00:00Z');
const newMailAt = new Date('2026-12-02T00:00:00Z');

async function refreshAsOldMail(sourceReceivedAt: Date) {
  // 古いメールの CSV には 26M だけがある(新しいメールで 27M に付け替えた後に、再試行で取り込まれた)。
  const rows = [{ data: { ...base, FSIGENCD: '26M' } }, { data: tail }];
  await prisma.$transaction((tx) =>
    refreshDroppedProductionScheduleResources(tx, rows, new Date(), sourceReceivedAt),
  );
}

async function reasonOf(resource: string) {
  const [row] = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "CsvDashboardRow"
    WHERE "csvDashboardId" = ${D} AND "rowData"->>'FSIGENCD' = ${resource}
  `;
  const { supersededAt, supersededReason } = await prisma.csvDashboardRow.findUniqueOrThrow({ where: { id: row.id } });
  return { supersededAt, supersededReason };
}

describe('古いメールの再取り込みでは資源を隠さない (PostgreSQL)', () => {
  beforeEach(async () => {
    await prisma.csvDashboard.deleteMany({ where: { id: D } });
    await prisma.csvDashboard.create({
      data: { id: D, name: 'ProductionSchedule_Test', columnDefinitions: [], templateConfig: {} },
    });
    for (const FSIGENCD of ['26M', '27M']) {
      await prisma.csvDashboardRow.create({
        data: { csvDashboardId: D, occurredAt: new Date(), rowData: { ...base, FSIGENCD } },
      });
    }
  });

  afterAll(async () => {
    await prisma.csvDashboard.deleteMany({ where: { id: D } });
    await prisma.$disconnect();
  });

  it('受信の新しい run が取り込み済みなら、新しい資源の行に印を付けない', async () => {
    await prisma.csvDashboardIngestRun.create({
      data: {
        csvDashboardId: D, status: 'COMPLETED', rowsProcessed: 2, sourceReceivedAt: newMailAt,
        startedAt: new Date(Date.now() - 60_000),
      },
    });
    await refreshAsOldMail(oldMailAt);
    expect(await reasonOf('27M')).toEqual({ supersededAt: null, supersededReason: null });
  });

  it('新しい run が無ければ、今まで通り無い資源の行に DROPPED_RESOURCE を付ける', async () => {
    await refreshAsOldMail(oldMailAt);
    expect(await reasonOf('27M')).toMatchObject({ supersededReason: 'DROPPED_RESOURCE' });
    expect(await reasonOf('26M')).toEqual({ supersededAt: null, supersededReason: null });
  });
});
