import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import {
  PRODUCTION_SCHEDULE_DASHBOARD_ID,
  PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID,
} from '../constants.js';
import { loadExistingSupplementsByKey, runOrderSupplementReplacementTransaction } from '../order-supplement-sync.pipeline.js';
import { splitSupplementUpdates } from '../order-supplement-sync.updates.js';
import { ProductionScheduleOrderSupplementSyncService } from '../order-supplement-sync.service.js';
import { lockSessakuPieceParts } from '../sessaku-pieces/piece-key.js';
import { approveSelfInspectionOutOfToleranceReview } from '../../part-measurement/self-inspection/use-cases/out-of-tolerance-review.js';
import { approveSelfInspectionRecordApproval } from '../../part-measurement/self-inspection/use-cases/record-approval.js';
import { completeSelfInspectionSession } from '../../part-measurement/self-inspection/use-cases/session-completion.js';

process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/borrow_return';

const MAIN_DASHBOARD_ID = PRODUCTION_SCHEDULE_DASHBOARD_ID;
const SUPPLEMENT_DASHBOARD_ID = PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID;
const DATA_HASH_PREFIX = 'order-supplement-split-sync';

const GROW_FHINCD = 'SYNC-GROW-FULL';
const GROW_SINGLE_FHINCD = 'SYNC-GROW-SINGLE';

async function cleanupGrowSessions(): Promise<void> {
  await prisma.selfInspectionSession.deleteMany({ where: { fhincd: { in: [GROW_FHINCD, GROW_SINGLE_FHINCD] } } });
  await prisma.partMeasurementTemplate.deleteMany({ where: { fhincd: { in: [GROW_FHINCD, GROW_SINGLE_FHINCD] } } });
}

async function cleanupFixtures(): Promise<void> {
  await cleanupGrowSessions();
  const rows = await prisma.csvDashboardRow.findMany({
    where: {
      dataHash: { startsWith: DATA_HASH_PREFIX },
    },
    select: { id: true },
  });
  const rowIds = rows.map((row) => row.id);
  if (rowIds.length === 0) return;

  await prisma.productionScheduleOrderSplitAssignment.deleteMany({
    where: {
      split: {
        parentCsvDashboardRowId: { in: rowIds },
      },
    },
  });
  await prisma.productionScheduleOrderSplit.deleteMany({
    where: {
      parentCsvDashboardRowId: { in: rowIds },
    },
  });
  await prisma.productionScheduleOrderSupplement.deleteMany({
    where: {
      csvDashboardRowId: { in: rowIds },
    },
  });
  await prisma.csvDashboardRow.deleteMany({
    where: {
      id: { in: rowIds },
    },
  });
}

describe('order-supplement-sync.service (integration)', () => {
  beforeAll(async () => {
    await prisma.csvDashboard.upsert({
      where: { id: MAIN_DASHBOARD_ID },
      update: {},
      create: {
        id: MAIN_DASHBOARD_ID,
        name: 'ProductionSchedule_Mishima_Grinding',
        columnDefinitions: [],
        templateType: 'CARD_GRID',
        templateConfig: {},
        ingestMode: 'DEDUP',
        dedupKeyColumns: ['ProductNo', 'FSEIBAN', 'FHINCD', 'FSIGENCD', 'FKOJUN'],
        dateColumnName: 'registeredAt',
        enabled: true,
      },
    });
    await prisma.csvDashboard.upsert({
      where: { id: SUPPLEMENT_DASHBOARD_ID },
      update: {},
      create: {
        id: SUPPLEMENT_DASHBOARD_ID,
        name: 'ProductionSchedule_OrderSupplement',
        columnDefinitions: [],
        templateType: 'TABLE',
        templateConfig: {},
        ingestMode: 'DEDUP',
        dedupKeyColumns: ['ProductNo', 'FSIGENCD', 'FKOJUN'],
        dateColumnName: 'registeredAt',
        enabled: true,
      },
    });
  });

  beforeEach(async () => {
    await cleanupFixtures();
  });

  afterAll(async () => {
    await cleanupFixtures();
    await prisma.$disconnect();
  });

  async function createPair(productNo: string, resource = '503', part = productNo) {
    const key = { ProductNo: productNo, FSIGENCD: resource, FKOJUN: '200' };
    const occurredAt = new Date();
    const main = await prisma.csvDashboardRow.create({
      data: {
        csvDashboardId: MAIN_DASHBOARD_ID, occurredAt, dataHash: `${DATA_HASH_PREFIX}-main-${productNo}`,
        rowData: { ...key, FSEIBAN: 'SYNC-CHANGE', FHINCD: part },
      },
    });
    const source = await prisma.csvDashboardRow.create({
      data: {
        csvDashboardId: SUPPLEMENT_DASHBOARD_ID, occurredAt, dataHash: `${DATA_HASH_PREFIX}-source-${productNo}`,
        rowData: { ...key, plannedQuantity: '5', plannedEndDate: '2030-01-10' },
      },
    });
    const read = () => prisma.productionScheduleOrderSupplement.findUniqueOrThrow({
      where: { csvDashboardRowId: main.id },
    });
    return { main, source, key, read };
  }

  it('再同期は全行の lastSeenAt だけを進め、数量変更時はその行だけ updatedAt も進める', async () => {
    const a = await createPair('9000000001');
    const b = await createPair('9000000002');
    const service = new ProductionScheduleOrderSupplementSyncService();
    await service.syncFromSupplementDashboard();
    const first = await Promise.all([a.read(), b.read()]);
    expect(await service.syncFromSupplementDashboard()).toMatchObject({ matched: 2, upserted: 2 });
    const second = await Promise.all([a.read(), b.read()]);
    for (const [index, row] of second.entries()) {
      expect(row.lastSeenAt.getTime()).toBeGreaterThan(first[index]!.lastSeenAt.getTime());
      expect(row).toEqual({ ...first[index], lastSeenAt: row.lastSeenAt });
    }

    await prisma.csvDashboardRow.update({
      where: { id: a.source.id },
      data: { rowData: { ...a.key, plannedQuantity: '7', plannedEndDate: '2030-01-10' } },
    });
    expect(await service.syncFromSupplementDashboard()).toMatchObject({ matched: 2, upserted: 2 });
    const [changed, same] = await Promise.all([a.read(), b.read()]);
    expect(changed.plannedQuantity).toBe(7);
    expect(changed.updatedAt.getTime()).toBeGreaterThan(second[0].updatedAt.getTime());
    expect(same.lastSeenAt).toEqual(changed.lastSeenAt);
    expect(same.lastSeenAt.getTime()).toBeGreaterThan(second[1].lastSeenAt.getTime());
    expect(same).toEqual({ ...second[1], lastSeenAt: same.lastSeenAt });
  });

  const site = { csvDashboardId: MAIN_DASHBOARD_ID, siteKey: DATA_HASH_PREFIX };
  const sets = prisma.productionScheduleSessakuPieceSet;
  const service = new ProductionScheduleOrderSupplementSyncService();

  async function createUnits(productNo: string, quantity: number, part = productNo) {
    return sets.create({
      data: {
        csvDashboardId: MAIN_DASHBOARD_ID, fseiban: 'SYNC-CHANGE', fhincd: part,
        fsigencd: '021', fkojun: '200', productNo, plannedQuantity: quantity, nextPosition: quantity + 1,
        pieces: { create: Array.from({ length: quantity }, (_, i) => ({ position: i + 1, quantity: 1 })) },
      },
    });
  }

  async function readUnits(id: string) {
    return sets.findUniqueOrThrow({ where: { id }, include: { pieces: { orderBy: { position: 'asc' } } } });
  }

  async function enableUnitSplit() {
    await prisma.productionScheduleGrindingPlanningBoardState.create({ data: { ...site, seibanOrder: [] } });
    const process = { ...site, process: 'cutting' };
    await prisma.productionScheduleGrindingPlanningBoardProcessState.upsert({
      where: { csvDashboardId_siteKey_process: process },
      create: { ...process, seibanOrder: ['SYNC-CHANGE'] },
      update: { seibanOrder: ['SYNC-CHANGE'] },
    });
    await prisma.productionScheduleGrindingPlanningBoardResourceCapacity.create({
      data: { ...site, resourceCd: '021', dailyHours: 8, unitSplitEnabled: true },
    });
  }

  async function clearUnits() {
    await sets.deleteMany({ where: { csvDashboardId: MAIN_DASHBOARD_ID, fseiban: 'SYNC-CHANGE' } });
    await prisma.productionScheduleGrindingPlanningBoardResourceCapacity.deleteMany({ where: site });
    await prisma.productionScheduleGrindingPlanningBoardState.deleteMany({ where: site });
  }

  async function setSource(pair: Awaited<ReturnType<typeof createPair>>, plannedQuantity: string, plannedStartDate?: string) {
    await prisma.csvDashboardRow.update({
      where: { id: pair.source.id },
      data: { rowData: { ...pair.key, plannedQuantity, ...(plannedStartDate ? { plannedStartDate } : {}) } },
    });
  }

  async function changeCount() {
    const [row] = await prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM "ProductionSchedulePlanningSourceChange" WHERE fseiban = 'SYNC-CHANGE'`;
    return row.count;
  }

  it('保持境目の前日だけ作成を省き、当日は残し、期限外の組は3片から5片にしてから片付ける', async () => {
    const cutoff = new Date();
    cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
    cutoff.setUTCHours(0, 0, 0, 0);
    const yesterday = new Date(cutoff.getTime() - 86_400_000).toISOString().slice(0, 10);
    const old = await createPair('9000000010');
    const today = await createPair('9000000011');
    const grouped = await createPair('9000000012', '021');
    await setSource(old, '5', yesterday);
    await setSource(today, '5', cutoff.toISOString().slice(0, 10));
    await setSource(grouped, '5', yesterday);
    try {
      await enableUnitSplit();
      const set = await createUnits(grouped.key.ProductNo, 3);
      expect(await service.syncFromSupplementDashboard()).toMatchObject({ matched: 3, upserted: 2, pruned: 1 });
      expect((await today.read()).plannedStartDate).toEqual(cutoff);
      expect(await prisma.productionScheduleOrderSupplement.count({
        where: { csvDashboardRowId: { in: [old.main.id, grouped.main.id] } },
      })).toBe(0);
      expect((await readUnits(set.id)).pieces.map(piece => piece.quantity)).toEqual([1, 1, 1, 1, 1]);
    } finally {
      await clearUnits();
    }
  });

  it('2通目は作成・片付け・通常更新・変更の印がなく、3通目は数量・有効行・追加された組と完了を同期する', async () => {
    const a = await createPair('9000000020', '021');
    const b = await createPair('9000000021', '021');
    const c = await createPair('9000000022', '021');
    const old = await createPair('9000000023');
    await setSource(old, '5', '2001-01-01');
    try {
      await enableUnitSplit();
      const set = await createUnits(a.key.ProductNo, 3);
      const moving = await createUnits(b.key.ProductNo, 5);
      const before = await changeCount();
      expect(await service.syncFromSupplementDashboard()).toMatchObject({ matched: 4, upserted: 3, pruned: 0 });
      const first = await Promise.all([a.read(), b.read(), c.read()]);
      const units = await readUnits(set.id);
      expect(units.plannedQuantity).toBe(5);
      expect(units.pieces).toHaveLength(5);
      const marks = await changeCount();
      expect(marks).toBeGreaterThan(before);

      expect(await service.syncFromSupplementDashboard()).toMatchObject({ matched: 4, upserted: 3, pruned: 0 });
      const second = await Promise.all([a.read(), b.read(), c.read()]);
      for (const [index, row] of second.entries()) {
        expect(row.lastSeenAt.getTime()).toBeGreaterThan(first[index]!.lastSeenAt.getTime());
        expect(row).toEqual({ ...first[index], lastSeenAt: row.lastSeenAt });
      }
      expect(await readUnits(set.id)).toEqual(units);
      expect(await changeCount()).toBe(marks);

      await setSource(a, '7');
      await prisma.csvDashboardRow.update({ where: { id: b.main.id }, data: { supersededAt: new Date() } });
      const next = await createPair('9000000024', '021', b.key.ProductNo);
      // 生産日程の公開時に組が新しい注文番号へ引き継がれた状態。
      await sets.update({ where: { id: moving.id }, data: { productNo: next.key.ProductNo } });
      const added = await createUnits(c.key.ProductNo, 5);
      await prisma.productionScheduleExternalCompletion.create({
        data: { csvDashboardId: MAIN_DASHBOARD_ID, csvDashboardRowId: c.main.id, isExternallyCompleted: true },
      });
      await service.syncFromSupplementDashboard();
      expect((await a.read()).plannedQuantity).toBe(7);
      expect((await readUnits(set.id)).pieces.map(piece => piece.quantity)).toEqual(Array(7).fill(1));
      expect((await next.read()).plannedQuantity).toBe(5);
      expect(await readUnits(moving.id)).toMatchObject({ productNo: next.key.ProductNo, plannedQuantity: 5 });
      expect((await readUnits(added.id)).pieces).toHaveLength(5);
      expect(await prisma.productionScheduleProgress.findUnique({ where: { csvDashboardRowId: c.main.id } }))
        .toMatchObject({ isCompleted: true });
    } finally {
      await clearUnits();
    }
  });

  it('片の保存用の部品ロックを別取引が保持したままでも変化のない再同期が終わる', async () => {
    const pair = await createPair('9000000040', '021');
    try {
      await enableUnitSplit();
      const set = await createUnits(pair.key.ProductNo, 5);
      await service.syncFromSupplementDashboard();
      const before = await pair.read();
      await prisma.$transaction(async tx => {
        await lockSessakuPieceParts(tx, [set]);
        expect(await service.syncFromSupplementDashboard()).toMatchObject({ matched: 1, upserted: 1, pruned: 0 });
        const after = await tx.productionScheduleOrderSupplement.findUniqueOrThrow({ where: { id: before.id } });
        expect(after.lastSeenAt.getTime()).toBeGreaterThan(before.lastSeenAt.getTime());
        expect(after).toEqual({ ...before, lastSeenAt: after.lastSeenAt });
      });
    } finally {
      await clearUnits();
    }
  });

  it.each(['数量変更', '新規', '有効行交替'])('別工程の%sでは同じ部品の無変更行も通常更新する', async mode => {
    const pair = await createPair('9000000030', '021');
    const other = () => createPair('9000000031', '1', pair.key.ProductNo);
    const sibling = mode === '新規' ? null : await other();
    const set = await createUnits(pair.key.ProductNo, 5);
    try {
      await service.syncFromSupplementDashboard();
      const first = await pair.read();
      if (!sibling) {
        await other();
      } else if (mode === '数量変更') {
        await setSource(sibling, '6');
      } else {
        await prisma.csvDashboardRow.update({ where: { id: sibling.main.id }, data: { supersededAt: new Date() } });
        const replacement = await prisma.csvDashboardRow.create({
          data: {
            csvDashboardId: MAIN_DASHBOARD_ID, occurredAt: new Date(), dataHash: DATA_HASH_PREFIX + '-replacement',
            rowData: { ...sibling.key, FSEIBAN: 'SYNC-CHANGE', FHINCD: pair.key.ProductNo },
          },
        });
        const previous = await sibling.read();
        await service.syncFromSupplementDashboard();
        expect(await prisma.productionScheduleOrderSupplement.findUnique({ where: { id: previous.id } }))
          .toMatchObject({ csvDashboardRowId: replacement.id });
      }
      if (mode !== '有効行交替') await service.syncFromSupplementDashboard();
      expect((await pair.read()).updatedAt.getTime()).toBeGreaterThan(first.updatedAt.getTime());
    } finally {
      await sets.delete({ where: { id: set.id } });
    }
  });

  it('別工程に片がある部品は同じ数量でも通常更新する', async () => {
    const productNo = '9000000003';
    const pair = await createPair(productNo);
    const service = new ProductionScheduleOrderSupplementSyncService();
    await service.syncFromSupplementDashboard();
    const before = await pair.read();
    const set = await prisma.productionScheduleSessakuPieceSet.create({
      data: {
        csvDashboardId: MAIN_DASHBOARD_ID, fseiban: 'SYNC-CHANGE', fhincd: productNo,
        fsigencd: '1', fkojun: '100', productNo, pieces: { create: { position: 1, quantity: 5 } },
      },
    });
    try {
      await service.syncFromSupplementDashboard();
      const after = await pair.read();
      expect(after.plannedQuantity).toBe(before.plannedQuantity);
      expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    } finally {
      await prisma.productionScheduleSessakuPieceSet.delete({ where: { id: set.id } });
    }
  });

  it('同じ id の最後の更新が元の値でも入力順に書き戻す', async () => {
    const pair = await createPair('9000000004');
    await new ProductionScheduleOrderSupplementSyncService().syncFromSupplementDashboard();
    const { id } = await pair.read();
    const now = new Date();
    const inputs = [7, 5].map((plannedQuantity) => ({ id, data: { plannedQuantity, lastSeenAt: now } }));
    const { updateInputs, lastSeenOnly } = await splitSupplementUpdates(
      prisma, inputs, await loadExistingSupplementsByKey(prisma), new Map(), now
    );
    expect(updateInputs).toEqual(inputs);
    expect(lastSeenOnly.count).toBe(0);
    await runOrderSupplementReplacementTransaction(prisma, {
      scanned: 2, normalized: 2, matched: 2, unmatched: 0, createInputs: [], updateInputs, lastSeenOnly,
      retentionCutoff: new Date(0),
    });
    expect((await pair.read()).plannedQuantity).toBe(5);
  });

  it('旧片が残っていても親の plannedQuantity のみ更新する', async () => {
    const parent = await prisma.csvDashboardRow.create({
      data: {
        csvDashboardId: MAIN_DASHBOARD_ID,
        occurredAt: new Date('2026-06-20T00:00:00.000Z'),
        dataHash: `${DATA_HASH_PREFIX}-main`,
        rowData: {
          ProductNo: '0003712732',
          FSEIBAN: 'SYNC-SPLIT',
          FHINCD: 'PART-1',
          FSIGENCD: '503',
          FKOJUN: '200',
        },
      },
      select: { id: true },
    });
    await prisma.csvDashboardRow.create({
      data: {
        csvDashboardId: SUPPLEMENT_DASHBOARD_ID,
        occurredAt: new Date('2026-06-20T00:00:00.000Z'),
        dataHash: `${DATA_HASH_PREFIX}-source`,
        rowData: {
          ProductNo: '0003712732',
          FSIGENCD: '503',
          FKOJUN: '200',
          plannedQuantity: '10',
        },
      },
    });
    await prisma.productionScheduleOrderSupplement.create({
      data: {
        csvDashboardId: MAIN_DASHBOARD_ID,
        csvDashboardRowId: parent.id,
        sourceCsvDashboardId: SUPPLEMENT_DASHBOARD_ID,
        productNo: '0003712732',
        resourceCd: '503',
        processOrder: '200',
        plannedQuantity: 5,
      },
    });
    await prisma.productionScheduleOrderSplit.createMany({
      data: [
        {
          csvDashboardId: MAIN_DASHBOARD_ID,
          parentCsvDashboardRowId: parent.id,
          splitNo: 1,
          splitQuantity: 2,
        },
        {
          csvDashboardId: MAIN_DASHBOARD_ID,
          parentCsvDashboardRowId: parent.id,
          splitNo: 2,
          splitQuantity: 3,
        },
      ],
    });

    const result = await new ProductionScheduleOrderSupplementSyncService().syncFromSupplementDashboard();

    expect(result.upserted).toBeGreaterThanOrEqual(1);
    const supplement = await prisma.productionScheduleOrderSupplement.findUnique({
      where: { csvDashboardRowId: parent.id },
      select: { plannedQuantity: true },
    });
    const splits = await prisma.productionScheduleOrderSplit.findMany({
      where: { parentCsvDashboardRowId: parent.id },
      orderBy: { splitNo: 'asc' },
      select: { splitQuantity: true },
    });
    expect(supplement?.plannedQuantity).toBe(10);
    expect(splits.map((split) => split.splitQuantity)).toEqual([2, 3]);
    expect(splits.reduce((sum, split) => sum + split.splitQuantity, 0)).toBe(5);
  });

  it('既存行ありで補助CSVの plannedQuantity が空なら既存数量と split を維持する', async () => {
    const parent = await prisma.csvDashboardRow.create({
      data: {
        csvDashboardId: MAIN_DASHBOARD_ID,
        occurredAt: new Date('2026-06-20T00:00:00.000Z'),
        dataHash: `${DATA_HASH_PREFIX}-blank-quantity-main`,
        rowData: {
          ProductNo: '9999999901',
          FSEIBAN: 'SYNC-SPLIT-BLANK',
          FHINCD: 'PART-BLANK',
          FSIGENCD: '503',
          FKOJUN: '200',
        },
      },
      select: { id: true },
    });
    await prisma.csvDashboardRow.create({
      data: {
        csvDashboardId: SUPPLEMENT_DASHBOARD_ID,
        occurredAt: new Date('2026-06-20T00:00:00.000Z'),
        dataHash: `${DATA_HASH_PREFIX}-blank-quantity-source`,
        rowData: {
          ProductNo: '9999999901',
          FSIGENCD: '503',
          FKOJUN: '200',
          plannedQuantity: '',
        },
      },
    });
    await prisma.productionScheduleOrderSupplement.create({
      data: {
        csvDashboardId: MAIN_DASHBOARD_ID,
        csvDashboardRowId: parent.id,
        sourceCsvDashboardId: SUPPLEMENT_DASHBOARD_ID,
        productNo: '9999999901',
        resourceCd: '503',
        processOrder: '200',
        plannedQuantity: 5,
      },
    });
    await prisma.productionScheduleOrderSplit.createMany({
      data: [
        {
          csvDashboardId: MAIN_DASHBOARD_ID,
          parentCsvDashboardRowId: parent.id,
          splitNo: 1,
          splitQuantity: 2,
        },
        {
          csvDashboardId: MAIN_DASHBOARD_ID,
          parentCsvDashboardRowId: parent.id,
          splitNo: 2,
          splitQuantity: 3,
        },
      ],
    });

    const result = await new ProductionScheduleOrderSupplementSyncService().syncFromSupplementDashboard();

    expect(result.upserted).toBeGreaterThanOrEqual(1);
    const supplement = await prisma.productionScheduleOrderSupplement.findUnique({
      where: { csvDashboardRowId: parent.id },
      select: { plannedQuantity: true },
    });
    const splits = await prisma.productionScheduleOrderSplit.findMany({
      where: { parentCsvDashboardRowId: parent.id },
      orderBy: { splitNo: 'asc' },
      select: { splitQuantity: true },
    });
    expect(supplement?.plannedQuantity).toBe(5);
    expect(splits.map((split) => split.splitQuantity)).toEqual([2, 3]);
    expect(splits.reduce((sum, split) => sum + split.splitQuantity, 0)).toBe(5);
  });

  it('同一4列キーの印なし番号は両方とも、自分の番号の補助行へ照合し、印付きの番号は照合しない', async () => {
    const mainRows = await Promise.all(
      [
        { suffix: 'low', productNo: '1000000001' },
        { suffix: 'high', productNo: '1000000002' },
        { suffix: 'old', productNo: '1000000000', supersededAt: new Date('2026-06-21T00:00:00.000Z') },
      ].map(({ suffix, productNo, supersededAt }) =>
        prisma.csvDashboardRow.create({
          data: {
            csvDashboardId: MAIN_DASHBOARD_ID,
            occurredAt: new Date('2026-06-20T00:00:00.000Z'),
            supersededAt,
            dataHash: `${DATA_HASH_PREFIX}-winner-${suffix}-main`,
            rowData: {
              ProductNo: productNo,
              FSEIBAN: 'SYNC-WINNER',
              FHINCD: 'PART-WINNER',
              FSIGENCD: '503',
              FKOJUN: '200',
            },
          },
          select: { id: true },
        })
      )
    );

    await prisma.csvDashboardRow.createMany({
      data: [
        {
          csvDashboardId: SUPPLEMENT_DASHBOARD_ID,
          occurredAt: new Date('2026-06-20T00:00:00.000Z'),
          dataHash: `${DATA_HASH_PREFIX}-winner-low-source`,
          rowData: {
            ProductNo: '1000000001',
            FSIGENCD: '503',
            FKOJUN: '200',
            plannedQuantity: '1',
          },
        },
        {
          csvDashboardId: SUPPLEMENT_DASHBOARD_ID,
          occurredAt: new Date('2026-06-20T00:00:00.000Z'),
          dataHash: `${DATA_HASH_PREFIX}-winner-high-source`,
          rowData: {
            ProductNo: '1000000002',
            FSIGENCD: '503',
            FKOJUN: '200',
            plannedQuantity: '2',
          },
        },
        {
          csvDashboardId: SUPPLEMENT_DASHBOARD_ID,
          occurredAt: new Date('2026-06-20T00:00:00.000Z'),
          dataHash: `${DATA_HASH_PREFIX}-winner-old-source`,
          rowData: {
            ProductNo: '1000000000',
            FSIGENCD: '503',
            FKOJUN: '200',
            plannedQuantity: '9',
          },
        },
      ],
    });

    const result = await new ProductionScheduleOrderSupplementSyncService().syncFromSupplementDashboard();
    const supplements = await prisma.productionScheduleOrderSupplement.findMany({
      where: {
        csvDashboardRowId: { in: mainRows.map((row) => row.id) },
      },
      select: {
        csvDashboardRowId: true,
        productNo: true,
        plannedQuantity: true,
      },
    });

    expect(result).toEqual({
      scanned: 3,
      normalized: 3,
      matched: 2,
      unmatched: 1,
      upserted: 2,
      pruned: 0,
    });
    expect(
      [...supplements].sort((x, y) => x.productNo.localeCompare(y.productNo)),
    ).toEqual([
      { csvDashboardRowId: mainRows[0]?.id, productNo: '1000000001', plannedQuantity: 1 },
      { csvDashboardRowId: mainRows[1]?.id, productNo: '1000000002', plannedQuantity: 2 },
    ]);
  });

  it('27M の補助から同じオーダー・工順の 021 winner に指示数を反映し、再同期でも維持する', async () => {
    const productNo = '0004174165';
    const occurredAt = new Date('2026-06-20T00:00:00.000Z');
    const [exact, fallback, superseded] = await Promise.all(
      [
        { resourceCd: '27M', suffix: 'exact', createdAt: occurredAt },
        { resourceCd: '021', suffix: 'fallback', createdAt: occurredAt },
        { resourceCd: '021', suffix: 'superseded', createdAt: new Date('2026-06-19') },
      ].map(({ resourceCd, suffix, createdAt }) =>
        prisma.csvDashboardRow.create({
          data: {
            csvDashboardId: MAIN_DASHBOARD_ID,
            occurredAt,
            createdAt,
            dataHash: `${DATA_HASH_PREFIX}-alternate-${suffix}`,
            rowData: {
              ProductNo: productNo,
              FSEIBAN: 'SYNC-ALTERNATE',
              FHINCD: 'PART-ALTERNATE',
              FSIGENCD: resourceCd,
              FKOJUN: '200',
            },
          },
        })
      )
    );
    await prisma.csvDashboardRow.create({
      data: {
        csvDashboardId: SUPPLEMENT_DASHBOARD_ID,
        occurredAt,
        dataHash: `${DATA_HASH_PREFIX}-alternate-source`,
        rowData: {
          ProductNo: productNo,
          FSIGENCD: '27M',
          FKOJUN: '200',
          FKOJUNSIJISU: '5',
          FKOJUNSTTYOTEIYMD: '2027-03-04',
        },
      },
    });
    const readSupplement = (rowId: string) => prisma.productionScheduleOrderSupplement.findUnique({
      where: { csvDashboardRowId: rowId },
    });
    const service = new ProductionScheduleOrderSupplementSyncService();
    expect(await service.syncFromSupplementDashboard()).toMatchObject({ matched: 1, unmatched: 0, upserted: 2 });
    expect(await readSupplement(exact.id)).toMatchObject({
      plannedQuantity: 5,
      plannedStartDate: new Date('2027-03-04'),
    });
    expect(await readSupplement(fallback.id)).toMatchObject({
      productNo,
      resourceCd: '021',
      processOrder: '200',
      sourceCsvDashboardId: SUPPLEMENT_DASHBOARD_ID,
      plannedQuantity: 5,
      plannedStartDate: null,
      plannedEndDate: null,
      plannedStartDateManuallySet: false,
    });
    expect(await readSupplement(superseded.id)).toBeNull();

    const prior = await prisma.productionScheduleOrderSupplement.update({
      where: { csvDashboardRowId: fallback.id },
      data: {
        plannedQuantity: 2,
        plannedStartDate: new Date('2024-01-01'),
        plannedEndDate: new Date('2024-01-02'),
        lastSeenAt: new Date('2024-01-01'),
      },
    });
    expect(await service.syncFromSupplementDashboard()).toMatchObject({ matched: 1, unmatched: 0, upserted: 2 });
    const refreshed = await readSupplement(fallback.id);
    expect(refreshed).toMatchObject({
      id: prior.id,
      plannedQuantity: 5,
      plannedStartDate: prior.plannedStartDate,
      plannedEndDate: prior.plannedEndDate,
      plannedStartDateManuallySet: false,
    });
    expect(refreshed?.lastSeenAt.getTime()).toBeGreaterThan(prior.lastSeenAt.getTime());
  });

  it('1年超のsource行は未照合だけ削除し、現行日程に残る長期案件は保持する', async () => {
    await prisma.csvDashboardRow.create({
      data: {
        csvDashboardId: MAIN_DASHBOARD_ID,
        occurredAt: new Date('2026-07-20T00:00:00.000Z'),
        dataHash: `${DATA_HASH_PREFIX}-retention-current-main`,
        rowData: {
          ProductNo: '1000000010',
          FSEIBAN: 'SYNC-RETENTION',
          FHINCD: 'PART-RETENTION',
          FSIGENCD: '503',
          FKOJUN: '200',
        },
      },
    });
    const sourceRows = await Promise.all(
      [
        { suffix: 'current', productNo: '1000000010' },
        { suffix: 'unmatched', productNo: '1000000011' },
      ].map(({ suffix, productNo }) =>
        prisma.csvDashboardRow.create({
          data: {
            csvDashboardId: SUPPLEMENT_DASHBOARD_ID,
            occurredAt: new Date('2026-07-20T00:00:00.000Z'),
            dataHash: `${DATA_HASH_PREFIX}-retention-${suffix}-source`,
            rowData: {
              ProductNo: productNo,
              FSIGENCD: '503',
              FKOJUN: '200',
              plannedQuantity: '1',
              plannedStartDate: '2024-01-01',
              plannedEndDate: '2024-12-31',
            },
          },
          select: { id: true },
        })
      )
    );

    await new ProductionScheduleOrderSupplementSyncService().syncFromSupplementDashboard();

    const retainedRows = await prisma.csvDashboardRow.findMany({
      where: { id: { in: sourceRows.map((row) => row.id) } },
      select: { id: true },
    });
    expect(retainedRows.map((row) => row.id)).toEqual([sourceRows[0]?.id]);
  });

  async function prepareFullInspection(productNo: string, fseiban: string) {
    const pair = await createPair(productNo, '503', GROW_FHINCD);
    await prisma.csvDashboardRow.update({
      where: { id: pair.main.id }, data: { rowData: { ...pair.key, FSEIBAN: fseiban, FHINCD: GROW_FHINCD } },
    });
    await service.syncFromSupplementDashboard();
    const template = await prisma.partMeasurementTemplate.create({
      data: {
        fhincd: GROW_FHINCD, processGroup: 'CUTTING', resourceCd: 'T021', name: '全数増加テスト',
        selfInspectionMode: 'FULL',
        items: { create: {
          sortOrder: 0, datumSurface: 'A', measurementPoint: 'P1', measurementLabel: '寸法',
          nominalValue: '10', lowerLimit: '9', upperLimit: '11',
        } },
      },
      include: { items: true },
    });
    const create = (number: string, recordApprovalRequiredAt: Date | null = null) =>
      prisma.selfInspectionSession.create({
        data: {
          sessionBusinessKey: `sync-grow-${number}`, templateId: template.id, productNo: number,
          processGroup: 'CUTTING', resourceCd: 'T021', scheduleRowId: pair.main.id, fseiban,
          fhincd: GROW_FHINCD, fhinmei: 'テスト', plannedQuantity: 5, expectedEntryCount: 5,
          startedAt: new Date(), recordApprovalRequiredAt,
        },
      });
    return { pair, create, templateItemId: template.items[0]!.id };
  }

  it('製番未割当では同じ日程行でも productNo が一致する検査だけ必要件数が増える', async () => {
    const { pair, create } = await prepareFullInspection('9000000055', '********');
    const match = await create('9000000055');
    const other = await create('9000000056');
    await setSource(pair, '8');
    await service.syncFromSupplementDashboard();
    expect(await prisma.selfInspectionSession.findUniqueOrThrow({ where: { id: match.id } }))
      .toMatchObject({ plannedQuantity: 8, expectedEntryCount: 8 });
    expect(await prisma.selfInspectionSession.findUniqueOrThrow({ where: { id: other.id } }))
      .toMatchObject({ plannedQuantity: 5, expectedEntryCount: 5 });
  });

  it('補助表だけが増えた間は検査記録の承認と公差外の承認を断り、完了しない', async () => {
    const { pair, create, templateItemId } = await prepareFullInspection('9000000057', 'SYNC-CHANGE');
    const record = await create('9000000057', new Date());
    const review = await create('9000000058');
    for (const session of [record, review]) {
      for (let entryIndex = 0; entryIndex < 5; entryIndex++) {
        await prisma.selfInspectionLotEntry.create({
          data: {
            sessionId: session.id, entryIndex,
            values: { create: { templateItemId, value: '12', reviewStatus: 'PENDING' } },
          },
        });
      }
    }
    await prisma.productionScheduleOrderSupplement.update({
      where: { csvDashboardRowId: pair.main.id }, data: { plannedQuantity: 8 },
    });
    await expect(approveSelfInspectionRecordApproval(record.id, { approverEmployeeTagUid: 'TEST' }))
      .rejects.toMatchObject({ message: '測定値が未登録のため承認できません' });
    await expect(approveSelfInspectionOutOfToleranceReview(review.id, { actorUserId: 'test', actorUsername: 'test' }))
      .rejects.toMatchObject({ message: '必要件数に達していないため承認完了できません' });
    for (const { id } of [record, review]) {
      expect(await prisma.selfInspectionSession.findUniqueOrThrow({ where: { id } }))
        .toMatchObject({ plannedQuantity: 8, expectedEntryCount: 8, completedAt: null });
    }
  });

  it('全数の未完了の検査だけ、指示数の増加で必要件数が増え、増えた分を検査するまで完了できない', async () => {
    const mode = (selfInspectionMode: 'FULL' | 'SINGLE') => ({
      fhincd: selfInspectionMode === 'FULL' ? GROW_FHINCD : GROW_SINGLE_FHINCD,
      processGroup: 'CUTTING' as const, resourceCd: 'T021', name: '全数増加テスト', version: 1, isActive: true,
      selfInspectionMode,
    });
    const full = await prisma.partMeasurementTemplate.create({ data: mode('FULL') });
    const single = await prisma.partMeasurementTemplate.create({ data: mode('SINGLE') });
    const make = async (productNo: string, template: typeof full, source: string, extra = {}) => {
      const pair = pairs.get(productNo)!;
      await setSource(pair, source);
      const session = await prisma.selfInspectionSession.create({
        data: {
          sessionBusinessKey: `sync-grow-${productNo}`, templateId: template.id, productNo, processGroup: 'CUTTING',
          resourceCd: 'T021', scheduleRowId: pair.main.id, fseiban: 'SYNC-CHANGE', fhincd: template.fhincd,
          fhinmei: 'テスト', plannedQuantity: 5, expectedEntryCount: 5, startedAt: new Date(), ...extra,
        },
      });
      return session;
    };
    const pairs = new Map<string, Awaited<ReturnType<typeof createPair>>>();
    for (const productNo of ['9000000050', '9000000051', '9000000052', '9000000053', '9000000054']) pairs.set(productNo, await createPair(productNo));
    await service.syncFromSupplementDashboard();
    const active = await make('9000000050', full, '8');
    const done = await make('9000000051', full, '8', { completedAt: new Date() });
    const notFull = await make('9000000052', single, '8');
    const shrunk = await make('9000000053', full, '3');
    const midSync = await make('9000000054', full, '8');
    await prisma.selfInspectionLotEntry.createMany({
      data: [active, midSync].flatMap(({ id }) => [0, 1, 2, 3, 4].map((entryIndex) => ({ sessionId: id, entryIndex }))),
    });

    // 補助表だけが増え、検査の数がまだ合っていない間に完了を押した場合
    await prisma.productionScheduleOrderSupplement.updateMany({
      where: { csvDashboardRowId: midSync.scheduleRowId! }, data: { plannedQuantity: 8 },
    });
    await expect(completeSelfInspectionSession(midSync.id)).rejects.toMatchObject({
      message: '必要件数に達していないため完了できません',
    });
    expect(await prisma.selfInspectionSession.findUniqueOrThrow({ where: { id: midSync.id } }))
      .toMatchObject({ plannedQuantity: 8, expectedEntryCount: 8, completedAt: null });
    expect(await prisma.selfInspectionSession.findUniqueOrThrow({ where: { id: active.id } }))
      .toMatchObject({ plannedQuantity: 5, expectedEntryCount: 5 });

    await service.syncFromSupplementDashboard();

    const read = (id: string) => prisma.selfInspectionSession.findUniqueOrThrow({ where: { id } });
    expect(await read(active.id)).toMatchObject({ plannedQuantity: 8, expectedEntryCount: 8, updatedAt: active.updatedAt });
    expect(await prisma.selfInspectionLotEntry.count({ where: { sessionId: active.id } })).toBe(5);
    for (const unchanged of [done, notFull, shrunk]) {
      expect(await read(unchanged.id)).toMatchObject({ plannedQuantity: 5, expectedEntryCount: 5 });
    }
    await expect(completeSelfInspectionSession(active.id)).rejects.toMatchObject({
      message: '必要件数に達していないため完了できません',
    });
  });
});
