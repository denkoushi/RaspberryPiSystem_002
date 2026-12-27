import './sessaku-pieces.test-database.js';
import pg from 'pg';
import * as laneWrites from '../piece-lane-writes.js';
import { legacyReplaceSiteItems } from './legacy-site-items.js';
import { autoSplitSessakuUnits } from '../auto-unit-split.service.js';
import { updateGrindingPlanningBoardResourcePartMinutes, getGrindingPlanningBoardResourceMinutes, updateGrindingPlanningBoardResourceMinutesSource } from '../../grinding-planning-board-resource-minutes.service.js';
import * as pieceOperations from '../sessaku-pieces.service.js';
import * as projectionSource from '../../grinding-planning-board/source.js';
import { runSessakuPieceOperation, type PieceAuditContext, type PieceOperationTiming, pieceTimingStage } from '../piece-audit.js';
import { buildGrindingPlanningBoardRowItemId, projectGrindingPlanningBoard } from '../../grinding-planning-board-projection.js';
import { readRowDetails, readWinnerRowsByFseibans } from '../../grinding-planning-board/source.js';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { prisma } from '../../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as dashboardId } from '../../constants.js';
import { splitSessakuPieces } from '../sessaku-pieces.service.js';
import { encodeSessakuPieceKey, sessakuPieceKeyFromRow, readSessakuPieceSets } from '../piece-key.js';
import { mutateSessakuPieceOperationConfiguration } from '../piece-op-configuration.js';
import type { PieceOpSplitDependencies } from '../sessaku-pieces.service.js';
import { correctnessSplitLimits, describeDatabase, state, board, setCuttingOrder, registerSessakuPieceHooks, productionLaneFixture } from './sessaku-pieces.fixture.js';

describeDatabase('sessaku pieces persistence and concurrency', () => {
  registerSessakuPieceHooks();
  async function countDriverSql<T>(work: () => Promise<T>) {
    const counts: Record<string, number> = { candidateMs: 0, lockWaitMs: 0, projection: 0, pieceCreationMs: 0,
      propagationMs: 0, siteVersionMs: 0, versionUpdate: 0, placementUpsert: 0, overrideDelete: 0, other: 0 };
    const driverMs: Record<string, number> = {};
    const measure = process.env.SESSAKU_SPLIT_MEASURE === '1';
    const query = pg.Client.prototype.query;
    const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation((function (this: pg.Client, ...args: unknown[]) {
      const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string })?.text ?? '';
      let stage = pieceTimingStage.getStore() ?? 'other';
      const timingStage = text.includes('pg_blocking_pids') ? 'yieldCheckMs' : stage;
      if (/^\s*(INSERT|UPDATE|DELETE).*"ProductionScheduleGrindingPlanningBoardOverride"/s.test(text)) {
        stage = text.includes('INSERT') ? 'placementUpsert' : text.includes('DELETE') ? 'overrideDelete' : 'versionUpdate';
      } else if (/Projection|sourceWinner|sourceDetails|sourcePieceSets|overridesMs|ranksMs|projectMs/.test(stage)) stage = 'projection';
      counts[stage] = (counts[stage] ?? 0) + 1;
      const started = measure ? performance.now() : 0;
      const result = Reflect.apply(query, this, args);
      if (measure && result instanceof Promise) {
        const record = () => { driverMs[timingStage] = (driverMs[timingStage] ?? 0) + performance.now() - started; };
        void result.then(record, record);
      }
      return result;
    }) as never);
    try { return { result: await work(), counts, driverMs }; }
    finally { spy.mockRestore(); }
  }
  async function productionLaneScale(placement: 'head' | 'tail', measure = false) {
    const { sites, resources, seibans, targets, rows } = productionLaneFixture();
    const { site, seiban, rowId, rowData } = state;
    // 4576 filler rows + seven target operations; CSV rows are shared across four sites.
    // Per site: 80 (021) + 2707 + 2711 + 2715 (10) + 175 (487) + 1365 (MSZ) + 105 (484).
    const expectedUpserts = 39432;
    try {
      for (const target of targets.slice(0, 2)) {
        await prisma.csvDashboardRow.update({ where: { id: target.id }, data: { rowData: target.rowData } });
      }
      await prisma.csvDashboardRow.createMany({ data: [...targets.slice(2), ...rows] });
      await prisma.productionScheduleOrderSupplement.update({ where: { csvDashboardRowId: rowId },
        data: { resourceCd: '021', processOrder: '100', plannedQuantity: 5 } });
      await prisma.productionScheduleOrderSupplement.createMany({ data: [...targets.slice(1), ...rows].map((row) => ({
        csvDashboardId: dashboardId, csvDashboardRowId: row.id, sourceCsvDashboardId: site,
        resourceCd: row.rowData.FSIGENCD, processOrder: row.rowData.FKOJUN,
        productNo: row.rowData.ProductNo, plannedQuantity: targets.some((target) => target.id === row.id) ? 5 : 1
      })) });
      const projectedRows = await readWinnerRowsByFseibans(prisma, [...seibans, seiban]);
      const details = await readRowDetails(prisma, projectedRows.map((row) => row.id));
      for (const mode of (measure ? ['direct', 'auto'] : ['direct']) as ('direct' | 'auto')[]) {
        // Reset both pieces and ranks so discovery and direct splitting see identical placement.
        await prisma.productionScheduleSessakuPiece.deleteMany({ where: { pieceSet: { fseiban: seiban }, sourcePieceId: { not: null } } });
        await prisma.productionScheduleSessakuPieceSet.deleteMany({ where: { fseiban: seiban } });
        await prisma.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: { siteKey: { in: sites } } });
        const orderedRows = placement === 'head' ? [...targets, ...rows] : [...rows, ...targets];
        for (const targetSite of sites) {
          const order = placement === 'head' ? [seiban, ...seibans] : [...seibans, seiban];
          await setCuttingOrder(targetSite, order);
          const ranks = new Map<string, number>();
          await prisma.productionScheduleGrindingPlanningBoardOverride.createMany({ data: orderedRows.map((row) => {
            const resource = row.rowData.FSIGENCD;
            const rank = (ranks.get(resource) ?? 0) + 1; ranks.set(resource, rank);
            return { csvDashboardId: dashboardId, siteKey: targetSite,
              itemKey: buildGrindingPlanningBoardRowItemId(row.rowData), alternateRank: rank,
              ...(!measure ? { overrideResourceCd: resource, overrideDueDate: new Date('2026-11-10'),
                dueDateCleared: false, orderPinned: true, specialDueKind: 'today', specialDueExpiresAt: new Date('2026-11-11T12:34:56.789Z') } : {}) };
          }) });
        }
        // Run the frozen ae205f4d VALUES writer through the real operation in a
        // rolled-back transaction. The optimized run starts from the same DB input.
        const initial = await prisma.productionScheduleGrindingPlanningBoardOverride.findMany({ where: { siteKey: { in: sites } } });
        const initialRows = new Map(initial.map((row) => [JSON.stringify([row.siteKey, row.itemKey]), row]));
        const snapshot = async (tx: Prisma.TransactionClient) => ({
          rows: await tx.productionScheduleGrindingPlanningBoardOverride.findMany({ where: { siteKey: { in: sites } } }),
          sets: await tx.productionScheduleSessakuPieceSet.findMany({ where: { fseiban: seiban }, include: { pieces: true } })
        });
        let legacy!: Awaited<ReturnType<typeof snapshot>>;
        let legacySql: Record<string, number> = {};
        let referenceSnapshotMs = 0;
        const legacyAudit: PieceAuditContext = { action: 'auto_unit_split_lot', siteKey: site };
        const rollback = new Error('rollback legacy VALUES reference');
        const originalTransaction = prisma.$transaction.bind(prisma);
        const originalSource = projectionSource.readWinnerRowsByFseibans;
        const sourceSpy = vi.spyOn(projectionSource, 'readWinnerRowsByFseibans').mockImplementation((client) => originalSource(client, [seiban, ...seibans]));
        const replaceSpy = vi.spyOn(laneWrites, 'replaceSiteItems').mockImplementation(legacyReplaceSiteItems);
        const flushSpy = vi.spyOn(laneWrites, 'flushSiteItems').mockResolvedValue(undefined);
        // Intercept only the outer reference: nested lane-read transactions must not re-enter countDriverSql.
        const transactionSpy = vi.spyOn(prisma, '$transaction').mockImplementationOnce(((callback: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object) =>
          originalTransaction(async (tx) => {
            legacySql = (await countDriverSql(() => callback(tx))).counts;
            const snapshotStarted = performance.now(); legacy = await snapshot(tx);
            referenceSnapshotMs = performance.now() - snapshotStarted; throw rollback;
          }, options)) as never);
        try {
          await expect(runSessakuPieceOperation(legacyAudit, (audit) => splitSessakuPieces({ siteKey: site,
            parentItemId: buildGrindingPlanningBoardRowItemId(rowData), itemRevision: '0'.repeat(64),
            expectedPieceSetVersion: 0, quantities: Array(5).fill(1), autoUnitSplit: true, deadline: performance.now() + correctnessSplitLimits.budgetMs, audit }))).rejects.toBe(rollback);
        } finally { transactionSpy.mockRestore(); replaceSpy.mockRestore(); flushSpy.mockRestore(); sourceSpy.mockRestore(); }
        legacyAudit.timing!.totalMs -= referenceSnapshotMs;
        expect(legacyAudit.timing!.sourceRowCount).toBe(rows.length + targets.length);
        expect(legacyAudit.timing!.upsertCount).toBe(expectedUpserts);
        expect(legacySql.placementUpsert).toBe(56);
        let timing!: PieceOperationTiming;
        let totalMs!: number;
        const started = performance.now();
        let batchTiming: PieceOperationTiming | undefined;
        const measured = await countDriverSql(async () => {
          if (mode === 'direct') {
            const audit: PieceAuditContext = { action: 'auto_unit_split_lot', siteKey: site };
            await runSessakuPieceOperation(audit, (context) => splitSessakuPieces({ siteKey: site,
              parentItemId: buildGrindingPlanningBoardRowItemId(rowData), itemRevision: '0'.repeat(64),
              expectedPieceSetVersion: 0, quantities: Array(5).fill(1), autoUnitSplit: true, deadline: performance.now() + correctnessSplitLimits.budgetMs, audit: context }));
            timing = audit.timing!;
            totalMs = performance.now() - started;
          } else {
            const requestId = randomUUID();
            await autoSplitSessakuUnits({ siteKey: site, audit: { action: 'auto_unit_split', requestId } }, correctnessSplitLimits);
            totalMs = performance.now() - started;
            const log = await prisma.productionScheduleSessakuPieceAuditLog.findFirstOrThrow({
              where: { requestId, action: 'auto_unit_split_lot', fseiban: seiban }
            });
            timing = log.timing as unknown as PieceOperationTiming;
            const batchLog = await prisma.productionScheduleSessakuPieceAuditLog.findFirstOrThrow({
              where: { requestId, action: 'auto_unit_split' }
            });
            batchTiming = batchLog.timing as unknown as PieceOperationTiming;
          }
        });
        const currentSql = measured.counts;
        expect((batchTiming ?? timing).sourceRowCount).toBe(targets.length);
        expect(timing.upsertCount).toBe(140);
        expect(timing.versionUpdateCount).toBe(0);
        expect(currentSql.versionUpdate).toBe(0);
        expect(timing).toMatchObject({ replaceSiteItemsCount: 28, laneWriteCount: 20, repeatedLaneCount: 8, placementUpsertSqlCount: 1 });
        expect(currentSql.placementUpsert).toBe(1);
        const actual = await snapshot(prisma);
        const normalize = (saved: typeof actual) => {
          const pieceKeys = new Map<string, string>(saved.sets.flatMap((set) => set.pieces.map((piece) =>
            [`piece:${piece.id}`, `piece:${encodeSessakuPieceKey(set)}:${piece.position}`] as const)));
          // Only the piece rows are compared; rank and version differ by design (legacy renumbers whole lanes).
          return saved.rows.filter((row) => row.itemKey.startsWith('piece:')).map(({ id: _id, createdAt: _createdAt, updatedAt: _updatedAt, alternateRank: _rank, version: _version, ...row }) => {
            return { ...row, itemKey: pieceKeys.get(row.itemKey) ?? row.itemKey };
          }).sort((a, b) => JSON.stringify([a.siteKey, a.itemKey]).localeCompare(JSON.stringify([b.siteKey, b.itemKey])));
        };
        // Piece rows carry the same column values as the reference; other rows keep their rank and version.
        expect(normalize(actual)).toEqual(normalize(legacy));
        for (const row of actual.rows.filter((item) => !item.itemKey.startsWith('piece:'))) {
          const original = initialRows.get(JSON.stringify([row.siteKey, row.itemKey]));
          if (original) expect({ rank: row.alternateRank, version: row.version }).toEqual({ rank: original.alternateRank, version: original.version });
        }
        if (measure) console.info('legacy VALUES reference', { placement, mode, ...legacyAudit.timing, sqlByStage: legacySql, pi5EstimatedMs: legacyAudit.timing!.totalMs * 2.6 });
        if (measure) console.info(mode === 'direct' ? 'production-scale unit split' : 'unit split including discovery', {
          placement, quantity: 5, fixtureRows: 4583, ...timing, sqlByStage: currentSql,
          driverMsByStage: measured.driverMs, pi5EstimatedMs: timing.totalMs * 2.6,
          ...(mode === 'auto' ? { lotTotalMs: timing.totalMs, totalMs, batchTiming } : {})
        });
        const sets = await readSessakuPieceSets(prisma, await readWinnerRowsByFseibans(prisma, [seiban]));
        const overrides = await prisma.productionScheduleGrindingPlanningBoardOverride.findMany({ where: { siteKey: { in: sites } } });
        for (const targetSite of sites) {
          const projected = projectGrindingPlanningBoard({ rows: projectedRows, details, pieceSets: sets,
            overrides: new Map(overrides.filter((row) => row.siteKey === targetSite).map((row) => [row.itemKey, row])),
            ranks: { rows: new Map() }, includePieces: true,
            seibanOrder: placement === 'head' ? [seiban, ...seibans] : [...seibans, seiban], category: 'all', view: 'resource' }).items;
          for (const resource of new Set(resources)) {
            const lane = projected.filter((item) => item.effectiveResourceCd === resource);
            const expectedIds = orderedRows.filter((row) => row.rowData.FSIGENCD === resource).flatMap((row) => {
              const parentId = buildGrindingPlanningBoardRowItemId(row.rowData);
              return targets.some((target) => target.id === row.id)
                ? (sets.get(encodeSessakuPieceKey(sessakuPieceKeyFromRow(row.rowData)))?.pieces ?? []).map((piece) => `piece:${piece.id}`)
                : [parentId];
            });
            expect(lane).toHaveLength(rows.filter((row) => row.rowData.FSIGENCD === resource).length
              + resources.filter((value) => value === resource).length * 5);
            expect(lane.map((item) => item.itemId)).toEqual(expectedIds);
            const laneRanks = lane.map((item) => item.alternateRank!);
            expect(laneRanks).toEqual([...laneRanks].sort((a, b) => a - b));
          }
        }
      }
    } finally {
      await prisma.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: { siteKey: { in: sites } } });
      await prisma.productionScheduleGrindingPlanningBoardState.deleteMany({ where: { siteKey: { in: sites.slice(2) } } });
      await prisma.csvDashboardRow.deleteMany({ where: { id: { in: [...targets.slice(2), ...rows].map((row) => row.id) } } });
    }
  }
  it.each(['head', 'tail'] as const)(
    'matches legacy VALUES Override columns at 4583 rows / four sites, repeated versions increment once (%s)', async (placement) => {
      await productionLaneScale(placement);
    }, 240000);
  it.skipIf(process.env.SESSAKU_SPLIT_MEASURE !== '1').each(['head', 'tail'] as const)(
    'measures one lot with production lane distribution at 4583 rows / four sites (%s)', async (placement) => {
      await productionLaneScale(placement, true);
    });
  async function productionOpConfiguration(measure = false) {
    const { sites, targets, rows } = productionLaneFixture();
    const { site, seiban, rowId, rowData } = state;
    // Production op configure moved about 520 bars per site in lane 021.
    rows.push(...Array.from({ length: 425 }, (_, i) => ({ id: randomUUID(), csvDashboardId: dashboardId,
      rowData: { ...rowData, FSEIBAN: `LANE-${i % 89}-${seiban}`, FHINCD: `FILL-021x-${i}`, FSIGENCD: '021', FKOJUN: '100', ProductNo: String(5000 + i) },
      occurredAt: new Date(), dataHash: `${site}-lane-021x-${i}` })));
    const seibans = [...new Set(rows.map((row) => row.rowData.FSEIBAN))];
    try {
      for (const target of targets.slice(0, 2)) await prisma.csvDashboardRow.update({ where: { id: target.id }, data: { rowData: target.rowData } });
      await prisma.csvDashboardRow.createMany({ data: [...targets.slice(2), ...rows] });
      await prisma.productionScheduleOrderSupplement.update({ where: { csvDashboardRowId: rowId }, data: { resourceCd: '021', processOrder: '100', plannedQuantity: 5 } });
      await prisma.productionScheduleOrderSupplement.createMany({ data: [...targets.slice(1), ...rows].map((row) => ({
        csvDashboardId: dashboardId, csvDashboardRowId: row.id, sourceCsvDashboardId: site, resourceCd: row.rowData.FSIGENCD,
        processOrder: row.rowData.FKOJUN, productNo: row.rowData.ProductNo, plannedQuantity: targets.some((target) => target.id === row.id) ? 5 : 1 })) });
      for (const targetSite of sites) {
        const order = [seiban, ...seibans];
        await setCuttingOrder(targetSite, order);
        const ranks = new Map<string, number>();
        await prisma.productionScheduleGrindingPlanningBoardOverride.createMany({ data: [...targets, ...rows].map((row) => {
          const resource = row.rowData.FSIGENCD; const rank = (ranks.get(resource) ?? 0) + 1; ranks.set(resource, rank);
          // One fourth-site filler is moved onto 021 so inbound lanes stay covered.
          return { csvDashboardId: dashboardId, siteKey: targetSite, itemKey: buildGrindingPlanningBoardRowItemId(row.rowData), alternateRank: rank,
            ...(targetSite === sites[3] && row === rows[0] ? { overrideResourceCd: '021' } : {}) };
        }) });
      }
      await prisma.productionScheduleGrindingPlanningBoardTestBar.create({ data: { csvDashboardId: dashboardId, siteKey: site, sequence: 1, resourceCd: '021', minutes: 30, alternateRank: 3 } });
      await prisma.productionScheduleGrindingPlanningBoardResourceCapacity.create({ data: { csvDashboardId: dashboardId, siteKey: site, resourceCd: '021', dailyHours: 8, unitSplitEnabled: true } });
      await updateGrindingPlanningBoardResourcePartMinutes({ siteKey: site, resourceCd: '021', fhincd: 'PART-A', perUnitMinutes: 40, setupMinutes: 15,
        ops: [1, 2, 3, 4].map((opNo) => ({ opNo, minutes: 10, setupMinutes: opNo === 1 ? 15 : 0 })) });
      await updateGrindingPlanningBoardResourceMinutesSource({ siteKey: site, resourceCd: '021', source: 'own' });
      await splitSessakuPieces({ siteKey: site, parentItemId: buildGrindingPlanningBoardRowItemId(rowData), itemRevision: '0'.repeat(64),
        expectedPieceSetVersion: 0, quantities: Array(5).fill(1), autoUnitSplit: true, deadline: performance.now() + correctnessSplitLimits.budgetMs });
      expect((await prisma.productionScheduleSessakuPiece.count({ where: { pieceSet: { fseiban: seiban }, sourcePieceId: { not: null } } }))).toBeGreaterThan(0);
      const strip = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (k, v) => ['createdAt', 'updatedAt', 'completedAt'].includes(k) ? undefined : v));
      const snapshot = async (tx: Prisma.TransactionClient) => strip({
        overrides: (await tx.productionScheduleGrindingPlanningBoardOverride.findMany({ where: { siteKey: { in: sites } }, orderBy: [{ siteKey: 'asc' }, { itemKey: 'asc' }] }))
          .map(({ id: _id, ...row }) => row),
        sets: (await tx.productionScheduleSessakuPieceSet.findMany({ where: { fseiban: seiban }, orderBy: { fkojun: 'asc' },
          include: { pieces: { orderBy: { position: 'asc' }, include: { opSplits: { orderBy: { fromOpNo: 'asc' } } } } } }))
          .map((set) => ({ ...set, pieces: set.pieces.map((piece) => ({ ...piece, opSplits: piece.opSplits.map(({ id: _id, ...split }) => split) })) })),
        states: await tx.productionScheduleGrindingPlanningBoardState.findMany({ where: { siteKey: { in: sites } }, select: { siteKey: true, version: true }, orderBy: { siteKey: 'asc' } }),
        testBars: await tx.productionScheduleGrindingPlanningBoardTestBar.findMany({ where: { siteKey: { in: sites } }, select: { alternateRank: true, version: true }, orderBy: [{ siteKey: 'asc' }, { alternateRank: 'asc' }] }),
        minutes: (await tx.productionScheduleGrindingPlanningBoardResourcePartMinutes.findMany({ where: { siteKey: { in: sites } }, include: { ops: { orderBy: { opNo: 'asc' } } }, orderBy: [{ siteKey: 'asc' }, { resourceCd: 'asc' }, { fhincd: 'asc' }] }))
          .map(({ id: _id, ...row }) => ({ ...row, ops: row.ops.map(({ id: _opId, partMinutesId: _p, ...op }) => op) }))
      });
      const legacyDeps: PieceOpSplitDependencies = { ...pieceOperations.pieceOpDeps, beforeProjections: async (...args) => {
        const originalSource = projectionSource.readWinnerRowsByFseibans;
        const sourceSpy = vi.spyOn(projectionSource, 'readWinnerRowsByFseibans').mockImplementation((client) => originalSource(client, [seiban, ...seibans]));
        try { return await pieceOperations.beforeProjections(...args); }
        finally { sourceSpy.mockRestore(); }
      } };
      const run = async (action: 'op_configure' | 'op_clear', deps: PieceOpSplitDependencies, reference: boolean) => {
        const item = (await board()).items.find((bar) => bar.kind === 'piece' && bar.parentItemId === buildGrindingPlanningBoardRowItemId(rowData) && bar.effectiveResourceCd === '021')!;
        const saved = (await getGrindingPlanningBoardResourceMinutes({ siteKey: site })).values.find((value) => value.resourceCd === '021' && value.fhincd === 'PART-A')!;
        const params = action === 'op_configure' ? { siteKey: site, itemId: item.itemId, itemRevision: item.itemRevision, expectedPieceSetVersion: item.pieceSetVersion!,
          resourceCd: '021', minutes: [10, 20], expectedOpIds: saved.ops!.map((op) => op.id!),
          expectedMinutes: { perUnitMinutes: saved.perUnitMinutes, setupMinutes: saved.setupMinutes, ops: saved.ops!.map((op) => ({ opNo: op.opNo, minutes: op.minutes, setupMinutes: op.setupMinutes ?? null })) } }
          : { siteKey: site, itemId: item.itemId, itemRevision: item.itemRevision, expectedPieceSetVersion: item.pieceSetVersion!, scope: 'set' as const };
        const audit: PieceAuditContext = { action, siteKey: site };
        let result: { snapshot: unknown; audit: unknown } | undefined;
        const rollback = new Error('rollback legacy reference');
        const originalTransaction = prisma.$transaction.bind(prisma);
        const spy = reference ? vi.spyOn(prisma, '$transaction').mockImplementationOnce(((callback: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object) =>
          originalTransaction(async (tx) => { await callback(tx); result = { snapshot: await snapshot(tx), audit: strip({ before: audit.beforeJson, after: audit.afterJson }) }; throw rollback; }, options)) as never) : undefined;
        const started = performance.now();
        try {
          const call = runSessakuPieceOperation(audit, (context) => mutateSessakuPieceOperationConfiguration({ ...params, audit: context }, deps));
          if (reference) await expect(call).rejects.toBe(rollback); else await call;
        } finally { spy?.mockRestore(); }
        if (!reference) result = { snapshot: await snapshot(prisma), audit: strip({ before: audit.beforeJson, after: audit.afterJson }) };
        return { ...result!, timing: audit.timing!, wallMs: performance.now() - started };
      };
      for (const action of ['op_configure', 'op_clear'] as const) {
        const legacy = await run(action, legacyDeps, true);
        const current = await run(action, pieceOperations.pieceOpDeps, false);
        expect({ snapshot: current.snapshot, audit: current.audit }).toEqual({ snapshot: legacy.snapshot, audit: legacy.audit });
        expect(legacy.timing.sourceRowCount).toBe(rows.length + targets.length);
        expect(current.timing.sourceRowCount).toBe(targets.length);
      }
      if (measure) {
        // Alternate committed legacy/current runs on the same data; report medians.
        const samples = new Map<string, PieceOperationTiming[]>();
        for (let i = 0; i < 7; i++) for (const [label, deps] of [['legacy', legacyDeps], ['current', pieceOperations.pieceOpDeps]] as const) {
          for (const action of ['op_configure', 'op_clear'] as const) {
            const name = `${label} ${action}`;
            samples.set(name, [...(samples.get(name) ?? []), (await run(action, deps, false)).timing]);
          }
        }
        const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
        for (const [name, timings] of samples) console.info('production-scale op configuration', name, Object.fromEntries(
          (['totalMs', 'writeMs', 'sourceDetailsMs', 'overridesMs', 'ranksMs', 'projectMs', 'placementUpsertMs', 'rerankMs', 'sourceRowCount', 'upsertCount'] as const)
            .map((field) => [field, Math.round(median(timings.map((timing) => timing[field] as number)))])));
      }
    } finally {
      await prisma.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: { siteKey: { in: sites } } });
      await prisma.productionScheduleGrindingPlanningBoardState.deleteMany({ where: { siteKey: { in: sites.slice(2) } } });
      await prisma.csvDashboardRow.deleteMany({ where: { id: { in: [...targets.slice(2), ...rows].map((row) => row.id) } } });
    }
  }
  it('op configure and clear keep the legacy placements without loading later-process lanes at production scale', async () => {
    await productionOpConfiguration();
  }, 180000);
  it.skipIf(process.env.SESSAKU_SPLIT_MEASURE !== '1')('measures op configure and clear at production scale', async () => {
    await productionOpConfiguration(true);
  }, 180000);
});
