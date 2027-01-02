import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../../test/ci-worker-database.js';
import type { ItemLoanAnalyticsRepository } from '../item-loan-analytics.repository.js';

const workerUrl = ciWorkerDatabaseUrl();
const url = process.env.TEST_DATABASE_URL?.trim() || workerUrl;
const isSafeTestDatabaseUrl = (candidate: string | undefined): candidate is string => {
  if (!candidate) return false;
  if (workerUrl && candidate === workerUrl) return true;
  try {
    return /test/i.test(new URL(candidate).pathname);
  } catch {
    return false;
  }
};
const PREFIX = `ILA${process.pid.toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();

describe.skipIf(!isSafeTestDatabaseUrl(url))(
  'ItemLoanAnalyticsRepository (integration)',
  () => {
    const originalDatabaseUrl = process.env.DATABASE_URL;
    let db: typeof import('../../../lib/prisma.js').prisma;
    let repo: ItemLoanAnalyticsRepository;
    let employeeId = '';
    const loanIds: string[] = [];
    const toolLabel = `${PREFIX}-drill`;

    beforeAll(async () => {
      process.env.DATABASE_URL = url;
      ({ prisma: db } = await import('../../../lib/prisma.js'));
      const { ItemLoanAnalyticsRepository } = await import('../item-loan-analytics.repository.js');
      repo = new ItemLoanAnalyticsRepository(db);

      const employee = await db.employee.create({
        data: {
          employeeCode: `${PREFIX}-E0`,
          displayName: `${PREFIX}-emp`,
          nfcTagUid: `${PREFIX}-emp-tag`,
        },
      });
      employeeId = employee.id;

      // toolLabel:
      // - 1件目: JST 2026-01-31 23:59:59 (UTC 2026-01-31T14:59:59Z) 持出 / JST 2026-02-01 00:00:00 (UTC 2026-01-31T15:00:00Z) 返却
      // - 2件目: JST 2026-02-01 00:30:00 (UTC 2026-01-31T15:30:00Z) 持出 / JST 2026-02-01 08:59:59 (UTC 2026-01-31T23:59:59Z) 返却
      // - 3件目: JST 2026-02-01 12:00:00 (UTC 2026-02-01T03:00:00Z) 持出 / 未返却
      const created = await Promise.all([
        db.loan.create({
          data: {
            employeeId,
            photoTakenAt: new Date('2026-01-31T14:59:59.000Z'),
            photoToolHumanDisplayName: toolLabel,
            borrowedAt: new Date('2026-01-31T14:59:59.000Z'),
            returnedAt: new Date('2026-01-31T15:00:00.000Z'),
          },
        }),
        db.loan.create({
          data: {
            employeeId,
            photoTakenAt: new Date('2026-01-31T15:30:00.000Z'),
            photoToolHumanDisplayName: toolLabel,
            borrowedAt: new Date('2026-01-31T15:30:00.000Z'),
            returnedAt: new Date('2026-01-31T23:59:59.000Z'),
          },
        }),
        db.loan.create({
          data: {
            employeeId,
            photoTakenAt: new Date('2026-02-01T03:00:00.000Z'),
            photoToolHumanDisplayName: toolLabel,
            borrowedAt: new Date('2026-02-01T03:00:00.000Z'),
          },
        }),
      ]);
      loanIds.push(...created.map((l) => l.id));
    }, 60000);

    afterAll(async () => {
      if (db) {
        const loanOr = [
          ...(loanIds.length > 0 ? [{ id: { in: loanIds } }] : []),
          ...(employeeId ? [{ employeeId }] : []),
        ];
        if (loanOr.length > 0) {
          await db.loan.deleteMany({ where: { OR: loanOr } });
        }
        if (employeeId) {
          await db.employee.deleteMany({ where: { id: employeeId } });
        }
      }
      await db?.$disconnect();
      if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = originalDatabaseUrl;
    }, 60000);

    it('JST毎月1日00:00〜08:59の持出・返却を前月ではなく当月に集計する', async () => {
      const agg = await repo.loadAggregate({
        toolLabelFilter: toolLabel,
        periodFrom: new Date('2026-01-01T00:00:00+09:00'),
        periodTo: new Date('2026-02-28T23:59:59+09:00'),
        monthlyMonths: 2,
        timeZone: 'Asia/Tokyo',
        now: new Date('2026-02-20T00:00:00+09:00'),
      });

      expect(agg.periodBorrowCount).toBe(3);
      expect(agg.periodReturnCount).toBe(2);
      expect(agg.openLoanCount).toBe(1);
      expect(agg.monthlyTrend).toEqual([
        { yearMonth: '2026-01', borrowCount: 1, returnCount: 0 },
        { yearMonth: '2026-02', borrowCount: 2, returnCount: 2 },
      ]);
    });

    it('timeZone=UTC 指定時は UTC 基準の暦月で集計する', async () => {
      const agg = await repo.loadAggregate({
        toolLabelFilter: toolLabel,
        periodFrom: new Date('2026-01-01T00:00:00.000Z'),
        periodTo: new Date('2026-02-28T23:59:59.000Z'),
        monthlyMonths: 2,
        timeZone: 'UTC',
        now: new Date('2026-02-20T00:00:00.000Z'),
      });

      expect(agg.monthlyTrend).toEqual([
        { yearMonth: '2026-01', borrowCount: 2, returnCount: 2 },
        { yearMonth: '2026-02', borrowCount: 1, returnCount: 0 },
      ]);
    });
  }
);
