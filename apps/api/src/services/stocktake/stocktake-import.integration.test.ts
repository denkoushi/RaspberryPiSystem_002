import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { clearStocktakeList, importStocktakeTargets } from './stocktake-import.js';
import { createStocktakeTarget, lockStocktakeParts } from './stocktake-targets.js';

const dedicated = await vi.hoisted(async () => {
  const { ciWorkerDatabaseUrl } = await import('../../test/ci-worker-database.js');
  const url = ciWorkerDatabaseUrl() || process.env.TEST_DATABASE_URL?.trim();
  if (!url || ['/', '/borrow_return', '/postgres', '/template0', '/template1'].includes(new URL(url).pathname)) return false;
  vi.stubEnv('DATABASE_URL', url);
  return true;
});

afterAll(() => { vi.unstubAllEnvs(); });

describe.skipIf(!dedicated)('stocktake import locks', () => {
  const fseiban = randomUUID().toUpperCase();
  const row = { line: 2, fseiban, fhincd: 'SG', machineName: null, partName: 'ガイド', quantity: 5 };

  const started: Promise<unknown>[] = [];
  afterEach(async () => {
    await Promise.allSettled(started.splice(0));
    await prisma.mobilePlacementShelf.deleteMany({ where: { shelfCodeRaw: fseiban } });
    await prisma.stocktakeTarget.deleteMany({ where: { fseiban } });
  });

  async function waitForQueue(tx: Prisma.TransactionClient, count = 1) {
    await vi.waitFor(async () => {
      expect(await tx.$queryRaw`SELECT count(*)::int AS waiting FROM pg_locks WHERE NOT granted
        AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`).toEqual([{ waiting: count }]);
    }, { timeout: 5000 });
  }

  it('updates the shelf record committed while the import waited for the same part', async () => {
    const part = { fseiban, fhincd: 'SG-0412' };
    await prisma.mobilePlacementShelf.create({ data: { shelfCodeRaw: fseiban } });
    await prisma.stocktakeTarget.create({ data: { ...part, sortOrder: 0, shelfCodeRaw: 'A-1', countedQuantity: 3 } });
    await prisma.$transaction(async tx => {
      await lockStocktakeParts(tx, [part]);
      started.push(createStocktakeTarget(part, undefined, 'test', fseiban));
      await waitForQueue(tx);
      started.push(importStocktakeTargets([row]));
      await waitForQueue(tx, 2);
    }, { timeout: 15000 });
    expect(await Promise.all(started)).toMatchObject([{ created: true }, { added: 0, updated: 1, errors: [] }]);
    const targets = await prisma.stocktakeTarget.findMany({ where: { fseiban } });
    expect(targets).toHaveLength(2);
    expect(targets.every(target => target.listed && target.quantity === 5)).toBe(true);
    expect(targets.find(target => target.shelfCodeRaw === 'A-1')?.countedQuantity).toBe(3);
  });

  it('inherits the latest list fields when adding a separate record without a shelf', async () => {
    const part = { fseiban, fhincd: row.fhincd };
    const target = await prisma.stocktakeTarget.create({ data: { ...part, listed: true, quantity: 1, sortOrder: 0 } });
    await prisma.$transaction(async tx => {
      await lockStocktakeParts(tx, [part]);
      await tx.stocktakeTarget.update({ where: { id: target.id }, data: { quantity: 7 } });
      started.push(createStocktakeTarget(part, undefined, 'test'));
      await waitForQueue(tx);
    }, { timeout: 10000 });
    expect(await Promise.all(started)).toMatchObject([{ created: true, target: { quantity: 7, listed: true } }]);
  });

  it('serializes imports of the same parts in opposite orders', async () => {
    const other = { ...row, fhincd: 'BX', line: 3 };
    const results = await Promise.all([importStocktakeTargets([row, other]), importStocktakeTargets([other, row])]);
    expect(results.map(result => result.added).sort()).toEqual([0, 2]);
    expect(await prisma.stocktakeTarget.count({ where: { fseiban } })).toBe(2);
  });

  it('refuses a list clear during an import before touching any rows', async () => {
    expect(await prisma.stocktakeTarget.count()).toBe(0);
    await prisma.$transaction(async tx => {
      await lockStocktakeParts(tx, [row]);
      started.push(importStocktakeTargets([row]));
      await waitForQueue(tx);
      await expect(clearStocktakeList()).rejects.toMatchObject({ statusCode: 409 });
    }, { timeout: 10000 });
    await Promise.all(started);
    expect(await prisma.stocktakeTarget.count({ where: { fseiban, listed: true } })).toBe(1);
  });

  it('bounds locks for large lists and rolls back if an existing target disappears', async () => {
    const target = await prisma.stocktakeTarget.create({ data: { fseiban, fhincd: row.fhincd, sortOrder: 0 } });
    const rows = Array.from({ length: 1100 }, (_, i) => ({ ...row, fhincd: 'P' + i, line: i + 3 }));
    let pending!: ReturnType<typeof importStocktakeTargets>;
    const locks = await prisma.$transaction(async tx => {
      await tx.stocktakeTarget.delete({ where: { id: target.id } });
      pending = importStocktakeTargets([rows[0], row, ...rows.slice(1)]);
      started.push(pending);
      await waitForQueue(tx);
      const [held] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_locks
        WHERE locktype = 'advisory' AND mode = 'ExclusiveLock' AND granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
      return held.n;
    }, { timeout: 10000 });
    await expect(pending).rejects.toMatchObject({ statusCode: 409 });
    expect(await prisma.stocktakeTarget.count({ where: { fseiban } })).toBe(0);
    expect(locks).toBeGreaterThan(0);
    expect(locks).toBeLessThanOrEqual(1024);
  });
});
