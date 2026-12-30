import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { acquireProductionScheduleParentRowLocksInTransaction } from '../production-schedule-parent-row-lock.service.js';

describe('batched parent advisory locks', () => {
  it('locks distinct parent slots in ascending order with one statement', async () => {
    const execute = vi.fn();
    const tx = { $executeRaw: execute } as unknown as Prisma.TransactionClient;
    const ids = ['z', 'b', 'a', 'b'];
    await acquireProductionScheduleParentRowLocksInTransaction(tx, ids);
    expect(execute).toHaveBeenCalledTimes(1);
    const [sql, mask, rows] = execute.mock.calls[0];
    expect(mask).toBe(1023);
    expect(rows).toEqual(ids);
    expect(sql.join('?').replace(/\s+/g, ' ')).toContain(
      "pg_advisory_xact_lock(hashtext('production-schedule-parent-row'), slot) " +
      "FROM (SELECT DISTINCT (hashtextextended(id, 0) & ?)::int AS slot FROM unnest(?::text[]) AS id ORDER BY slot)"
    );
  });
  it('does not query for an empty row list', async () => {
    const execute = vi.fn();
    await acquireProductionScheduleParentRowLocksInTransaction({ $executeRaw: execute } as unknown as Prisma.TransactionClient, []);
    expect(execute).not.toHaveBeenCalled();
  });
});
