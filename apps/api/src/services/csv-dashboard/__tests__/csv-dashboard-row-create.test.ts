import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { createMany, transaction } = vi.hoisted(() => ({ createMany: vi.fn(), transaction: vi.fn() }));

vi.mock('../../../lib/prisma.js', () => ({ prisma: { $transaction: transaction } }));

import { createCsvDashboardRows } from '../csv-dashboard-row-create.js';

const rowsOf = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ csvDashboardId: 'dashboard-1', occurredAt: new Date(0), rowData: { i } }));

describe('createCsvDashboardRows', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    transaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) =>
      callback({ csvDashboardRow: { createMany } }));
  });
  afterEach(() => { vi.useRealTimers(); });

  it('sends 200 rows at a time, one after another, with one shared timestamp', async () => {
    let running = 0;
    let maxRunning = 0;
    createMany.mockImplementation(async () => {
      maxRunning = Math.max(maxRunning, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      running -= 1;
    });
    const rows = rowsOf(401);

    const done = createCsvDashboardRows(rows);
    await vi.runAllTimersAsync();
    await done;

    const batches = createMany.mock.calls.map(([args]) => args.data);
    expect(batches.map((batch) => batch.length)).toEqual([200, 200, 1]);
    expect(maxRunning).toBe(1);
    const sent = batches.flat();
    expect(sent.map((row) => row.rowData)).toEqual(rows.map((row) => row.rowData));
    const stamps = sent.flatMap((row) => [row.createdAt, row.updatedAt]);
    expect(new Set(stamps.map((stamp: Date) => stamp.getTime())).size).toBe(1);
    expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { timeout: 600_000, maxWait: 15_000 });
  });

  it('does not open a transaction for no rows', async () => {
    await createCsvDashboardRows([]);
    expect(transaction).not.toHaveBeenCalled();
  });
});
