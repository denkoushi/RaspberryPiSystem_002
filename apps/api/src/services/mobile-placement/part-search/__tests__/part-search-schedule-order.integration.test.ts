import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '../../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../../production-schedule/constants.js';
import { suggestPartPlacementSearch } from '../part-search.service.js';

const token = `ZQ${randomUUID().slice(0, 8).toUpperCase()}`;
const LISTED = 30;
const DROPPED = 5;
const rowIds: string[] = [];
const hashes: string[] = [];
let createdDashboard = false;

async function seed(kind: string, index: number, occurredAt: string, lastSeenAt: string) {
  const id = `${token}-${kind}-${index}`;
  rowIds.push(id);
  hashes.push(id);
  await prisma.csvDashboardRow.create({
    data: {
      id,
      csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
      occurredAt: new Date(occurredAt),
      dataHash: id,
      rowData: { ProductNo: id, FSEIBAN: id, FHINCD: `${token}-${kind}${index}`, FHINMEI: token, FSIGENCD: 'MC01', FKOJUN: '10' },
    },
  });
  await prisma.productionScheduleRowSeen.create({ data: { dataHash: id, lastSeenAt: new Date(lastSeenAt) } });
}

describe('part search schedule candidates (PostgreSQL)', () => {
  beforeAll(async () => {
    if (!(await prisma.csvDashboard.findUnique({ where: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID } }))) {
      await prisma.csvDashboard.create({
        data: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID, name: token, columnDefinitions: [], templateConfig: {} },
      });
      createdDashboard = true;
    }
    // 12/23 の生産日程メール4通がそろった状態。
    for (let i = 0; i < 4; i += 1) {
      await prisma.csvDashboardIngestRun.create({
        data: {
          csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
          status: 'COMPLETED',
          messageId: `${token}-${i}`,
          sourceReceivedAt: new Date('2026-12-23T00:00:00Z'),
          rowSeenRecordedAt: new Date('2026-12-23T00:10:00Z'),
        },
      });
    }
    // 載り続けて書き直されていない注文(occurredAt は古い)と、最近書かれたあと生産日程から消えた注文。
    for (let i = 0; i < LISTED; i += 1) await seed('L', i, '2026-11-20T00:00:00Z', '2026-12-23T00:00:00Z');
    for (let i = 0; i < DROPPED; i += 1) await seed('D', i, '2026-12-22T00:00:00Z', '2026-12-22T00:00:00Z');
  });

  afterAll(async () => {
    await prisma.csvDashboardIngestRun.deleteMany({ where: { messageId: { startsWith: token } } });
    await prisma.csvDashboardRow.deleteMany({ where: { id: { in: rowIds } } });
    await prisma.productionScheduleRowSeen.deleteMany({ where: { dataHash: { in: hashes } } });
    if (createdDashboard) await prisma.csvDashboard.deleteMany({ where: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID } });
    await prisma.$disconnect();
  });

  it('keeps orders still on the schedule ahead of orders that dropped off it', async () => {
    const { scheduleCandidates } = await suggestPartPlacementSearch({ q: token });

    expect(scheduleCandidates).toHaveLength(LISTED);
    expect(scheduleCandidates.every((hit) => hit.csvDashboardRowId?.startsWith(`${token}-L-`))).toBe(true);
  });
});
