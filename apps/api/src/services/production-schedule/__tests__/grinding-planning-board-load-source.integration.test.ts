import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { afterAll, expect, it, vi } from 'vitest';
import { ciWorkerDatabaseUrl } from '../../../test/ci-worker-database.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../constants.js';

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const original = process.env.DATABASE_URL;
afterAll(() => { process.env.DATABASE_URL = original; });

it.skipIf(!url || ['/', '/postgres', '/borrow_return', '/template1'].includes(new URL(url).pathname))(
  'matches full SQL byte for byte across shared reads, edits, filters and resource settings', async () => {
    process.env.DATABASE_URL = url;
    const { prisma: db } = await import('../../../lib/prisma.js');
    const { getGrindingPlanningBoardLoad: load } = await import('../grinding-planning-board/read-load.js');
    const summary = await import('../grinding-planning-board-load-summary.js');
    const { planningPlantScope } = await import('../grinding-planning-board/shared.js');
    const { readResourcePlantCodes } = await import('../resource-master.service.js');
    const { withScheduleSourceWhere } = await import('../grinding-planning-board/schedule-source.js');
    const { fetchMaxProductNoWinnerRowIdsForDashboard, buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners } =
      await import('../row-resolver/max-product-no-winner-materialization.js');
    const sources = await import('../grinding-planning-board/load-source.js');
    const { buildGrindingPlanningBoardRowItemId } = await import('../grinding-planning-board-projection.js');
    const { env } = await import('../../../config/env.js');
    const siteKey = 'ld-' + randomUUID().slice(0, 8);
    const scope = { csvDashboardId, siteKey };
    const today = new Date('2098-01-01T04:00:00Z');
    const data = { FSEIBAN: siteKey, FHINCD: siteKey, FSIGENCD: '761', FKOJUN: '1', ProductNo: siteKey, FSIGENSHOYORYO: '1' };
    const request = { siteKey, category: 'all' as const };
    const rowKey = buildGrindingPlanningBoardRowItemId(data);
    const rows = [data, { ...data, FSEIBAN: '', FSIGENCD: '305' }, { ...data, FSIGENCD: siteKey.toUpperCase() },
      { ...data, FSIGENCD: '762', FKOJUN: '2' }, { ...data, FSEIBAN: ` ${siteKey} ` }, { ...data, FSEIBAN: siteKey + '-b' }];
    const ids = rows.map(() => randomUUID());
    const hashes = rows.map(() => randomUUID());
    const target = { csvDashboardId, csvDashboardRowId: ids[0]! };

    const sets = db.productionScheduleSessakuPieceSet;
    const overrides = db.productionScheduleGrindingPlanningBoardOverride;
    const override = (itemKey: string, overrideResourceCd: string | null) =>
      overrides.create({ data: { ...scope, itemKey, overrideResourceCd } });
    const full = summary.readGrindingPlanningBoardLoadSummary;
    const reads = vi.spyOn(sources, 'readLoadSource');
    const query = async (expectedFull = 0) => {
      const start = reads.mock.calls.length;
      const result = await load(request);
      expect(reads.mock.calls.slice(start).filter(call => !call[2])).toHaveLength(expectedFull);
      return result;
    };
    const checked = vi.spyOn(summary, 'readGrindingPlanningBoardLoadSummary').mockImplementation(async (input, probe = false) => {
      const actual = await full(input, probe);
      if (actual && input.source) {
        const client = input.client as Prisma.TransactionClient;
        const winners = await fetchMaxProductNoWinnerRowIdsForDashboard({ prisma: client, csvDashboardId });
        const where = buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners(csvDashboardId, winners, { useCCollation: true });
        const plant = planningPlantScope((await readResourcePlantCodes(client)).sendai, input.cache?.plant);
        const reference = await full({ ...input, source: undefined, cache: undefined,
          leaderboardMaterializedBaseWhere: Prisma.sql`${withScheduleSourceWhere(where, input.excludedFseibans ?? [])} ${plant.where()}` });
        expect(JSON.stringify(actual)).toBe(JSON.stringify(reference));
      }
      return actual!;
    });
    const enabled = env.GRINDING_PLANNING_BOARD_LOAD_SOURCE_CACHE_ENABLED;
    try {
      expect(enabled).toBe(true);
      await db.csvDashboard.upsert({ where: { id: csvDashboardId }, update: {}, create: {
        id: csvDashboardId, name: siteKey, columnDefinitions: [], templateType: 'TABLE',
        templateConfig: {}, ingestMode: 'DEDUP', dedupKeyColumns: ['FSEIBAN'], enabled: true
      } });
      await db.csvDashboardRow.createMany({ data: rows.map((rowData, i) => ({
        id: ids[i], csvDashboardId, rowData, dataHash: hashes[i], occurredAt: today
      })) });
      await db.productionScheduleResourceMaster.create({ data: {
        resourceName: siteKey, resourceCd: siteKey.toUpperCase(), resourceClassCd: 'M02', resourceGroupCd: 'S-1'
      } });
      await db.productionScheduleOrderSupplement.create({ data: { ...target, productNo: siteKey, sourceCsvDashboardId: siteKey,
        resourceCd: '761', processOrder: '1', plannedQuantity: 12 } });
      await db.productionScheduleDScheduleMinutesImportRun.create({ data: {
        id: siteKey, gmailMessageId: siteKey, subject: siteKey, filename: siteKey, meetingDate: today, receivedAt: today,
        status: 'COMPLETED', kind: 'INTERNAL', warnings: [], autoRegisteredSeibans: [],
        kindMemberships: { create: { csvDashboardId, fseiban: siteKey, kind: 'INTERNAL', lastMeetingDate: today } }
      } });
      const [grinding, cutting, company] = await Promise.all([
        load({ siteKey, category: 'grinding' }), load({ siteKey, category: 'cutting' }),
        load({ siteKey, category: 'cutting', scheduleSource: 'dCompany' })
      ]);
      expect(reads).toHaveBeenCalledTimes(1);
      expect(grinding.load.some(r => r.resourceCd === '305')).toBe(true);
      expect(cutting.load).not.toEqual(company.load);
      expect((await load({ ...request, plant: 'sendai' })).load.some(r => r.resourceCd === siteKey.toUpperCase())).toBe(true);
      await load({ ...request, siteKey: siteKey + '-2', scheduleSource: 'general' });
      const initial = await query();
      await db.productionScheduleProgress.create({ data: { ...target, isCompleted: true } });
      expect(await query()).not.toEqual(initial);
      await db.productionScheduleProgress.delete({ where: { csvDashboardRowId: target.csvDashboardRowId } });
      expect(await query()).toEqual(initial);
      const set = await sets.create({ data: { csvDashboardId, fseiban: siteKey, fhincd: siteKey, fsigencd: '761',
        fkojun: '1', productNo: siteKey, pieces: { create: Array.from({ length: 12 }, (_, position) => ({
          position: position + 1, quantity: 1
        })) } }, include: { pieces: { orderBy: { position: 'asc' } } } });
      const pieceId = set.pieces[1]!.id;
      const pieces = db.productionScheduleSessakuPiece;
      const pieceQuery = async () => {
        reads.mockClear();
        const result = await query();
        expect(reads).toHaveBeenCalledTimes(1);
        const [, sql, replacement] = reads.mock.calls[0]!;
        expect(replacement?.seibans).toEqual(new Set([siteKey]));
        expect(sql.text).toContain(`BTRIM("CsvDashboardRow"."rowData"->>'FSEIBAN') = ANY(`);
        return result;
      };
      const bump = async (quantityWarning: string | null = null) => {
        await sets.update({ where: { id: set.id }, data: { version: { increment: 1 }, quantityWarning } });
        return pieceQuery();
      };
      await pieceQuery();
      // Two seibans in one change; the padded one belongs to the same trimmed seiban as the first set.
      const others = [` ${siteKey} `, siteKey + '-b'].map(fseiban => ({ csvDashboardId, fseiban, fhincd: siteKey,
        fsigencd: '761', fkojun: '1', productNo: siteKey }));
      reads.mockClear();
      await db.$transaction(others.map(key => sets.create({ data: { ...key, pieces: { create: [1, 2].map(position => ({ position, quantity: 1 })) } } })));
      await query();
      expect(reads).toHaveBeenCalledTimes(1);
      expect(reads.mock.calls[0]![2]?.seibans).toEqual(new Set([siteKey, siteKey + '-b']));
      for (const productNo of [siteKey + '-other', siteKey]) {
        await sets.update({ where: { id: set.id }, data: { productNo } });
        await pieceQuery();
      }
      for (const isCompleted of [true, false]) {
        await pieces.updateMany({ where: { pieceSetId: set.id }, data: { isCompleted, completedAt: isCompleted ? today : null } });
        await bump();
      }
      await db.productionScheduleSessakuPiece.update({ where: { id: set.pieces[0]!.id }, data: { isCompleted: true, completedAt: today } });
      await bump();
      await db.productionScheduleSessakuPieceOpSplit.create({ data: { pieceId, fromOpNo: 2, sourceResourceCd: '761' } });
      await bump();
      await db.productionScheduleExternalCompletion.create({ data: { ...target, isExternallyCompleted: true } });
      await query();
      await db.productionScheduleExternalCompletion.update({ where: { csvDashboardRowId: target.csvDashboardRowId },
        data: { isExternallyCompleted: false, loadResourceCdFromFkojunstResourceSwap: '762' } });
      let last = await query();
      // A late commit of an older transaction changes neither the count nor MAX("updatedAt").
      const { csvDashboardRowId } = target;
      for (const late of [
        () => db.$executeRaw`UPDATE "ProductionScheduleExternalCompletion" SET "loadResourceCdFromFkojunstResourceSwap" = '766' WHERE "csvDashboardRowId" = ${csvDashboardRowId}`,
        () => db.$executeRaw`UPDATE "ProductionScheduleOrderSupplement" SET "plannedQuantity" = 24 WHERE "csvDashboardRowId" = ${csvDashboardRowId}`
      ]) {
        await late();
        const next = await query();
        expect(next).not.toEqual(last);
        last = next;
      }
      reads.mockClear();
      await override(rowKey, '763');
      const inherited = await query();
      const child = await override('piece:' + pieceId, null);
      expect(await query()).not.toEqual(inherited);
      // Swap the masking key without changing the override count or the assigned resources.
      await overrides.update({ where: { id: child.id }, data: { itemKey: 'piece:absent' } });
      expect(await query()).toEqual(inherited);
      await overrides.update({ where: { id: child.id }, data: { itemKey: 'piece:' + pieceId, overrideResourceCd: '764' } });
      await override('pieceops:' + pieceId + ':2', '765');
      await query();
      await overrides.deleteMany({ where: { ...scope, itemKey: rowKey } });
      await query();
      expect(reads).not.toHaveBeenCalled();
      await bump('INVALID_PLANNED_QUANTITY');
      await bump();
      reads.mockClear();
      await db.productionScheduleGrindingPlanningBoardResourceMinutesSource.create({ data: { ...scope, resourceCd: '761', source: 'own' } });
      const minutes = await db.productionScheduleGrindingPlanningBoardResourcePartMinutes.create({ data: {
        ...scope, resourceCd: '761', fhincd: siteKey, perUnitMinutes: 2, setupMinutes: 3,
        ops: { create: [{ opNo: 1, minutes: 0.7 }, { opNo: 2, minutes: 1.3 }] }
      } });
      const before = await query();
      await db.productionScheduleGrindingPlanningBoardResourcePartOpMinutes.updateMany({
        where: { partMinutesId: minutes.id, opNo: 2 }, data: { minutes: 3.1 }
      });
      expect(await query()).not.toEqual(before);
      expect(reads).not.toHaveBeenCalled();
      await db.productionScheduleSessakuPieceOpCompletion.create({ data: { pieceId, opNo: 1 } });
      await bump();
      await pieces.delete({ where: { id: set.pieces[0]!.id } });
      await bump();

      const key = { csvDashboardId, fseiban: siteKey, fhincd: siteKey, productNo: siteKey };
      const alternate = await sets.create({ data: { ...key, fsigencd: '760', fkojun: '0',
        pieces: { create: { position: 1, quantity: 1 } } }, include: { pieces: true } });
      const later = await sets.create({ data: { ...key, fsigencd: '762', fkojun: '2', plannedQuantity: 12,
        sourcePieceSetId: set.id, pieces: { create: { position: 1, quantity: 1, sourcePieceId: pieceId } }
      }, include: { pieces: true } });
      await pieceQuery();
      for (const [sourcePieceSetId, sourcePieceId] of [
        [alternate.id, alternate.pieces[0]!.id], [null, pieceId], [null, null]
      ] as const) {
        await sets.update({ where: { id: later.id }, data: { sourcePieceSetId, version: { increment: 1 },
          pieces: { update: { where: { id: later.pieces[0]!.id }, data: { sourcePieceId } } } } });
        await pieceQuery();
      }
      await db.$transaction([
        pieces.updateMany({ where: { pieceSetId: set.id }, data: { isCompleted: true, completedAt: today } }),
        sets.update({ where: { id: set.id }, data: { version: { increment: 1 } } }),
        db.productionScheduleProgress.create({ data: { ...target, isCompleted: true } })
      ]);
      reads.mockClear();
      await query();
      expect(reads).toHaveBeenCalledTimes(1);
      expect(reads.mock.calls[0]![2]?.seibans).toEqual(new Set([siteKey, '']));
      await db.productionScheduleProgress.delete({ where: { csvDashboardRowId: target.csvDashboardRowId } });
      await query();
      await sets.delete({ where: { id: set.id } });
      await pieceQuery();
      await db.productionScheduleGrindingPlanningBoardTestBar.create({ data: {
        ...scope, resourceCd: '761', sequence: 1, partName: siteKey, alternateRank: 1, minutes: 22
      } });
      await query();
      await db.productionScheduleMissingStandardHoursProcess.create({ data: {
        ...target, fsezono: siteKey, fkojun: '2', fkoteicd: '761', statusCode: 'S', sourceUpdatedAt: today
      } });
      await query();
      const insert = async (values: Prisma.InputJsonObject[]) => {
        const records = values.map(rowData => ({
          id: randomUUID(), csvDashboardId, rowData, dataHash: randomUUID(), occurredAt: today
        }));
        ids.push(...records.map(r => r.id));
        await db.csvDashboardRow.createMany({ data: records });
        return records[0]!.id;
      };
      const candidate = { ...data, FSEIBAN: siteKey + '-candidate', FSIGENCD: '762', ProductNo: ' 42 ' };
      await insert([candidate]);
      const prior = await query();
      // Both have the same BTRIM ProductNo partition. Only the unpadded value ranks as numeric.
      const winner = await insert([{ ...candidate, ProductNo: '42', FSIGENSHOYORYO: '9' }]);
      expect(await query()).not.toEqual(prior);
      await db.csvDashboardRow.delete({ where: { id: winner } });
      expect(await query()).toEqual(prior);
      const moved = siteKey + '-moved';
      const id = await insert([
        { ...data, FSEIBAN: moved },
        { ...data, FSEIBAN: '', FSIGENCD: '761', FKOJUN: '8' },
        { ...data, FSEIBAN: null, FSIGENCD: '762', FKOJUN: '9' }
      ]);
      expect(await query()).not.toEqual(prior);
      await db.csvDashboardRow.update({ where: { id }, data: { rowData: { ...data, FSEIBAN: moved + '2' } } });
      await query();
      expect(reads.mock.calls.at(-1)![2]?.seibans).toEqual(new Set([moved, moved + '2', '']));

      await insert(Array.from({ length: 401 }, (_, i) => ({ ...data, FSEIBAN: siteKey + '-' + i })));
      await query(1);
      await db.csvDashboardRawRevision.update({ where: { csvDashboardId }, data: { revision: { increment: 1 } } });
      await query(1);

      await db.csvDashboardIngestRun.createMany({ data: ids.slice(0, 1).map(messageId => ({
        csvDashboardId, messageId, status: 'COMPLETED' as const, sourceReceivedAt: today, scheduleDayCompletedAt: today
      })) });
      const absent = await query(1);
      const seen = db.productionScheduleRowSeen;
      const dataHash = hashes[0]!;
      await seen.create({ data: { dataHash, lastSeenAt: today } });
      const present = await query();
      expect(present).not.toEqual(absent);
      await seen.delete({ where: { dataHash } });
      expect(await query()).toEqual(absent);
      await seen.create({ data: { dataHash, lastSeenAt: today } });
      expect(await query()).toEqual(present);

      // Simulate the cleanup watermark passing our snapshot, preserving existing log records.
      const [old] = await db.$queryRaw<{ xid: string }[]>`SELECT "deletedThrough"::text AS xid FROM "ProductionSchedulePlanningSourceCleanup"`;
      const [mark] = await db.$queryRaw<{ xid: string }[]>`
        INSERT INTO "ProductionSchedulePlanningSourceCleanup" ("deletedThrough") VALUES (pg_current_xact_id())
        ON CONFLICT (singleton) DO UPDATE SET "deletedThrough" = excluded."deletedThrough"
        RETURNING "deletedThrough"::text AS xid`;
      try {
        await seen.delete({ where: { dataHash } });
        expect(await query(1)).toEqual(absent);
      } finally {
        if (old) await db.$executeRaw`UPDATE "ProductionSchedulePlanningSourceCleanup" SET "deletedThrough" = ${old.xid}::xid8 WHERE "deletedThrough" = ${mark!.xid}::xid8`;
        else await db.$executeRaw`DELETE FROM "ProductionSchedulePlanningSourceCleanup" WHERE "deletedThrough" = ${mark!.xid}::xid8`;
      }
      await seen.create({ data: { dataHash, lastSeenAt: today } });
      expect(await query()).toEqual(present);
      reads.mockClear();
      env.GRINDING_PLANNING_BOARD_LOAD_SOURCE_CACHE_ENABLED = false;
      expect(await query()).toEqual(present);
      expect(reads).not.toHaveBeenCalled();

      env.GRINDING_PLANNING_BOARD_LOAD_SOURCE_CACHE_ENABLED = enabled;
      const yesterday = new Date('2098-01-01T00:00:00+09:00');
      const tomorrow = new Date('2098-01-02T00:00:00+09:00');
      const dayRows = ['stay', 'drop', 'return', 'edit', 'done'].map((name, i) => ({
        id: randomUUID(), csvDashboardId, occurredAt: today, dataHash: randomUUID(),
        rowData: { ...data, FSEIBAN: siteKey + name, ProductNo: String(i + 10) }
      }));
      hashes.push(...dayRows.map(r => r.dataHash));
      ids.push(...dayRows.map(r => r.id));
      await db.csvDashboardRow.createMany({ data: dayRows });
      await seen.createMany({ data: dayRows.map(({ dataHash }, i) => ({
        dataHash, lastSeenAt: i === 2 ? new Date(yesterday.getTime() - 1) : yesterday
      })) });
      await db.productionScheduleProgress.create({ data: { csvDashboardId, csvDashboardRowId: dayRows[4]!.id, isCompleted: true } });
      await query();
      await seen.updateMany({
        where: { dataHash: { in: [dataHash, ...[0, 2, 3].map(i => dayRows[i]!.dataHash)] } }, data: { lastSeenAt: tomorrow }
      });
      const edit = dayRows[3]!;
      await db.csvDashboardRow.update({ where: { id: edit.id }, data: { rowData: { ...edit.rowData, FSIGENSHOYORYO: '88' } } });
      await db.csvDashboardIngestRun.create({ data: {
        csvDashboardId, messageId: ids[1]!, status: 'COMPLETED', scheduleDayCompletedAt: tomorrow, sourceReceivedAt: tomorrow
      } });
      reads.mockClear();
      await query();
      expect(reads).toHaveBeenCalledOnce();
      expect(reads.mock.calls[0]![2]?.seibans).toEqual(new Set(['', ...dayRows.slice(1).map(r => r.rowData.FSEIBAN)]));

      const following = new Date('2098-01-03T00:00:00+09:00');
      await seen.updateMany({
        where: { dataHash: { in: [dataHash, dayRows[0]!.dataHash, dayRows[2]!.dataHash] } }, data: { lastSeenAt: following }
      });
      await query();
      await db.$transaction([
        db.csvDashboardIngestRun.create({ data: {
          csvDashboardId, messageId: ids[2]!, status: 'COMPLETED', scheduleDayCompletedAt: following, sourceReceivedAt: following
        } }),
        db.$executeRaw`SELECT "bump_production_schedule_raw_revision"()`
      ]);
      reads.mockClear();
      await query();
      expect(reads).toHaveBeenCalledOnce();
      expect(reads.mock.calls[0]![2]?.seibans).toEqual(new Set(['', edit.rowData.FSEIBAN]));
    } finally {
      env.GRINDING_PLANNING_BOARD_LOAD_SOURCE_CACHE_ENABLED = enabled;
      reads.mockRestore();
      checked.mockRestore();
      await db.productionScheduleRowSeen.deleteMany({ where: { dataHash: { in: hashes } } });
      await db.csvDashboardIngestRun.deleteMany({ where: { csvDashboardId, messageId: { in: ids } } });
      await db.productionScheduleMissingStandardHoursProcess.deleteMany({ where: target });
      await db.productionScheduleGrindingPlanningBoardTestBar.deleteMany({ where: scope });
      await db.productionScheduleGrindingPlanningBoardResourcePartMinutes.deleteMany({ where: scope });
      await db.productionScheduleGrindingPlanningBoardResourceMinutesSource.deleteMany({ where: scope });
      await overrides.deleteMany({ where: scope });
      await sets.deleteMany({ where: { csvDashboardId, fseiban: { contains: siteKey } } });
      await db.productionScheduleDScheduleMinutesKindMembership.deleteMany({ where: { lastSourceRunId: siteKey } });
      await db.productionScheduleDScheduleMinutesImportRun.deleteMany({ where: { id: siteKey } });
      await db.productionScheduleResourceMaster.deleteMany({ where: { resourceName: siteKey } });
      await db.csvDashboardRow.deleteMany({ where: { id: { in: ids } } });
    }
  });
