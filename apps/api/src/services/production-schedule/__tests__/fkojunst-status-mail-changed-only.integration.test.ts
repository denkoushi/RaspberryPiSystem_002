import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { createPrismaClient } from '../../../lib/prisma-client.js';
import {
  PRODUCTION_SCHEDULE_DASHBOARD_ID as dashboardId,
  PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID as mailDashboardId,
} from '../constants.js';
import {
  dedupeFkojunstMailRowsByLatest,
  replaceFkojunstMailProjections,
  runFkojunstMailReplacementTransaction,
  toFkojunstMailNormalizedRow,
} from '../fkojunst-status-mail-sync.pipeline.js';
import { readLeaderboardShellSnapshotGenerationToken } from '../leaderboard/leaderboard-shell-snapshot-generation.js';
import type { FkojunstMailNormalizedRow } from '../fkojunst-mail-row.types.js';

const { url, hasDedicatedDatabase } = await vi.hoisted(async () => {
  // Hoisted above the imports, so load the shared CI worker DB rule here.
  const { ciWorkerDatabaseUrl } = await import('../../../test/ci-worker-database.js');
  const url = process.env.TEST_DATABASE_URL ?? ciWorkerDatabaseUrl();
  const hasDedicatedDatabase = Boolean(url) && !['/borrow_return', '/postgres', '/template1'].includes(new URL(url!).pathname);
  return { url, hasDedicatedDatabase };
});
const describeDatabase = hasDedicatedDatabase ? describe : describe.skip;
const client = hasDedicatedDatabase ? createPrismaClient(url) : undefined;

type Tx = Prisma.TransactionClient;
type Rows = FkojunstMailNormalizedRow[];
type Fixture = {
  tx: Tx;
  /** 製番と製造オーダが一意な日程の行を足す。名前がそのまま製番の末尾になる。 */
  addProduct: (name: string, resourceCd?: string) => Promise<string>;
  mail: (name: string, statusCode: string, resourceCd?: string, day?: string) => FkojunstMailNormalizedRow;
  seiban: (name: string) => string;
};

// Roll back everything so the shared per-worker database keeps no fixture rows.
async function fixture(run: (f: Fixture) => Promise<void>) {
  const rollback = new Error('rollback mail changed-only fixture');
  try {
    await client!.$transaction(async (tx) => {
      for (const id of [dashboardId, mailDashboardId]) {
        await tx.csvDashboard.upsert({ where: { id }, create: { id, name: `mail-changed-only-${id}`, columnDefinitions: [], templateConfig: {} }, update: {} });
      }
      // ほかの試験が残した行も1通目で「消えた行」として記録されるので、空から始める。
      await tx.productionScheduleFkojunstMailStatus.deleteMany({ where: { sourceCsvDashboardId: mailDashboardId } });
      const prefix = randomUUID().slice(-12);
      const seiban = (name: string) => `${prefix}-${name}`;
      const addProduct = async (name: string, resourceCd = '021') => (await tx.csvDashboardRow.create({ data: {
        csvDashboardId: dashboardId, occurredAt: new Date(), dataHash: seiban(name),
        rowData: { FSEIBAN: seiban(name), FHINCD: 'P', FSIGENCD: resourceCd, FKOJUN: '10', ProductNo: seiban(name) },
      } })).id;
      const mail = (name: string, statusCode: string, resourceCd = '021', day = '01') =>
        toFkojunstMailNormalizedRow(`${seiban(name)}-${resourceCd}-${day}`, {
          FSEZONO: seiban(name), FKOJUN: '10', FKOTEICD: resourceCd, FKOJUNST: statusCode, FUPDTEDT: `2026-11-${day}T00:00:00Z`,
        }).row!;
      await run({ tx, addProduct, mail, seiban });
      throw rollback;
    }, { timeout: 60_000 });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

const sync = (tx: Tx, rows: Rows, scheduleProducts?: ReadonlySet<string>) =>
  runFkojunstMailReplacementTransaction(
    { $transaction: (fn: (arg: Tx) => unknown) => fn(tx) } as unknown as PrismaClient,
    { scanned: rows.length, dedupedRows: rows, skippedInvalidStatus: 0, skippedUnparseableDate: 0, scheduleProducts },
  );

/** 2つの表の、id・createdAt・updatedAt を除く全部の列。 */
async function dump(tx: Tx) {
  const statuses = await tx.productionScheduleFkojunstMailStatus.findMany({
    where: { sourceCsvDashboardId: mailDashboardId }, orderBy: { csvDashboardRowId: 'asc' },
  });
  return {
    statuses: statuses.map(({ id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...row }) => row),
    evidence: await tx.productionScheduleFkojunstResourceSwapEvidence.findMany({
      where: { sourceCsvDashboardId: mailDashboardId },
      orderBy: [{ productNo: 'asc' }, { fkojun: 'asc' }, { resourceCd: 'asc' }],
    }),
  };
}

/** 全部を消してから書いた場合の中身。 */
async function dumpFullRewrite(tx: Tx, rows: Rows) {
  await replaceFkojunstMailProjections(tx, []);
  await replaceFkojunstMailProjections(tx, rows);
  return dump(tx);
}

/** 1通の取り込みで増えた、工程状態の「変わった製番」の記録。同じ取引では xid がまとまるので先に消す。 */
async function recordedSeibans(tx: Tx, work: () => Promise<unknown>) {
  await tx.$executeRaw`DELETE FROM "ProductionSchedulePlanningSourceChange"`;
  await work();
  const records = await tx.$queryRaw<{ fseiban: string }[]>`
    SELECT fseiban FROM "ProductionSchedulePlanningSourceChange"
    WHERE source = 'ProductionScheduleFkojunstMailStatus' ORDER BY fseiban`;
  return records.map(({ fseiban }) => fseiban);
}

describeDatabase('状態メールの取り込みは変わった行だけを書く', () => {
  afterAll(async () => { await client?.$disconnect(); });

  it('全部の入れ直しと同じ中身になり、消えた行は2つの表から消える', async () => {
    await fixture(async ({ tx, addProduct, mail, seiban }) => {
      for (const name of ['keep', 'change', 'remove', 'add']) await addProduct(name);
      // 資源 021 以外は日程に無いので、付け替えの証拠になる。
      const keep = [mail('keep', 'S'), mail('keep', 'P', '301')];
      await sync(tx, [...keep, mail('change', 'S'), mail('change', 'P', '301'), mail('remove', 'R'), mail('remove', 'R', '301')]);
      const next = [...keep, mail('change', 'C', '021', '02'), mail('change', 'C', '301', '02'), mail('add', 'P'), mail('add', 'S', '301')];

      expect(await sync(tx, next)).toMatchObject({ matched: 3, unmatched: 3, upserted: 2, pruned: 2 });
      const changedOnly = await dump(tx);
      expect(changedOnly).toEqual(await dumpFullRewrite(tx, next));
      expect(changedOnly.statuses.map((row) => row.fsezono).sort()).toEqual(['add', 'change', 'keep'].map(seiban));
      expect(changedOnly.evidence.map((row) => row.productNo)).toEqual(['add', 'change', 'keep'].map(seiban));
    });
  });

  it('変わった製番だけを記録し、同じ内容の2通目は何も書かない', async () => {
    await fixture(async ({ tx, addProduct, mail, seiban }) => {
      for (const name of ['a', 'b']) await addProduct(name);
      const rows = [mail('a', 'S'), mail('b', 'S'), mail('b', 'P', '301')];
      expect(await recordedSeibans(tx, () => sync(tx, rows))).toEqual(['a', 'b'].map(seiban));

      expect(await recordedSeibans(tx, async () => {
        expect(await sync(tx, rows)).toMatchObject({ matched: 2, upserted: 0, pruned: 0 });
      })).toEqual([]);

      expect(await recordedSeibans(tx, () => sync(tx, [mail('a', 'R', '021', '02'), rows[1], rows[2]]))).toEqual([seiban('a')]);
    });
  });

  it('途中で日程に増えた製品を2回目に書いても、全部の入れ直しと同じになる', async () => {
    await fixture(async ({ tx, addProduct, mail, seiban }) => {
      await addProduct('known');
      const known = [mail('known', 'S')];
      await sync(tx, known);
      const late = [mail('late', 'P'), mail('late', 'P', '301')];
      for (const [ordinal, row] of late.entries()) {
        await tx.csvDashboardRow.create({ data: {
          csvDashboardId: mailDashboardId, occurredAt: new Date(), sourceRowOrdinal: ordinal, dataHash: row.sourceRowId,
          rowData: { FSEZONO: row.fsezono, FKOJUN: row.fkojun, FKOTEICD: row.fkoteicd, FKOJUNST: row.statusCode, FUPDTEDT: '2026-11-01T00:00:00Z' },
        } });
      }
      // 1回目の書き込みの最中に、日程へ製品が増える。
      const model = tx.productionScheduleMissingStandardHoursProcess;
      let writes = 0;
      const racing = new Proxy(tx, {
        get: (target, key) => key === 'productionScheduleMissingStandardHoursProcess'
          ? new Proxy(model, {
            get: (inner, method) => method === 'findMany'
              ? async (args: Parameters<typeof model.findMany>[0]) => {
                if (writes++ === 0) await addProduct('late');
                return inner.findMany(args);
              }
              : Reflect.get(inner, method),
          })
          : Reflect.get(target, key),
      });
      const result = await sync(racing, known, new Set([seiban('known')]));

      expect(writes).toBe(2);
      expect(result).toMatchObject({ matched: 2, upserted: 1, pruned: 0 });
      const changedOnly = await dump(tx);
      expect(changedOnly.statuses.map((row) => row.fsezono)).toContain(seiban('late'));
      expect(changedOnly).toEqual(await dumpFullRewrite(tx, dedupeFkojunstMailRowsByLatest([...known, ...late])));
    });
  });

  it('標準工数の無い工程は、メールで現れたら記録し、状態が変われば直し、無くなれば消す', async () => {
    await fixture(async ({ tx, addProduct, mail, seiban }) => {
      const names = ['change', 'keep', 'remove'];
      for (const name of names) await addProduct(name);
      // 日程にあるのは工程 10 だけなので、工程 20 は標準工数が未入力の工程になる。
      const missing = (...args: Parameters<Fixture['mail']>) => ({ ...mail(...args), fkojun: '20' });
      const recorded = async () => (await tx.productionScheduleMissingStandardHoursProcess.findMany({
        where: { csvDashboardId: dashboardId, fsezono: { in: names.map(seiban) } }, orderBy: { fsezono: 'asc' },
      })).map((row) => [row.fsezono, row.fkojun, row.statusCode]);

      await sync(tx, [mail('keep', 'S'), missing('change', 'S'), missing('keep', 'S'), missing('remove', 'R')]);
      expect(await recorded()).toEqual([[seiban('change'), '20', 'S'], [seiban('keep'), '20', 'S'], [seiban('remove'), '20', 'R']]);
      await sync(tx, [mail('keep', 'S'), missing('change', 'R', '021', '02'), missing('keep', 'S')]);
      expect(await recorded()).toEqual([[seiban('change'), '20', 'R'], [seiban('keep'), '20', 'S']]);
    });
  });

  it('順位表の控えの版は、行の足し・消し・状態の変更で変わり、同じ内容では変わらない', async () => {
    await fixture(async ({ tx, addProduct, mail }) => {
      for (const name of ['a', 'b']) await addProduct(name);
      await tx.$executeRaw`INSERT INTO "CsvDashboardRawRevision" ("csvDashboardId", "revision")
        VALUES (${dashboardId}, 1) ON CONFLICT DO NOTHING`;
      const version = () => readLeaderboardShellSnapshotGenerationToken({ client: tx, fkojunstStatusMailRowsRevision: 'fixed' });
      const versionChanges = async (rows: Rows) => {
        const before = await version();
        await sync(tx, rows);
        return await version() !== before;
      };
      const setUpdatedAt = (updatedAt: string) => tx.productionScheduleFkojunstMailStatus.updateMany({
        where: { sourceCsvDashboardId: mailDashboardId }, data: { updatedAt: new Date(updatedAt) },
      });
      await sync(tx, [mail('b', 'S')]);
      expect(await versionChanges([mail('a', 'S'), mail('b', 'S')])).toBe(true);
      // 消えるだけの回: 残る行の更新時刻が最大のままなので、件数でしか気づけない。
      await setUpdatedAt('2099-01-01T00:00:00Z');
      expect(await versionChanges([mail('b', 'S')])).toBe(true);
      // 状態だけが変わる回: 件数は同じで、更新時刻で気づく。
      await setUpdatedAt('2000-01-01T00:00:00Z');
      expect(await versionChanges([mail('b', 'C', '021', '02')])).toBe(true);
      expect(await versionChanges([mail('b', 'C', '021', '02')])).toBe(false);
    });
  });
});
