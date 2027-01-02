import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../../../test/ci-worker-database.js';
import type { RiggingLoanAnalyticsRepository } from '../rigging-loan-analytics.repository.js';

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
const PREFIX = `RGA${process.pid.toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();

describe.skipIf(!isSafeTestDatabaseUrl(url))(
  'RiggingLoanAnalyticsRepository (integration)',
  () => {
    const originalDatabaseUrl = process.env.DATABASE_URL;
    let db: typeof import('../../../../lib/prisma.js').prisma;
    let repo: RiggingLoanAnalyticsRepository;
    let employeeId = '';
    const gearIds: string[] = [];
    const loanIds: string[] = [];

    beforeAll(async () => {
      process.env.DATABASE_URL = url;
      ({ prisma: db } = await import('../../../../lib/prisma.js'));
      const { RiggingLoanAnalyticsRepository } = await import('../rigging-loan-analytics.repository.js');
      repo = new RiggingLoanAnalyticsRepository(db);

      const employee = await db.employee.create({
        data: {
          employeeCode: `${PREFIX}-E0`,
          displayName: `${PREFIX}-emp`,
          nfcTagUid: `${PREFIX}-emp-tag`,
        },
      });
      employeeId = employee.id;

      for (const n of [0, 1]) {
        const gear = await db.riggingGear.create({
          data: {
            name: `${PREFIX}-gear-${n}`,
            managementNumber: `${PREFIX}-M-${n}`,
            status: 'AVAILABLE',
          },
        });
        gearIds.push(gear.id);
      }

      // gear[0]:
      // - 1件目: JST 2026-01-31 23:59:59 (UTC 2026-01-31T14:59:59Z) 持出 / JST 2026-02-01 00:00:00 (UTC 2026-01-31T15:00:00Z) 返却
      // - 2件目: JST 2026-02-01 00:30:00 (UTC 2026-01-31T15:30:00Z) 持出 / JST 2026-02-01 08:59:59 (UTC 2026-01-31T23:59:59Z) 返却
      // - 3件目: JST 2026-02-01 12:00:00 (UTC 2026-02-01T03:00:00Z) 持出 / 未返却
      // - 4件目: 取消済み（集計除外）
      // gear[1]:
      // - 1件目: JST 2026-02-10 10:00:00 (UTC 2026-02-10T01:00:00Z) 持出 / 未返却（gear[0]絞り込みに含まれないこと）
      const created = await Promise.all([
        db.loan.create({
          data: {
            riggingGearId: gearIds[0],
            employeeId,
            borrowedAt: new Date('2026-01-31T14:59:59.000Z'),
            returnedAt: new Date('2026-01-31T15:00:00.000Z'),
          },
        }),
        db.loan.create({
          data: {
            riggingGearId: gearIds[0],
            employeeId,
            borrowedAt: new Date('2026-01-31T15:30:00.000Z'),
            returnedAt: new Date('2026-01-31T23:59:59.000Z'),
          },
        }),
        db.loan.create({
          data: {
            riggingGearId: gearIds[0],
            employeeId,
            borrowedAt: new Date('2026-02-01T03:00:00.000Z'),
          },
        }),
        db.loan.create({
          data: {
            riggingGearId: gearIds[0],
            employeeId,
            borrowedAt: new Date('2026-02-01T04:00:00.000Z'),
            cancelledAt: new Date('2026-02-01T04:05:00.000Z'),
          },
        }),
        db.loan.create({
          data: {
            riggingGearId: gearIds[1],
            employeeId,
            borrowedAt: new Date('2026-02-10T01:00:00.000Z'),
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
          ...(gearIds.length > 0 ? [{ riggingGearId: { in: gearIds } }] : []),
        ];
        if (loanOr.length > 0) {
          await db.loan.deleteMany({ where: { OR: loanOr } });
        }
        if (gearIds.length > 0) {
          await db.riggingGear.deleteMany({ where: { id: { in: gearIds } } });
        }
        if (employeeId) {
          await db.employee.deleteMany({ where: { id: employeeId } });
        }
      }
      await db?.$disconnect();
      if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = originalDatabaseUrl;
    }, 60000);

    it('吊具で絞り込んだ集計がエラーにならず、JST毎月1日00:00〜08:59の持出・返却を当月に集計する', async () => {
      const agg = await repo.loadAggregate({
        riggingGearId: gearIds[0],
        periodFrom: new Date('2026-01-01T00:00:00+09:00'),
        periodTo: new Date('2026-02-28T23:59:59+09:00'),
        monthlyMonths: 2,
        timeZone: 'Asia/Tokyo',
        now: new Date('2026-02-20T00:00:00+09:00'),
      });

      expect(agg.periodBorrowCount).toBe(3);
      expect(agg.periodReturnCount).toBe(2);
      expect(agg.openLoanCount).toBe(1);
      expect(agg.totalRiggingGearsActive).toBe(1);
      expect(agg.gearRows).toHaveLength(1);
      expect(agg.gearRows[0]?.gearId).toBe(gearIds[0]);
      expect(agg.monthlyTrend).toEqual([
        { yearMonth: '2026-01', borrowCount: 1, returnCount: 0 },
        { yearMonth: '2026-02', borrowCount: 2, returnCount: 2 },
      ]);
    });

    it('timeZone=UTC 指定時は UTC 基準の暦月で集計する', async () => {
      const agg = await repo.loadAggregate({
        riggingGearId: gearIds[0],
        periodFrom: new Date('2026-01-01T00:00:00.000Z'),
        periodTo: new Date('2026-02-28T23:59:59.000Z'),
        monthlyMonths: 2,
        timeZone: 'UTC',
        now: new Date('2026-02-20T00:00:00.000Z'),
      });

      // UTC では 2026-01-31T14:59:59Z / 15:30:00Z が 2026-01、2026-02-01T03:00:00Z が 2026-02
      // 返却は 2026-01-31T15:00:00Z / 23:59:59Z の2件とも 2026-01
      expect(agg.monthlyTrend).toEqual([
        { yearMonth: '2026-01', borrowCount: 2, returnCount: 2 },
        { yearMonth: '2026-02', borrowCount: 1, returnCount: 0 },
      ]);
    });
  }
);
