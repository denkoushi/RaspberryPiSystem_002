import type { Prisma } from '@prisma/client';
import { expect, it, vi } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import {
  PRODUCTION_SCHEDULE_DASHBOARD_ID as dashboard,
  PRODUCTION_SCHEDULE_SEIBAN_MACHINE_NAME_SUPPLEMENT_DASHBOARD_ID as machine
} from '../constants.js';
import { ProductionScheduleCleanupService } from '../retention/production-schedule-cleanup.service.js';

type Tx = Prisma.TransactionClient;
const log = '"ProductionSchedulePlanningSourceChange"';
const seen = 'ProductionScheduleRowSeen';
const part = 'ProductionSchedulePartProcessingType';
const csv = 'CsvDashboardRow';
const mail = 'ProductionScheduleFkojunstMailStatus';
const rollback = new Error('rollback fixtures');

async function isolated(run: (tx: Tx) => Promise<void>) {
  await expect(prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`INSERT INTO "CsvDashboard"
      (id,name,"columnDefinitions","templateConfig","updatedAt")
      VALUES ('${dashboard}','test','[]','{}',now()),('psc-other','other','[]','{}',now())
      ON CONFLICT DO NOTHING`);
    await run(tx);
    throw rollback;
  })).rejects.toBe(rollback);
}

// SQL fragments below are fixed test fixtures only. Both rows normalize to the same key.
const id = "('psc-' || i)";
const seiban = "CASE WHEN i = 1 THEN ' PSC-A ' ELSE 'PSC-A' END";
const main = `'${dashboard}'`;
const fixtures = [
  [csv, 'id,"csvDashboardId","dataHash","occurredAt","rowData"',
    `${id},${main},${id},now(),jsonb_build_object('FSEIBAN',${seiban})`],
  ['ProductionScheduleSeibanDueDate', 'id,"csvDashboardId",fseiban,"dueDate"', `${id},${main},${seiban},current_date`],
  ['ProductionScheduleSeibanProcessingDueDate', 'id,"csvDashboardId",fseiban,"processingType","dueDate"',
    `${id},${main},${seiban},'A',current_date`],
  ['ProductionScheduleDScheduleMinutes',
    'id,"csvDashboardId",fseiban,"excelChangedAt","outsourceMarks","surfaceSendOutDates","sourceRunId","sourceRow"',
    `${id},${main},${seiban},now(),'{}','[]','psc-run',i`],
  ['ProductionScheduleSeibanMachineNameSupplement', 'id,"sourceCsvDashboardId",fseiban,"machineName"',
    `${id},'${machine}',${seiban},'M'`],
  ['ProductionScheduleProgress', '"csvDashboardRowId","csvDashboardId"', `${id},${main}`],
  ['ProductionScheduleExternalCompletion', '"csvDashboardRowId","csvDashboardId"', `${id},${main}`],
  ['ProductionScheduleRowNote', 'id,"csvDashboardId","csvDashboardRowId",note', `${id},${main},${id},'note'`],
  ['ProductionScheduleOrderSupplement',
    'id,"csvDashboardId","csvDashboardRowId","sourceCsvDashboardId","productNo","resourceCd","processOrder"',
    `${id},${main},${id},'src',${id},'R','1'`],
  [mail, 'id,"csvDashboardId","csvDashboardRowId","sourceCsvDashboardId",fkojun,fkoteicd,fsezono,"statusCode","sourceUpdatedAt"',
    `${id},${main},${id},'src','1','R',${id},'C',now()`],
  [seen, '"dataHash","lastSeenAt"', `${id},timestamp '2026-01-01 14:59' - (i-1)*interval '1 day'`],
  [part, 'id,"csvDashboardId",fhincd,"processingType"', `${id},${main},${id},'A'`]
];

function insert(table: string, end = 2, start = 1) {
  const [, columns, values] = fixtures.find(([name]) => name === table)!;
  return `INSERT INTO "${table}" (${columns},"updatedAt")
    SELECT ${values}, timestamp '2026-01-01' FROM generate_series(${start},${end}) i`;
}

async function clear(tx: Tx) {
  await tx.$executeRawUnsafe(`DELETE FROM ${log} WHERE xid=pg_current_xact_id()`);
}

async function changes(tx: Tx) {
  return tx.$queryRawUnsafe<{source: string; fseiban: string; previous: string | null}[]>(
    `SELECT source,fseiban,"previousSeenAt"::text AS previous FROM ${log}
     WHERE xid=pg_current_xact_id() ORDER BY source,fseiban`);
}

const change = (source: string, fseiban = 'PSC-A', previous: string | null = null) => ({ source, fseiban, previous });

it.each(fixtures.map(([name]) => name))('%s records distinct inserts, updates and deletes, ignoring no-ops', (table) =>
  isolated(async (tx) => {
    if (table !== csv) await tx.$executeRawUnsafe(insert(csv));
    if (table === 'ProductionScheduleDScheduleMinutes') {
      await tx.$executeRawUnsafe(`INSERT INTO "ProductionScheduleDScheduleMinutesImportRun"
        (id,"gmailMessageId",subject,filename,"meetingDate","receivedAt",status,warnings,"autoRegisteredSeibans")
        VALUES ('psc-run','psc-run','test','test',current_date,now(),'COMPLETED','[]','[]')`);
    }
    await clear(tx);
    const key = table === part ? '' : 'PSC-A';
    const pk = table === seen ? 'dataHash' : ['ProductionScheduleProgress','ProductionScheduleExternalCompletion'].includes(table)
      ? 'csvDashboardRowId' : 'id';
    const target = `WHERE "${pk}" IN ('psc-1','psc-2')`;
    if (table !== seen) {
      await tx.$executeRawUnsafe(insert(table).replace(main, "'psc-other'").replace(machine, 'psc-other'));
      expect(await changes(tx)).toEqual([]);
      await tx.$executeRawUnsafe(`DELETE FROM "${table}" ${target}`);
      expect(await changes(tx)).toEqual([]);
    }
    await tx.$executeRawUnsafe(insert(table));
    expect(await changes(tx)).toEqual([change(table, key)]);
    await clear(tx);
    await tx.$executeRawUnsafe(`UPDATE "${table}" SET "updatedAt"="updatedAt" ${target}`);
    if (table === 'ProductionScheduleOrderSupplement') {
      await tx.$executeRawUnsafe(`UPDATE "${table}" SET "lastSeenAt"="lastSeenAt"+interval '1 day' ${target}`);
    }
    expect(await changes(tx)).toEqual([]);
    const field = table === seen ? 'lastSeenAt' : 'updatedAt';
    await tx.$executeRawUnsafe(`UPDATE "${table}" SET "${field}"="${field}"+interval '1 day' ${target}`);
    expect(await changes(tx)).toEqual([change(table, key, table === seen ? '2025-12-31 14:59:00' : null)]);
    await clear(tx);
    await tx.$executeRawUnsafe(`DELETE FROM "${table}" ${target}`);
    expect(await changes(tx)).toEqual([change(table, key)]);
  }));

it('keeps both trimmed keys and only one record across statements', () => isolated(async (tx) => {
  await tx.$executeRawUnsafe(insert(csv));
  await clear(tx);
  await tx.$executeRawUnsafe(`UPDATE "CsvDashboardRow" SET "rowData"='{"FSEIBAN":" PSC-B "}' WHERE id='psc-1'`);
  await tx.$executeRawUnsafe(`UPDATE "CsvDashboardRow" SET "updatedAt"=now() WHERE id='psc-1'`);
  expect(await changes(tx)).toEqual([change(csv), change(csv, 'PSC-B')]);
}));

it('uses JST days, skips unmatched hashes and merges first receipts with returns in an upsert', () => isolated(async (tx) => {
  await tx.$executeRawUnsafe(insert(csv, 3));
  await tx.$executeRawUnsafe(insert(seen));
  await clear(tx);
  await tx.$executeRawUnsafe(insert(seen, 4, 4));
  await tx.$executeRawUnsafe(`UPDATE "${seen}" SET "lastSeenAt"='2026-01-01 00:00' WHERE "dataHash"='psc-1'`);
  expect(await changes(tx)).toEqual([]);
  await tx.$executeRawUnsafe(`UPDATE "${seen}" SET "lastSeenAt"='2026-01-01 15:00' WHERE "dataHash"='psc-1'`);
  expect(await changes(tx)).toEqual([change(seen, 'PSC-A', '2026-01-01 00:00:00')]);
  await tx.$executeRawUnsafe(`UPDATE "${seen}" SET "lastSeenAt"='2026-01-01 15:00' WHERE "dataHash"='psc-2'`);
  expect(await changes(tx)).toEqual([change(seen, 'PSC-A', '2025-12-31 14:59:00')]);
  await tx.$executeRawUnsafe(`${insert(seen, 3)} ON CONFLICT ("dataHash") DO UPDATE SET "lastSeenAt"='2026-01-02 15:00'`);
  await tx.$executeRawUnsafe(`UPDATE "${seen}" SET "lastSeenAt"='2026-01-03 15:00' WHERE "dataHash"='psc-1'`);
  expect(await changes(tx)).toEqual([change(seen)]);
}));

it('records TRUNCATE even without affected rows', () => isolated(async (tx) => {
  await tx.$executeRawUnsafe('TRUNCATE "ProductionScheduleRowNote"');
  expect(await changes(tx)).toEqual([change('ProductionScheduleRowNote', '')]);
}));

it('rolls back the source and its log together', async () => {
  let xid = '';
  await isolated(async (tx) => {
    await tx.$executeRawUnsafe(insert(csv));
    expect(await changes(tx)).toEqual([change(csv)]);
    [{ xid }] = await tx.$queryRaw<{xid:string}[]>`SELECT pg_current_xact_id()::text AS xid`;
  });
  expect(await prisma.$queryRaw`SELECT 1 FROM "ProductionSchedulePlanningSourceChange" WHERE xid=${xid}::xid8`).toEqual([]);
});

it('retains the 24h boundary and advances the cleanup watermark monotonically', () => isolated(async (tx) => {
  const service = new ProductionScheduleCleanupService();
  const now = new Date('2026-01-03T00:00Z');
  const mark = () => tx.$queryRaw`SELECT "deletedThrough"::text AS xid FROM "ProductionSchedulePlanningSourceCleanup"`;
  await tx.$executeRawUnsafe('DELETE FROM "ProductionSchedulePlanningSourceCleanup"');
  await tx.$executeRawUnsafe(`DELETE FROM ${log}`);
  await tx.$executeRawUnsafe(`INSERT INTO ${log} (xid,source,fseiban,"recordedAt") VALUES
    ('101','test','A','2026-01-01 00:00:00+00'),('103','test','B','2026-01-01 00:00:00+00'),('104','test','C','2026-01-02 00:00:00+00')`);
  await service.deleteExpiredPlanningChanges(now, tx);
  expect(await mark()).toEqual([{ xid: '103' }]);
  expect(await tx.$queryRawUnsafe(`SELECT fseiban FROM ${log}`)).toEqual([{ fseiban: 'C' }]);
  await tx.$executeRawUnsafe(`INSERT INTO ${log} (xid,source,fseiban,"recordedAt") VALUES ('102','test','D','2026-01-01 00:00:00+00')`);
  await service.deleteExpiredPlanningChanges(now, tx);
  expect(await mark()).toEqual([{ xid: '103' }]);
}));

// Dedicated DB only. Trigger switches and all fixture writes roll back with the transaction.
if (process.env.MEASURE_PLANNING_CHANGES === '1') {
  it('measures statement time with and without the source triggers', async () => {
    for (const enabled of [false, true]) {
      await isolated(async (tx) => {
        if (!enabled) {
          for (const [table, op] of [[csv, 'update'], [csv, 'insert'], [csv, 'delete'], [seen, 'update'], [mail, 'insert']]) {
            await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER planning_source_${op}`);
          }
        }
        await tx.$executeRawUnsafe(insert(csv, 1000).replace(seiban, id));
        await tx.$executeRawUnsafe(insert(seen, 1000));
        await clear(tx);
        const cases = [
          ['rewrite', 100, `UPDATE "CsvDashboardRow" SET "rowData"="rowData" || '{"ProductNo":"2"}'
            WHERE id IN (SELECT ${id} FROM generate_series(1,100) i)`],
          ['seen', 1000, `UPDATE "${seen}" SET "lastSeenAt"='2026-01-03'
            WHERE "dataHash" IN (SELECT ${id} FROM generate_series(1,1000) i)`],
          ['mail', 100, insert(mail, 100)],
          ['insert', 100, insert(csv, 1100, 1001).replace(seiban, id)],
          ['delete', 100, `DELETE FROM "CsvDashboardRow" WHERE id IN (SELECT ${id} FROM generate_series(1001,1100) i)`]
        ] as const;
        for (const [operation, count, sql] of cases) {
          await clear(tx);
          const start = performance.now();
          const affected = await tx.$executeRawUnsafe(sql);
          const ms = performance.now() - start;
          expect(affected).toBe(count);
          expect(await changes(tx)).toHaveLength(enabled ? count : 0);
          console.log({ enabled, operation, count, ms });
        }
      });
    }
  });
}

async function sourceReader(tx: Tx) {
  const { clearPlanningSourcesForTests, preparePlanningSource } = await import('../grinding-planning-board/planning-source-cache.js');
  const { readSourceSnapshot } = await import('../grinding-planning-board/planning-source-delta.js');
  const { readPlanningSnapshotGenerationDetails } = await import('../grinding-planning-board/state.js');
  const source = await import('../grinding-planning-board/planning-source.js');
  const siteKey = 'psc-recovery';
  let readOrder = 0;
  clearPlanningSourcesForTests();
  return {
    clear: clearPlanningSourcesForTests,
    async read(order: string[], expected: string[], partial = false) {
      const snapshot = await readSourceSnapshot(tx);
      const { components } = await readPlanningSnapshotGenerationDetails(siteKey, undefined, tx);
      const spy = vi.spyOn(source, 'readPlanningSource');
      try {
        const prepared = await preparePlanningSource({ client: tx, siteKey, category: 'grinding', order,
          selected: order, snapshot, generation: components, readOrder: ++readOrder });
        expect(spy.mock.calls.map(([p]) => [p.fseibans, p.scopedWinners])).toEqual([[expected, partial]]);
        prepared.retain();
      } finally { spy.mockRestore(); }
    }
  };
}

it('falls back for restored future xids and resumes after clearing both restored tables', () => isolated(async tx => {
  const { readSourceDelta, readSourceSnapshot } = await import('../grinding-planning-board/planning-source-delta.js');
  await tx.$executeRaw`DELETE FROM "ProductionSchedulePlanningSourceChange"`;
  await tx.$executeRaw`DELETE FROM "ProductionSchedulePlanningSourceCleanup"`;
  const snapshot = await readSourceSnapshot(tx);
  const reader = await sourceReader(tx);
  const order = ['A', 'B'];
  await reader.read(order, order);
  await tx.$executeRaw`INSERT INTO "ProductionSchedulePlanningSourceChange" (xid, source, fseiban)
    VALUES ('9000000000000', 'CsvDashboardRow', 'A')`;
  expect(await readSourceDelta(tx, snapshot, 'none')).toBeUndefined();
  await reader.read(order, order);
  await tx.$executeRaw`INSERT INTO "ProductionSchedulePlanningSourceCleanup" ("deletedThrough") VALUES ('9000000000001')`;
  await tx.$executeRaw`DELETE FROM "ProductionSchedulePlanningSourceChange"`;
  expect(await readSourceDelta(tx, snapshot, 'none')).toBeUndefined();
  await reader.read(order, order);
  await tx.$executeRaw`DELETE FROM "ProductionSchedulePlanningSourceCleanup"`;
  reader.clear();
  const restarted = await readSourceSnapshot(tx);
  expect((await readSourceDelta(tx, restarted, 'none'))?.changed.size).toBe(0);
  await reader.read(order, order);
  await reader.read([...order, 'C'], ['C'], true);
  reader.clear();
}));

it('rejects a snapshot spanning cleanup even when the highest deleted xid was visible', async () => {
  const { readSourceDelta, readSourceSnapshot } = await import('../grinding-planning-board/planning-source-delta.js');
  await prisma.$transaction(async long => {
    await long.$queryRaw`SELECT pg_current_xact_id()::text`;
    const [later] = await prisma.$queryRaw<{ xid: string }[]>`SELECT pg_current_xact_id()::text AS xid`;
    const snapshot = await readSourceSnapshot(prisma);
    await isolated(async tx => {
      await tx.$executeRaw`INSERT INTO "ProductionSchedulePlanningSourceChange" (xid, source, fseiban, "recordedAt")
        VALUES (${later!.xid}::xid8, 'test', 'B', now() - interval '2 days')`;
      expect((await readSourceDelta(tx, snapshot, 'none'))?.changed.size).toBe(0);
      const reader = await sourceReader(tx);
      const order = ['A', 'B'];
      await reader.read(order, order);
      await new ProductionScheduleCleanupService().deleteExpiredPlanningChanges(new Date(), tx);
      expect(await readSourceDelta(tx, snapshot, 'none')).toBeUndefined();
      await reader.read(order, order);
      reader.clear();
    });
  });
});

const override = 'ProductionScheduleGrindingPlanningBoardOverride';
const pieceSet = 'ProductionScheduleSessakuPieceSet';
const piece = 'ProductionScheduleSessakuPiece';
const completion = 'ProductionScheduleSessakuPieceOpCompletion';
const split = 'ProductionScheduleSessakuPieceOpSplit';
const assignment = 'ProductionScheduleOrderAssignment';

function rowKey(parts: string[]) {
  return 'row:' + Buffer.from(JSON.stringify(parts)).toString('base64url');
}

const rowA = rowKey(['PSC-A', 'H', 'R', '1']);
const rowB = rowKey(['PSC-B', 'H', 'R', '1', 'P']);
const setColumns = 'id,"csvDashboardId",fseiban,fhincd,fsigencd,fkojun,"productNo","updatedAt"';
const pieceColumns = 'id,"pieceSetId",position,quantity,"updatedAt"';
const overrideColumns = 'id,"csvDashboardId","siteKey","itemKey","updatedAt"';

async function saveParents(tx: Tx) {
  await tx.$executeRawUnsafe(`INSERT INTO "${pieceSet}" (${setColumns}) VALUES
    ('psc-set-a',${main},' PSC-A ','H','R','1','P',now()),
    ('psc-set-b',${main},'PSC-B','H','R','1','P',now())`);
  await tx.$executeRawUnsafe(`INSERT INTO "${piece}" (${pieceColumns}) VALUES
    ('psc-piece-a','psc-set-a',1,1,now()),('psc-piece-b','psc-set-b',1,1,now())`);
}

const saveCases: [string, string, string, string][] = [
  [override, overrideColumns, `'psc-save',${main},'psc','${rowA}',now()`, `"itemKey"='${rowB}'`],
  [pieceSet, setColumns, `'psc-save',${main},'PSC-A','H','R','1','Q',now()`, "fseiban='PSC-B'"],
  [piece, pieceColumns, "'psc-save','psc-set-a',2,1,now()", `"pieceSetId"='psc-set-b'`],
  [completion, 'id,"pieceId","opNo"', "'psc-save','psc-piece-a',1", `"pieceId"='psc-piece-b'`],
  [split, 'id,"pieceId","fromOpNo","sourceResourceCd"', "'psc-save','psc-piece-a',2,'R'", `"pieceId"='psc-piece-b'`],
  [assignment, 'id,"csvDashboardId","csvDashboardRowId",location,"siteKey","resourceCd","orderNumber","updatedAt"',
    `'psc-save',${main},'psc-1','psc','psc','R',1,now()`, `"csvDashboardRowId"='psc-2'`]
];

it.each(saveCases)('%s records both sides of a move and skips unchanged rows', (table, columns, values, move) =>
  isolated(async tx => {
    if (table === assignment) {
      await tx.$executeRawUnsafe(insert(csv));
      await tx.$executeRawUnsafe(`UPDATE "${csv}" SET "rowData"='{"FSEIBAN":"PSC-B"}' WHERE id='psc-2'`);
    }
    if (table === piece || table === completion || table === split) await saveParents(tx);
    await clear(tx);
    const target = "WHERE id='psc-save'";
    await tx.$executeRawUnsafe(`INSERT INTO "${table}" (${columns}) VALUES (${values})`);
    expect(await changes(tx)).toEqual([change(table)]);
    await clear(tx);
    await tx.$executeRawUnsafe(`UPDATE "${table}" SET id=id ${target}`);
    expect(await changes(tx)).toEqual([]);
    await tx.$executeRawUnsafe(`UPDATE "${table}" SET ${move} ${target}`);
    expect(await changes(tx)).toEqual([change(table), change(table, 'PSC-B')]);
    await clear(tx);
    await tx.$executeRawUnsafe(`DELETE FROM "${table}" ${target}`);
    expect(await changes(tx)).toEqual([change(table, 'PSC-B')]);
  }));

it('records the parent seiban when its pieces cascade away', () => isolated(async tx => {
  await saveParents(tx);
  await clear(tx);
  await tx.$executeRawUnsafe(`DELETE FROM "${pieceSet}" WHERE id='psc-set-a'`);
  expect(await tx.productionScheduleSessakuPiece.findUnique({ where: { id: 'psc-piece-a' } })).toBeNull();
  expect(await changes(tx)).toEqual([change(pieceSet)]);
}));

it('resolves piece and operation overrides once per seiban and falls back for broken row keys', () => isolated(async tx => {
  await saveParents(tx);
  await clear(tx);
  await tx.$executeRawUnsafe(`INSERT INTO "${override}" (${overrideColumns}) VALUES
    ('psc-o1',${main},'psc','piece:psc-piece-a',now()),
    ('psc-o2',${main},'psc','pieceops:psc-piece-b:2',now()),
    ('psc-o3',${main},'psc','pieceops:psc-piece-b:3',now()),
    ('psc-o4',${main},'psc','piece:missing',now())`);
  expect(await changes(tx)).toEqual([change(override), change(override, 'PSC-B')]);
  await tx.$executeRawUnsafe(`INSERT INTO "${override}" (${overrideColumns}) VALUES
    ('psc-o5',${main},'psc','row:!',now())`);
  expect(await changes(tx)).toEqual([change(override, ''), change(override), change(override, 'PSC-B')]);
}));
