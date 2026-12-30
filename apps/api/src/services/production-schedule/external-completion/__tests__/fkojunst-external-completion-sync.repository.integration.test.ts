import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { createPrismaClient } from '../../../../lib/prisma-client.js';
import {
  PRODUCTION_SCHEDULE_DASHBOARD_ID as dashboardId,
  PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID as mailDashboardId,
} from '../../constants.js';
import { acquireFkojunstStatusMailCriticalTransactionLock } from '../../fkojunst-status-mail-critical-lock.js';
import { dedupeFkojunstMailRowsByLatest, replaceFkojunstMailProjections, toFkojunstMailNormalizedRow } from '../../fkojunst-status-mail-sync.pipeline.js';
import { replaceAllWinnerExternalCompletionStatesFromMailSync } from '../fkojunst-external-completion-sync.repository.js';

const { url, hasDedicatedDatabase } = await vi.hoisted(async () => {
  // Hoisted above the imports, so load the shared CI worker DB rule here.
  const { ciWorkerDatabaseUrl } = await import('../../../../test/ci-worker-database.js');
  const url = process.env.TEST_DATABASE_URL ?? ciWorkerDatabaseUrl();
  const hasDedicatedDatabase = Boolean(url) && !['/borrow_return', '/postgres', '/template1'].includes(new URL(url!).pathname);
  return { url, hasDedicatedDatabase };
});
const describeDatabase = hasDedicatedDatabase ? describe : describe.skip;
const client = hasDedicatedDatabase ? createPrismaClient(url) : undefined;

type Fixture = { tx: Prisma.TransactionClient; prefix: string; addRow: (fseiban: string, productNo?: string, resourceCd?: string) => Promise<string> };

// Roll back everything so the shared per-worker database keeps no fixture rows.
async function fixture(run: (f: Fixture) => Promise<void>) {
  const rollback = new Error('rollback external completion fixture');
  try {
    await client!.$transaction(async (tx) => {
      await tx.csvDashboard.upsert({ where: { id: dashboardId }, create: { id: dashboardId, name: 'external-completion', columnDefinitions: [], templateConfig: {} }, update: {} });
      const prefix = `ext-${randomUUID()}`;
      const addRow = async (fseiban: string, productNo = '1', resourceCd = '021') => {
        const row = await tx.csvDashboardRow.create({ data: { csvDashboardId: dashboardId, occurredAt: new Date(), dataHash: `${fseiban}-${productNo}`,
          rowData: { FSEIBAN: fseiban, FHINCD: 'P', FSIGENCD: resourceCd, FKOJUN: '10', ProductNo: productNo } } });
        return row.id;
      };
      await run({ tx, prefix, addRow });
      throw rollback;
    }, { timeout: 60_000 });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

async function setMailStatus(tx: Prisma.TransactionClient, rowId: string, statusCode: string) {
  await tx.productionScheduleFkojunstMailStatus.upsert({
    where: { csvDashboardRowId: rowId },
    create: { csvDashboardId: dashboardId, csvDashboardRowId: rowId, sourceCsvDashboardId: dashboardId, fkojun: '10', fkoteicd: 'R01', fsezono: rowId.slice(0, 30), statusCode, sourceUpdatedAt: new Date() },
    update: { statusCode },
  });
}

const readExternal = (tx: Prisma.TransactionClient, rowId: string) =>
  tx.productionScheduleExternalCompletion.findUnique({ where: { csvDashboardRowId: rowId } });

describeDatabase('replaceAllWinnerExternalCompletionStatesFromMailSync', () => {
  afterAll(async () => { await client?.$disconnect(); });

  it.each(['split', 'complete'])('observes a manual %s just before locking the part', async operation => {
    await fixture(async ({ tx, addRow }) => {
      const fseiban = randomUUID().slice(0, 12);
      const productNo = randomUUID().slice(0, 12);
      const rowId = await addRow(fseiban, productNo);
      const where = { csvDashboardRowId: rowId };
      const source = { ...where, csvDashboardId: dashboardId };
      await tx.productionScheduleOrderSupplement.create({ data: {
        ...source, sourceCsvDashboardId: dashboardId, productNo, resourceCd: '021', processOrder: '10', plannedQuantity: 5
      } });
      const split = () => tx.productionScheduleSessakuPieceSet.create({ data: {
        csvDashboardId: dashboardId, fseiban, fhincd: 'P', fsigencd: '021', fkojun: '10', productNo,
        plannedQuantity: 5, nextPosition: 3, pieces: { create: [
          { position: 1, quantity: 2 }, { position: 2, quantity: 3 }
        ] }
      } });
      const completing = operation === 'complete';
      if (completing) {
        await split();
        await tx.productionScheduleExternalCompletion.create({ data: {
          ...source, isExternallyCompleted: true, externallyCompletedFromFkojunstMailStatus: true
        } });
        await tx.productionScheduleProgress.create({ data: { ...source, isCompleted: true } });
      }
      await setMailStatus(tx, rowId, completing ? 'R' : 'C');
      const execute = tx.$executeRaw.bind(tx);
      let injected = false;
      const spy = vi.spyOn(tx, '$executeRaw').mockImplementation((async (...args: Parameters<typeof tx.$executeRaw>) => {
        if (!injected && String(args[0]).includes("hashtext('sessaku-pieces')")) {
          injected = true;
          if (completing) {
            await tx.productionScheduleSessakuPiece.updateMany({
              where: { pieceSet: { fseiban } }, data: { isCompleted: true, completedAt: new Date() }
            });
          } else await split();
        }
        return execute(...args);
      }) as typeof tx.$executeRaw);
      try { await replaceAllWinnerExternalCompletionStatesFromMailSync(tx); } finally { spy.mockRestore(); }
      expect(injected).toBe(true);
      expect(await readExternal(tx, rowId)).toMatchObject({ isExternallyCompleted: !completing });
      expect(await tx.productionScheduleProgress.findUnique({ where })).toMatchObject({ isCompleted: true });
      expect(await tx.productionScheduleSessakuPieceSet.findFirst({
        where: { fseiban }, include: { pieces: { orderBy: { position: 'asc' } } }
      })).toMatchObject({ version: 2, pieces: [
        { quantity: 2, isCompleted: completing }, { quantity: 3, isCompleted: completing }
      ] });
    });
  });

  it('rewrites only winners whose completion flags change', async () => {
    await fixture(async ({ tx, prefix, addRow }) => {
      const open = await addRow(`${prefix}-open`);
      const done = await addRow(`${prefix}-done`);
      await setMailStatus(tx, done, 'C');

      // First run inserts the fixture winners (and settles any other rows in this database).
      expect(await replaceAllWinnerExternalCompletionStatesFromMailSync(tx)).toBeGreaterThanOrEqual(2);
      expect(await readExternal(tx, open)).toMatchObject({ isExternallyCompleted: false, externallyCompletedFromFkojunstMailStatus: false });
      expect(await readExternal(tx, done)).toMatchObject({ isExternallyCompleted: true, externallyCompletedFromFkojunstMailStatus: true });

      // Nothing changed: no row is written again.
      expect(await replaceAllWinnerExternalCompletionStatesFromMailSync(tx)).toBe(0);

      // A status change rewrites exactly that winner.
      await setMailStatus(tx, open, 'X');
      expect(await replaceAllWinnerExternalCompletionStatesFromMailSync(tx)).toBe(1);
      expect(await readExternal(tx, open)).toMatchObject({ isExternallyCompleted: true, externallyCompletedFromFkojunstMailStatus: true });

      // A new winner without a status is inserted as not completed.
      const added = await addRow(`${prefix}-added`);
      expect(await replaceAllWinnerExternalCompletionStatesFromMailSync(tx)).toBe(1);
      expect(await readExternal(tx, added)).toMatchObject({ isExternallyCompleted: false });

      // Legacy disappearance flags still converge to false.
      await tx.productionScheduleExternalCompletion.update({ where: { csvDashboardRowId: done }, data: { externallyCompletedFromFkojunstDisappeared: true, externallyCompletedFromScheduleCsvDisappeared: true } });
      expect(await replaceAllWinnerExternalCompletionStatesFromMailSync(tx)).toBe(1);
      expect(await readExternal(tx, done)).toMatchObject({ isExternallyCompleted: true, externallyCompletedFromFkojunstDisappeared: false, externallyCompletedFromScheduleCsvDisappeared: false });

      // A flag edited out of band is corrected back to the mail status.
      await tx.productionScheduleExternalCompletion.update({ where: { csvDashboardRowId: added }, data: { isExternallyCompleted: true } });
      expect(await replaceAllWinnerExternalCompletionStatesFromMailSync(tx)).toBe(1);
      expect(await readExternal(tx, added)).toMatchObject({ isExternallyCompleted: false });

      expect(await replaceAllWinnerExternalCompletionStatesFromMailSync(tx)).toBe(0);
    });
  });

  it('names every changed row with its own untrimmed schedule values, in id order', async () => {
    await fixture(async ({ tx, prefix, addRow }) => {
      const names = new Map<string, { fseiban: string; productNo: string; fsigencd: string }>();
      for (const [suffix, productNo, fsigencd] of [['a', ' 1', ' 021'], ['b ', '2 ', '052 '], ['c', '3', '301']]) {
        const fseiban = `${prefix}-${suffix}`;
        names.set(await addRow(fseiban, productNo, fsigencd), { fseiban, productNo, fsigencd });
      }
      const unnamed = (await tx.csvDashboardRow.create({ data: {
        csvDashboardId: dashboardId, occurredAt: new Date(), dataHash: `${prefix}-unnamed`, rowData: { FHINCD: 'P', FKOJUN: '10' }
      } })).id;
      names.set(unnamed, { fseiban: '', productNo: '', fsigencd: '' });

      const spy = vi.spyOn(tx, '$queryRaw');
      let changed: Array<{ id: string }>;
      try {
        await replaceAllWinnerExternalCompletionStatesFromMailSync(tx);
        const call = spy.mock.calls.findIndex(([sql]) => String(sql).includes('"pending" p'));
        changed = await spy.mock.results[call].value;
      } finally { spy.mockRestore(); }

      const ids = [...names.keys()];
      const own = changed.filter(row => names.has(row.id));
      const ordered = await tx.csvDashboardRow.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' }, select: { id: true } });
      expect(own.map(row => row.id)).toEqual(ordered.map(row => row.id));
      for (const row of own) expect(row).toMatchObject({ ...names.get(row.id), fhincd: 'P', fkojun: '10' });
    });
  });

  it('writes and clears unfinished swap load only when the stored state changes', async () => {
    await fixture(async ({ tx, prefix, addRow }) => {
      await acquireFkojunstStatusMailCriticalTransactionLock(tx);
      const productNo = prefix.slice(-12);
      const rowId = await addRow(prefix, productNo);
      const resourceCd = `Z${productNo.toUpperCase()}`;
      const evidence = { sourceCsvDashboardId: mailDashboardId, productNo, fkojun: '10' };
      const addEvidence = (cd: string, statusCode: string, sourceUpdatedAt: Date | null) =>
        tx.productionScheduleFkojunstResourceSwapEvidence.create({ data: { ...evidence, resourceCd: cd, statusCode, sourceUpdatedAt } });
      const recompute = () => replaceAllWinnerExternalCompletionStatesFromMailSync(tx, true);
      const expectState = async (loadCd: string | null, isComplete = false, id = rowId) =>
        expect(await readExternal(tx, id)).toMatchObject({
          loadResourceCdFromFkojunstResourceSwap: loadCd, externallyCompletedFromFkojunstResourceSwap: isComplete,
          isExternallyCompleted: isComplete,
        });
      const at = new Date('2026-11-26T00:00:00Z');

      await addEvidence(resourceCd, 'P', at);
      await recompute();
      await expectState(null);
      await tx.productionScheduleResourceMaster.create({
        data: { resourceCd: ` ${resourceCd.toLowerCase()} `, resourceName: resourceCd, resourceClassCd: 'test', resourceGroupCd: 'test' },
      });
      expect(await recompute()).toBe(1);
      await expectState(resourceCd);
      expect(await recompute()).toBe(0);

      await addEvidence('10', 'X', null);
      expect(await recompute()).toBe(1);
      await expectState(null);
      await tx.productionScheduleFkojunstResourceSwapEvidence.deleteMany({ where: { ...evidence, resourceCd: '10' } });
      await tx.productionScheduleFkojunstResourceSwapEvidence.updateMany({ where: evidence, data: { statusCode: 'C' } });
      expect(await recompute()).toBe(1);
      await expectState(null, true);

      await tx.productionScheduleFkojunstResourceSwapEvidence.updateMany({ where: evidence, data: { statusCode: 'P' } });
      expect(await recompute()).toBe(1);
      await expectState(resourceCd);
      await tx.productionScheduleFkojunstResourceSwapEvidence.deleteMany({ where: evidence });
      expect(await recompute()).toBe(1);
      await expectState(null);

      await addEvidence(resourceCd, 'P', at);
      await recompute();
      expect(await replaceAllWinnerExternalCompletionStatesFromMailSync(tx, true, 'clear-resource-swap')).toBe(1);
      await expectState(null);

      await recompute();
      await tx.csvDashboardRow.update({ where: { id: rowId }, data: { supersededAt: at } });
      const replacementId = await addRow(`${prefix}-replacement`, productNo);
      expect(await recompute()).toBe(2);
      await expectState(null);
      await expectState(resourceCd, false, replacementId);
    });
  });

  it('publishes and revokes swap completion, reclassifying evidence when the schedule changes', async () => {
    await fixture(async ({ tx, prefix, addRow }) => {
      await acquireFkojunstStatusMailCriticalTransactionLock(tx);
      const resourceCategoryKey = { csvDashboardId: dashboardId, location: 'shared' };
      const cuttingExcludedResourceCds = ['10', 'KUMITATE1', 'KUMITATE2', 'MSZ'];
      await tx.productionScheduleResourceCategoryConfig.upsert({
        where: { csvDashboardId_location: resourceCategoryKey },
        create: { ...resourceCategoryKey, cuttingExcludedResourceCds },
        update: { cuttingExcludedResourceCds },
      });

      const productNo = prefix.slice(-12);
      const assemblyNo = `${productNo}-assembly`;
      const multipleWinnersNo = `${productNo}-multiple`;
      const ambiguousNo = `${productNo}-ambiguous`;
      const scheduleChangeNo = `${productNo}-change`;
      const excludedSiblingNo = `${productNo}-sibling`;
      const swap = await addRow(prefix, productNo);
      const assembly = await addRow(`${prefix}-assembly`, assemblyNo, 'KUMITATE1');
      const multipleWinners = await addRow(`${prefix}-multiple1`, multipleWinnersNo);
      await addRow(`${prefix}-multiple2`, multipleWinnersNo, '052');
      const ambiguous = await addRow(`${prefix}-ambiguous`, ambiguousNo);
      const oldWinner = await addRow(`${prefix}-change`, scheduleChangeNo, '301');
      // 本番では同じ工順に資源 10 の行が並ぶことが多い。除外資源の行は winner の数に入れない。
      const withExcludedSibling = await addRow(`${prefix}-sibling1`, excludedSiblingNo);
      await addRow(`${prefix}-sibling2`, excludedSiblingNo, '10');
      // 自分の資源(021)の状態と、別資源の状態の組み合わせ。
      const caseNo = (name: string) => `${productNo}-${name}`;
      const ownStarted = await addRow(`${prefix}-own-s`, caseNo('own-s'));
      const ownNewer = await addRow(`${prefix}-own-newer`, caseNo('own-newer'));
      const ownOlderR = await addRow(`${prefix}-own-older-r`, caseNo('own-older-r'));
      const ownRWithMatchedC = await addRow(`${prefix}-matched-r`, caseNo('matched'), '26M');
      const matchedC = await addRow(`${prefix}-matched-c`, caseNo('matched'), '24M');
      // 日程に2行あるとき、R 以外、R が新しい、別資源が2つ、は完了にしない。
      const twoWinnerBlocked = [];
      for (const name of ['two-o', 'r-newer', 'r-two']) {
        twoWinnerBlocked.push(await addRow(`${prefix}-${name}-own`, caseNo(name), '26M'));
        await addRow(`${prefix}-${name}-other`, caseNo(name), '24M');
      }
      const otherX = await addRow(`${prefix}-other-x`, caseNo('other-x'));
      const otherExcluded = await addRow(`${prefix}-other-excluded`, caseNo('other-excluded'));
      const status = (number: string, resourceCd: string, code: string, day = '25') =>
        toFkojunstMailNormalizedRow(`${number}-${resourceCd}-${day}`, {
          FSEZONO: number, FKOJUN: '10', FKOTEICD: resourceCd, FKOJUNST: code,
          FUPDTEDT: `2026-11-${day}T00:00:00Z`,
        }).row!;
      const rows = [
        status(productNo, '301', 'C'),
        status(assemblyNo, '301', 'C'),
        status(multipleWinnersNo, '301', 'C'),
        status(ambiguousNo, '301', 'C'),
        status(ambiguousNo, '041', 'P'),
        status(scheduleChangeNo, '301', 'C'),
        status(excludedSiblingNo, '301', 'C'),
        status(caseNo('own-s'), '021', 'S', '24'), status(caseNo('own-s'), '301', 'C'),
        status(caseNo('own-newer'), '021', 'R', '26'), status(caseNo('own-newer'), '301', 'C'),
        status(caseNo('own-older-r'), '021', 'R', '24'), status(caseNo('own-older-r'), '301', 'C'),
        status(caseNo('matched'), '26M', 'R', '24'), status(caseNo('matched'), '24M', 'C'),
        status(caseNo('two-o'), '26M', 'O', '24'), status(caseNo('two-o'), '24M', 'C'),
        status(caseNo('r-newer'), '26M', 'R', '26'), status(caseNo('r-newer'), '24M', 'C'),
        status(caseNo('r-two'), '26M', 'R', '24'), status(caseNo('r-two'), '24M', 'C'), status(caseNo('r-two'), '301', 'C'),
        status(caseNo('other-x'), '301', 'X'),
        status(caseNo('other-excluded'), '10', 'C'),
        // winner の無い工程は証拠に残さない。
        status(`${productNo}-nowinner`, '301', 'C'),
      ];
      expect(await replaceFkojunstMailProjections(tx, rows)).toMatchObject({ matched: 12, unmatched: 13 });
      expect(await tx.productionScheduleFkojunstResourceSwapEvidence.count({
        where: { sourceCsvDashboardId: mailDashboardId, productNo: `${productNo}-nowinner` },
      })).toBe(0);
      await replaceAllWinnerExternalCompletionStatesFromMailSync(tx, true);
      expect(await readExternal(tx, swap)).toMatchObject({
        isExternallyCompleted: true, externallyCompletedFromFkojunstMailStatus: false, externallyCompletedFromFkojunstResourceSwap: true,
      });
      for (const blocked of [assembly, multipleWinners, ambiguous]) {
        expect(await readExternal(tx, blocked)).toMatchObject({ isExternallyCompleted: false, externallyCompletedFromFkojunstResourceSwap: false });
      }
      expect(await readExternal(tx, oldWinner)).toMatchObject({
        isExternallyCompleted: true, externallyCompletedFromFkojunstMailStatus: true, externallyCompletedFromFkojunstResourceSwap: false,
      });
      expect(await readExternal(tx, withExcludedSibling)).toMatchObject({ isExternallyCompleted: true, externallyCompletedFromFkojunstResourceSwap: true });
      expect(await readExternal(tx, ownOlderR)).toMatchObject({ isExternallyCompleted: true, externallyCompletedFromFkojunstResourceSwap: true });
      expect(await readExternal(tx, ownRWithMatchedC)).toMatchObject({
        isExternallyCompleted: true, externallyCompletedFromFkojunstMailStatus: false, externallyCompletedFromFkojunstResourceSwap: true,
        loadResourceCdFromFkojunstResourceSwap: null,
      });
      expect(await readExternal(tx, matchedC)).toMatchObject({
        isExternallyCompleted: true, externallyCompletedFromFkojunstMailStatus: true, externallyCompletedFromFkojunstResourceSwap: false,
      });
      for (const blocked of [ownStarted, ownNewer, otherX, otherExcluded, ...twoWinnerBlocked]) {
        expect(await readExternal(tx, blocked)).toMatchObject({ isExternallyCompleted: false, externallyCompletedFromFkojunstResourceSwap: false });
      }
      expect(await replaceAllWinnerExternalCompletionStatesFromMailSync(tx, true)).toBe(0);

      const nextRows = dedupeFkojunstMailRowsByLatest([
        ...rows, status(productNo, '301', 'P', '26'), status(caseNo('matched'), '24M', 'P', '26'),
      ]);
      await replaceFkojunstMailProjections(tx, nextRows);
      await replaceAllWinnerExternalCompletionStatesFromMailSync(tx, true);
      expect(await readExternal(tx, swap)).toMatchObject({ isExternallyCompleted: false, externallyCompletedFromFkojunstResourceSwap: false });
      expect(await readExternal(tx, ownRWithMatchedC)).toMatchObject({
        isExternallyCompleted: false, externallyCompletedFromFkojunstResourceSwap: false, loadResourceCdFromFkojunstResourceSwap: null,
      });
      expect(await tx.productionScheduleFkojunstResourceSwapEvidence.findFirst({
        where: { sourceCsvDashboardId: mailDashboardId, productNo, fkojun: '10', resourceCd: '301' },
      })).toMatchObject({ statusCode: 'P' });

      await tx.csvDashboardRow.update({ where: { id: oldWinner }, data: { supersededAt: new Date() } });
      const replacement = await addRow(`${prefix}-replacement`, scheduleChangeNo);
      expect(await replaceFkojunstMailProjections(tx, nextRows, true)).toMatchObject({
        matched: 11, unmatched: 14, pruned: 1, prunedEvidence: 0,
      });
      await replaceAllWinnerExternalCompletionStatesFromMailSync(tx, true);
      expect(await readExternal(tx, replacement)).toMatchObject({
        isExternallyCompleted: true, externallyCompletedFromFkojunstMailStatus: false, externallyCompletedFromFkojunstResourceSwap: true,
      });
      expect(await replaceFkojunstMailProjections(tx, nextRows, true)).toMatchObject({
        upserted: 0, pruned: 0, prunedEvidence: 0,
      });
    });
  });
});
