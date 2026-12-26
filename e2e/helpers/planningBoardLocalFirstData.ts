import { randomUUID } from 'node:crypto';

import { createPrismaClient } from '../../apps/api/src/lib/prisma-client.js';

// PRODUCTION_SCHEDULE_DASHBOARD_ID; its module re-exports ESM-only shared-types, which Playwright cannot load.
const dashboardId = '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01';
const databaseUrl = process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/borrow_return';

export type SeededPart = { fhincd: string; fhinmei: string; fseiban: string; resourceCd: string; rowId: string; itemId: string };

/** One isolated site with two registered terminals (Sendai: local operation on, Mishima: ordinary) and a few parts. */
export async function seedPlanningBoardSite() {
  const prisma = createPrismaClient(databaseUrl);
  const id = randomUUID().slice(0, 8);
  const siteKey = 'e2e-pb-' + id;
  const seibans = ['A', 'B', 'C'].map(letter => 'E' + id.slice(0, 5) + letter);
  const parts: SeededPart[] = [];
  /** Appends `count` parts to a seiban; pass a large count to make the board span several pages. */
  async function addParts(fseiban: string, resourceCd: string, count: number) {
    const first = parts.filter(part => part.fseiban === fseiban).length + 1;
    const added = Array.from({ length: count }, (_, n) => ({ fhincd: `${fseiban}-P${first + n}`, fhinmei: `${fseiban.slice(-1)}部品${first + n}`,
      fseiban, resourceCd, rowId: randomUUID(), itemId: '', productNo: String(parts.length + n + 1) }));
    parts.push(...added);
    await prisma.csvDashboardRow.createMany({ data: added.map(({ rowId, fhincd, fhinmei, productNo }) => ({ id: rowId, csvDashboardId: dashboardId, occurredAt: new Date(), dataHash: rowId,
      rowData: { FSEIBAN: fseiban, FHINCD: fhincd, FKOJUN: '1', FSIGENCD: resourceCd, ProductNo: productNo, FHINMEI: fhinmei, FSIGENSHOYORYO: '30' } })) });
    await prisma.productionScheduleOrderSupplement.createMany({ data: added.map(({ rowId, productNo }) => ({ csvDashboardId: dashboardId, csvDashboardRowId: rowId, sourceCsvDashboardId: siteKey,
      productNo, resourceCd, processOrder: '1', plannedQuantity: 5, plannedEndDate: new Date(Date.now() + 5 * 86_400_000) })) });
  }
  const terminals = {
    sendai: { name: 'e2e-sendai-' + id, clientKey: 'client-key-pb-e2e-sendai-' + id },
    mishima: { name: 'e2e-mishima-' + id, clientKey: 'client-key-pb-e2e-mishima-' + id }
  };
  async function cleanup() {
    try {
      await prisma.clientDevice.deleteMany({ where: { siteKey } });
      const tables = await prisma.$queryRaw<{ table_name: string }[]>`
        SELECT table_name FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name = 'siteKey' AND table_name NOT IN ('ClientDevice', 'Site')`;
      for (let pass = 0; pass < 3; pass++) {
        for (const { table_name } of tables) {
          await prisma.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE "siteKey" = $1`, siteKey).catch(() => undefined);
        }
      }
      await prisma.csvDashboardRow.deleteMany({ where: { id: { in: parts.map(part => part.rowId) } } });
      await prisma.productionScheduleResourceMaster.deleteMany({ where: { resourceName: siteKey } });
      await prisma.site.deleteMany({ where: { key: siteKey } });
    } finally {
      await prisma.$disconnect();
    }
  }

  try {
    await prisma.site.create({ data: { key: siteKey, displayName: siteKey } });
    await prisma.csvDashboard.upsert({ where: { id: dashboardId }, update: {}, create: { id: dashboardId,
      name: 'planning-board-e2e', columnDefinitions: [], templateType: 'TABLE', templateConfig: {}, ingestMode: 'DEDUP', dedupKeyColumns: ['FSEIBAN'] } });
    for (const [key, terminal] of Object.entries(terminals)) {
      const local = key === 'sendai';
      await prisma.clientDevice.create({ data: { name: terminal.name, location: terminal.name, apiKey: terminal.clientKey, siteKey,
        planningBoardOfflineEnabled: local, localOperationEnabled: local } });
    }
    const plan = [[seibans[0], '305', 4], [seibans[1], '581', 3], [seibans[2], '305', 2]] as const;
    // The board only offers registered machines as places to move a piece to.
    await prisma.productionScheduleResourceMaster.createMany({ data: ['305', '581'].map(resourceCd =>
      ({ resourceCd, resourceName: siteKey, resourceClassCd: '1', resourceGroupCd: resourceCd })) });
    for (const [fseiban, resourceCd, count] of plan) await addParts(fseiban, resourceCd, count);
    // Supply five ranked neighbours per machine; a selection now names a position among ranked bars.
    await addParts(seibans[0], '305', 5);
    await addParts(seibans[1], '581', 5);
    await prisma.productionScheduleGrindingPlanningBoardState.create({ data: { csvDashboardId: dashboardId, siteKey, seibanOrder: seibans, uncheckedFseibans: [] } });
    for (const process of ['grinding', 'cutting'] as const) {
      const data = { seibanOrder: process === 'grinding' ? seibans : [], uncheckedFseibans: [], alternatePartKeys: [] };
      await prisma.productionScheduleGrindingPlanningBoardProcessState.upsert({
        where: { csvDashboardId_siteKey_process: { csvDashboardId: dashboardId, siteKey, process } },
        create: { csvDashboardId: dashboardId, siteKey, process, ...data }, update: data });
    }

    const response = await fetch('http://127.0.0.1:8080/api/kiosk/production-schedule/grinding-planning-board?category=grinding&view=resource',
      { headers: { 'x-client-key': terminals.mishima.clientKey } });
    if (!response.ok) throw new Error('Seeded board is not readable: ' + response.status);
    for (const item of (await response.json() as { items: { fhincd: string; itemId: string }[] }).items) {
      parts.find(part => part.fhincd === item.fhincd)!.itemId = item.itemId;
    }
    await prisma.productionScheduleGrindingPlanningBoardOverride.createMany({ data: parts.slice(-10).map((part, i) => ({
      csvDashboardId: dashboardId, siteKey, itemKey: part.itemId, alternateRank: (i % 5 + 1) * 1_000_000
    })) });

  } catch (error) {
    await cleanup();
    throw error;
  }

  /** What the server holds for the seeded parts, read straight from PostgreSQL. */
  async function readTruth() {
    const [overrides, progress, process, ledger] = await Promise.all([
      prisma.productionScheduleGrindingPlanningBoardOverride.findMany({ where: { siteKey } }),
      prisma.productionScheduleProgress.findMany({ where: { csvDashboardRowId: { in: parts.map(part => part.rowId) } } }),
      prisma.productionScheduleGrindingPlanningBoardProcessState.findUnique({
        where: { csvDashboardId_siteKey_process: { csvDashboardId: dashboardId, siteKey, process: 'grinding' } } }),
      prisma.$queryRaw<{ operationId: string; count: bigint }[]>`
        SELECT "operationId", count(*) AS count FROM "ProductionScheduleGrindingPlanningBoardOperationLedger"
        WHERE "siteKey" = ${siteKey} GROUP BY "operationId"`
    ]);
    const ranks = Object.fromEntries(parts.map(part => [part.fhincd, null as number | null]));
    const counts = new Map<string, number>();
    for (const row of overrides.sort((a, b) => (a.alternateRank ?? Infinity) - (b.alternateRank ?? Infinity))) {
      const part = parts.find(p => p.itemId === row.itemKey);
      if (!part || row.alternateRank == null || progress.some(p => p.csvDashboardRowId === part.rowId && p.isCompleted)) continue;
      const lane = row.overrideResourceCd ?? part.resourceCd;
      ranks[part.fhincd] = (counts.get(lane) ?? 0) + 1;
      counts.set(lane, ranks[part.fhincd]!);
    }
    return {
      ranks,
      resources: Object.fromEntries(parts.map(part => [part.fhincd, overrides.find(row => row.itemKey === part.itemId)?.overrideResourceCd ?? part.resourceCd])),
      versions: Object.fromEntries(overrides.map(row => [row.itemKey, row.version])),
      completed: parts.filter(part => progress.some(row => row.csvDashboardRowId === part.rowId && row.isCompleted)).map(part => part.fhincd),
      seibanOrder: (process?.seibanOrder ?? []) as string[],
      unchecked: (process?.uncheckedFseibans ?? []) as string[],
      ledger: ledger.map(row => ({ operationId: row.operationId, count: Number(row.count) }))
    };
  }

  return { prisma, siteKey, seibans, parts, terminals, addParts, readTruth, cleanup };
}
