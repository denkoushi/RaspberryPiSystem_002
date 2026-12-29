import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../constants.js';
import { sessakuPieceLockName } from '../../sessaku-pieces/piece-key.js';
import { replaceAllWinnerExternalCompletionStatesFromMailSync } from '../fkojunst-external-completion-sync.repository.js';

const key = { fseiban: 'A', fhincd: 'P', fsigencd: '021', fkojun: '10', productNo: '1' };
const stable = { ...key, id: 'set', fhincd: 'other', plannedQuantity: 5, quantityWarning: null, nextPosition: 2,
  pieces: [{ id: 'piece', quantity: 5, position: 1, isCompleted: false, opCompletions: [], opSplits: [] }] };

function client(change: boolean) {
  const statements: string[] = [];
  const tx = {
    productionScheduleResourceCategoryConfig: { findUnique: vi.fn().mockResolvedValue(null) },
    productionScheduleSessakuPieceSet: { findMany: vi.fn().mockResolvedValue([stable]) },
    productionScheduleExternalCompletion: { findMany: vi.fn().mockResolvedValue([]) },
    productionScheduleProgress: { findMany: vi.fn().mockResolvedValue([]) },
    productionScheduleOrderSupplement: { findMany: vi.fn().mockResolvedValue([
      { csvDashboardRowId: 'winner', csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, plannedQuantity: 5 }
    ]) },
    $queryRaw: vi.fn(async (...args: Parameters<typeof Prisma.sql>) => {
      const sql = Prisma.sql(...args).sql;
      statements.push(sql);
      if (sql.includes('"completionSources"')) return change ? [{ ...key, id: 'pending', isExternallyCompleted: true }] : [];
      if (sql.includes('WITH ranked')) return [{ ...stable, id: 'winner' }];
      return [];
    }),
    $executeRaw: vi.fn(async (...args: Parameters<typeof Prisma.sql>) => {
      const sql = Prisma.sql(...args).sql;
      statements.push(sql);
      return Number(sql.includes('INSERT INTO'));
    })
  };
  return { tx, statements };
}

describe('mail completion lock scope', () => {
  it('takes no piece, board or row locks and issues no writes for a stable split', async () => {
    const { tx, statements } = client(false);
    expect(await replaceAllWinnerExternalCompletionStatesFromMailSync(tx as never, true)).toBe(0);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(statements).toHaveLength(2);
    expect(statements.join(' ')).not.toMatch(/FOR (NO KEY )?UPDATE|advisory|INSERT|DELETE/);
  });

  it('looks up the names of changed rows one by one instead of joining the whole row table', async () => {
    const { tx, statements } = client(false);
    await replaceAllWinnerExternalCompletionStatesFromMailSync(tx as never, true);
    expect(statements[0]).toContain('"pending" AS MATERIALIZED (');
    const lookup = statements[0].slice(statements[0].indexOf('FROM "pending" p'));
    expect(lookup).toMatch(/CROSS JOIN LATERAL \(\s*SELECT "rowData" FROM "CsvDashboardRow" WHERE "id" = p\."id" OFFSET 0\s*\)/);
  });

  it('computes all winners before locking only the changed unsplit part', async () => {
    const { tx, statements } = client(true);
    expect(await replaceAllWinnerExternalCompletionStatesFromMailSync(tx as never)).toBe(1);
    expect(statements[0]).toContain('fkojunst-status-mail-critical');
    const lock = statements.findIndex(sql => sql.includes("hashtext('sessaku-pieces')"));
    expect(lock).toBeGreaterThan(0);
    const before = statements.slice(0, lock).join(' ');
    expect(before).toContain('"winners" AS MATERIALIZED');
    expect(before).toContain('WITH ranked');
    expect(statements.slice(lock).join(' ')).not.toMatch(/"winners"|WITH ranked|ROW_NUMBER/i);
    const calls = tx.$executeRaw.mock.calls.filter(([sql]) => String(sql).includes("hashtext('sessaku-pieces')"));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContainEqual([sessakuPieceLockName(key)]);
  });
});
