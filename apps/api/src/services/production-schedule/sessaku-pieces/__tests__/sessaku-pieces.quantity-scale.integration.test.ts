import './sessaku-pieces.test-database.js';
import { autoUnitSplitCandidateSql } from '../auto-unit-split-candidates.js';
import { getResourceCategoryPolicy } from '../../policies/resource-category-policy.service.js';
import { autoSplitSessakuUnits } from '../auto-unit-split.service.js';
import { runSessakuPieceOperation, type PieceAuditContext } from '../piece-audit.js';
import { buildGrindingPlanningBoardRowItemId, projectGrindingPlanningBoard } from '../../grinding-planning-board-projection.js';
import { readRowDetails, readWinnerRowsByFseibans } from '../../grinding-planning-board/source.js';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { prisma } from '../../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as dashboardId } from '../../constants.js';
import { splitSessakuPieces } from '../sessaku-pieces.service.js';
import { readSessakuPieceSets } from '../piece-key.js';
import { correctnessSplitLimits, describeDatabase, state, setCuttingOrder, registerSessakuPieceHooks, productionLot } from './sessaku-pieces.fixture.js';

describeDatabase('sessaku pieces persistence and concurrency', () => {
  registerSessakuPieceHooks();
  async function productionScale(total: number, placement: 'head' | 'tail' = 'tail', measure = false) {
    await productionLot(total === 5 ? 'MD004291472' : 'MD004845965', total);
    const { site, other, seiban, rowData } = state;
    const sites = [site, other, `${site}-third`, `${site}-fourth`];
    const seibans = Array.from({ length: 89 }, (_, i) => `PERF-${i}-${seiban}`);
    const rows = Array.from({ length: 3307 }, (_, i) => ({ id: randomUUID(), csvDashboardId: dashboardId,
      rowData: { ...rowData, FSEIBAN: seibans[i % seibans.length], FHINCD: `PART-${i}`,
        FSIGENCD: i < 1800 ? ['021', '10', '405', '488', '489', 'MSZ'][i % 6] : `UNRELATED-${i % 40}`,
        FKOJUN: '100', ProductNo: String(1000 + i) }, occurredAt: new Date(), dataHash: `${site}-scale-${i}` }));
    const audit: PieceAuditContext = { action: 'auto_unit_split_lot', siteKey: site };
    try {
      await prisma.csvDashboardRow.createMany({ data: rows });
      await prisma.productionScheduleOrderSupplement.createMany({ data: rows.map((row) => ({
        csvDashboardId: dashboardId, csvDashboardRowId: row.id, sourceCsvDashboardId: site,
        resourceCd: row.rowData.FSIGENCD, processOrder: '100', productNo: row.rowData.ProductNo, plannedQuantity: 1
      })) });
      for (const [index, targetSite] of sites.entries()) {
        const order = [...seibans.slice(index * 10), ...seibans.slice(0, index * 10), seiban];
        await setCuttingOrder(targetSite, order);
        const ranks = new Map<string, number>();
        if (placement === 'head') {
          const targets = await prisma.csvDashboardRow.findMany({ where: { csvDashboardId: dashboardId, rowData: { path: ['FSEIBAN'], equals: seiban } } });
          await prisma.productionScheduleGrindingPlanningBoardOverride.createMany({ data: targets.map((row) => {
            const data = row.rowData as Record<string, string>;
            const rank = (ranks.get(data.FSIGENCD) ?? 0) + 1; ranks.set(data.FSIGENCD, rank);
            return { csvDashboardId: dashboardId, siteKey: targetSite, itemKey: buildGrindingPlanningBoardRowItemId(row.rowData), alternateRank: rank };
          }) });
        }
        await prisma.productionScheduleGrindingPlanningBoardOverride.createMany({ data: rows.map((row) => {
          const resource = row.rowData.FSIGENCD;
          const rank = (ranks.get(resource) ?? 0) + 1; ranks.set(resource, rank);
          return { csvDashboardId: dashboardId, siteKey: targetSite, itemKey: buildGrindingPlanningBoardRowItemId(row.rowData), alternateRank: rank };
        }) });
      }
      const p = { itemId: buildGrindingPlanningBoardRowItemId(rowData), itemRevision: '0'.repeat(64) };
      if (measure) {
        const policy = await getResourceCategoryPolicy({ siteKey: site });
        const sqlTimes: number[] = [];
        const cachedSqlTimes: number[] = [];
        for (const targetSite of sites) {
          const state = await prisma.productionScheduleGrindingPlanningBoardProcessState.findUniqueOrThrow({ where: { csvDashboardId_siteKey_process: { csvDashboardId: dashboardId, siteKey: targetSite, process: 'cutting' } } });
          const sql = autoUnitSplitCandidateSql(targetSite, state.seibanOrder as string[], policy);
          const start = performance.now();
          expect(await prisma.$queryRaw(Prisma.sql`${sql} LIMIT 6`)).toHaveLength(1);
          sqlTimes.push(performance.now() - start);
          const rejected = Array.from({ length: 48 }, (_, i) => ({ parentId: `row:measured-${i}`, inputVersion: 'unchanged' }));
          // Include the real candidate with an old version to exercise the hash comparison.
          rejected[0].parentId = p.itemId;
          const cachedStart = performance.now();
          expect(await prisma.$queryRaw(Prisma.sql`${autoUnitSplitCandidateSql(targetSite, state.seibanOrder as string[], policy, [], rejected)} LIMIT 6`)).toHaveLength(1);
          cachedSqlTimes.push(performance.now() - cachedStart);
        }
        console.info('candidate SQL / 3315 rows / four sites', { placement, quantity: total, sqlTimes, cachedSqlTimes });
      }
      const initialOverrides = new Map((await prisma.productionScheduleGrindingPlanningBoardOverride.findMany({ where: { siteKey: { in: sites } } }))
        .map((row) => [JSON.stringify([row.siteKey, row.itemKey]), row]));
      const operation = () => runSessakuPieceOperation(audit, (context) => splitSessakuPieces({ siteKey: site,
        parentItemId: p.itemId, itemRevision: p.itemRevision, expectedPieceSetVersion: 0,
        quantities: Array(total).fill(1), autoUnitSplit: true, audit: context }));
      const result = await operation();
      expect(result.pieces.map((piece) => piece.quantity)).toEqual(Array(total).fill(1));
      const savedSets = await prisma.productionScheduleSessakuPieceSet.findMany({ where: { csvDashboardId: dashboardId, fseiban: seiban },
        include: { pieces: { orderBy: { position: 'asc' } } } });
      expect(savedSets).toHaveLength(7);
      for (const set of savedSets) expect(set.pieces.map((piece) => piece.quantity)).toEqual(Array(total).fill(1));
      expect(audit.timing!.sourceRowCount).toBe(8);
      // Only the replaced pieces and the one merged row are written; neighbours keep rank and version.
      expect(audit.timing!.replaceSiteItemsCount).toBe(28);
      expect(audit.timing!.placementUpsertSqlCount).toBe(1);
      expect(audit.timing!.upsertCount).toBe(total === 5 ? 140 : 168);
      expect(audit.timing!.versionUpdateCount).toBe(0);
      const states = await prisma.productionScheduleGrindingPlanningBoardState.findMany({ where: { siteKey: { in: sites } }, orderBy: { siteKey: 'asc' } });
      expect(states.map((state) => state.version)).toEqual([8, 8, 8, 8]);
      const overrides = await prisma.productionScheduleGrindingPlanningBoardOverride.findMany({ where: { siteKey: { in: sites } } });
      for (const row of overrides.filter((item) => !item.itemKey.startsWith('piece:'))) {
        const original = initialOverrides.get(JSON.stringify([row.siteKey, row.itemKey]));
        if (original) expect({ rank: row.alternateRank, version: row.version }).toEqual({ rank: original.alternateRank, version: original.version });
      }
      const projectedRows = await readWinnerRowsByFseibans(prisma, [...seibans, seiban]);
      for (const targetSite of sites) {
        const byResource = new Map<string, number[]>();
        const projected = projectGrindingPlanningBoard({ rows: projectedRows,
          details: await readRowDetails(prisma, projectedRows.map((row) => row.id)),
          pieceSets: await readSessakuPieceSets(prisma, await readWinnerRowsByFseibans(prisma, [seiban])),
          overrides: new Map(overrides.filter((row) => row.siteKey === targetSite).map((row) => [row.itemKey, row])),
          ranks: { rows: new Map() }, includePieces: true, seibanOrder: [...seibans, seiban], category: 'all', view: 'resource' }).items;
        for (const item of projected) {
          if (!['021', '488', '489', 'MSZ'].includes(item.effectiveResourceCd ?? '')) continue;
          const ranks = byResource.get(item.effectiveResourceCd!) ?? [];
          ranks.push(item.alternateRank!); byResource.set(item.effectiveResourceCd!, ranks);
        }
        // Pieces inherit the parent's rank, so ranks repeat but never go backwards in display order.
        for (const ranks of byResource.values()) {
          const ranked = ranks.filter((rank) => rank !== null);
          expect(ranked).toEqual([...ranked].sort((a, b) => a - b));
          // Unranked bars stay behind every ranked one.
          expect(ranks.slice(ranked.length).every((rank) => rank === null)).toBe(true);
        }
      }
      if (measure) {
        console.info('production-scale unit split', { placement, quantity: total, ...audit.timing });
        // Restore the unsplit lot while retaining all 3315 CSV rows for discovery timing.
        await prisma.productionScheduleSessakuPiece.deleteMany({ where: { pieceSet: { fseiban: seiban }, sourcePieceId: { not: null } } });
        await prisma.productionScheduleSessakuPieceSet.deleteMany({ where: { fseiban: seiban } });
        await prisma.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: { siteKey: { in: sites }, itemKey: { startsWith: 'piece:' } } });
        const started = performance.now();
        expect(await autoSplitSessakuUnits({ siteKey: site }, correctnessSplitLimits)).toMatchObject({ splitCount: 1 });
        console.info('unit split including discovery', { placement, quantity: total, totalMs: performance.now() - started });
      }
    } finally {
      await prisma.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: { siteKey: { in: sites } } });
      await prisma.productionScheduleGrindingPlanningBoardState.deleteMany({ where: { siteKey: { in: sites.slice(2) } } });
      await prisma.csvDashboardRow.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
    }
  }
  // Builds a production-sized fixture; CI runners take 25-45 s where a laptop takes 10-20 s.
  it.each([5, 6])('preserves quantities, dense ranks and writes at 3315 rows / four sites (quantity=%i)', async (total) => {
    await productionScale(total);
  }, 90_000);
  it.skipIf(process.env.SESSAKU_SPLIT_MEASURE !== '1').each(['head', 'tail'] as const)(
    'measures candidate SQL and one lot including discovery at 3315 rows / four sites (%s)', async (placement) => {
      await productionScale(6, placement, true);
    });
});
