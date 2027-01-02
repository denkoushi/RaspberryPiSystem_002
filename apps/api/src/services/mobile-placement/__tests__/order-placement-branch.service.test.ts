vi.mock('../../../config/env/load-dotenv.js', () => ({}));
import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import { invalidateMobileDataVersions } from '../mobile-local-data.service.js';
import { deleteOrderPlacementBranch, listOrderPlacementBranches } from '../order-placement-branch.service.js';

vi.mock('../mobile-local-data.service.js', () => ({ invalidateMobileDataVersions: vi.fn() }));

const tx = {
  $executeRaw: vi.fn(),
  orderPlacementBranchState: { delete: vi.fn(), findUnique: vi.fn() },
  orderPlacementEvent: { findUnique: vi.fn(), delete: vi.fn(), deleteMany: vi.fn(), update: vi.fn(), create: vi.fn() },
  orderPlacementBranchTombstone: { findUnique: vi.fn(), upsert: vi.fn() }
};

vi.mock('../../../lib/prisma.js', () => ({ prisma: {
  orderPlacementBranchState: { delete: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
  orderPlacementEvent: { delete: vi.fn(), deleteMany: vi.fn(), update: vi.fn(), create: vi.fn() }
} }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(prisma.$transaction).mockImplementation(async (fn) => fn(tx as unknown as Prisma.TransactionClient));
  tx.orderPlacementBranchState.findUnique.mockResolvedValue({ manufacturingOrderBarcodeRaw: '100' });
  tx.orderPlacementEvent.findUnique.mockResolvedValue(null);
  tx.orderPlacementBranchTombstone.findUnique.mockResolvedValue(null);
});
describe('deleteOrderPlacementBranch', () => {
  it('deletes only the identified current branch, records a tombstone, and preserves history', async () => {
    const deleted = { id: 'branch', manufacturingOrderBarcodeRaw: '100', branchNo: 4, shelfCodeRaw: 'A' };
    tx.orderPlacementBranchState.delete.mockResolvedValue({ ...deleted, lastEventId: 'ev-1' });
    tx.orderPlacementEvent.findUnique.mockResolvedValue({ placedAt: new Date('2026-10-28T00:00:00.000Z') });
    await expect(deleteOrderPlacementBranch('branch')).resolves.toEqual(deleted);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.orderPlacementBranchState.delete).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'branch' },
      select: { id: true, manufacturingOrderBarcodeRaw: true, branchNo: true, shelfCodeRaw: true, lastEventId: true }
    });
    expect(tx.orderPlacementBranchTombstone.upsert).toHaveBeenCalledExactlyOnceWith({
      where: { manufacturingOrderBarcodeRaw_branchNo: { manufacturingOrderBarcodeRaw: '100', branchNo: 4 } },
      create: { manufacturingOrderBarcodeRaw: '100', branchNo: 4, deletedAt: expect.any(Date) },
      update: { deletedAt: expect.any(Date) }
    });
    expect(invalidateMobileDataVersions).toHaveBeenCalledTimes(1);
    for (const method of Object.values(prisma.orderPlacementEvent)) expect(method).not.toHaveBeenCalled();
    for (const method of [tx.orderPlacementEvent.delete, tx.orderPlacementEvent.deleteMany, tx.orderPlacementEvent.update, tx.orderPlacementEvent.create]) {
      expect(method).not.toHaveBeenCalled();
    }
  });
  it('uses future lastEvent.placedAt as deletedAt when no existing tombstone exists', async () => {
    const futurePlacedAt = new Date('2099-01-01T00:00:00.000Z');
    tx.orderPlacementBranchState.delete.mockResolvedValue({
      id: 'branch', manufacturingOrderBarcodeRaw: '100', branchNo: 0, shelfCodeRaw: 'A', lastEventId: 'ev-1'
    });
    tx.orderPlacementEvent.findUnique.mockResolvedValue({ placedAt: futurePlacedAt });
    tx.orderPlacementBranchTombstone.findUnique.mockResolvedValue(null);
    await deleteOrderPlacementBranch('branch');
    expect(tx.orderPlacementBranchTombstone.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ deletedAt: futurePlacedAt }),
      update: { deletedAt: futurePlacedAt }
    }));
  });
  it('never moves tombstone deletedAt backward when existing tombstone is newer', async () => {
    const futurePlacedAt = new Date('2099-01-01T00:00:00.000Z');
    const evenNewer = new Date('2099-01-02T00:00:00.000Z');
    tx.orderPlacementBranchState.delete.mockResolvedValue({
      id: 'branch', manufacturingOrderBarcodeRaw: '100', branchNo: 0, shelfCodeRaw: 'A', lastEventId: 'ev-1'
    });
    tx.orderPlacementEvent.findUnique.mockResolvedValue({ placedAt: futurePlacedAt });
    tx.orderPlacementBranchTombstone.findUnique.mockResolvedValue({ deletedAt: evenNewer });
    await deleteOrderPlacementBranch('branch');
    expect(tx.orderPlacementBranchTombstone.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ deletedAt: evenNewer }),
      update: { deletedAt: evenNewer }
    }));
  });
  it.each([undefined, new Date('2026-10-28T00:00:00.000Z')])('returns 404 for a missing or concurrently deleted branch (expectedUpdatedAt: %s)', async (expectedUpdatedAt) => {
    tx.orderPlacementBranchState.findUnique.mockResolvedValue(null);
    vi.mocked(prisma.orderPlacementBranchState.findUnique).mockResolvedValue(null);
    await expect(deleteOrderPlacementBranch('missing', expectedUpdatedAt)).rejects.toMatchObject({ statusCode: 404, message: 'この品物はもうありません' });
    expect(tx.orderPlacementBranchTombstone.upsert).not.toHaveBeenCalled();
    expect(invalidateMobileDataVersions).toHaveBeenCalledTimes(1);
  });
  it('atomically deletes only the version the client observed', async () => {
    const updatedAt = new Date('2026-10-28T00:00:00.000Z');
    tx.orderPlacementBranchState.delete.mockResolvedValue({
      id: 'branch', manufacturingOrderBarcodeRaw: '100', branchNo: 1, shelfCodeRaw: 'A', lastEventId: null
    });
    await deleteOrderPlacementBranch('branch', updatedAt);
    expect(tx.orderPlacementBranchState.delete).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'branch', updatedAt },
      select: { id: true, manufacturingOrderBarcodeRaw: true, branchNo: true, shelfCodeRaw: true, lastEventId: true }
    });
  });
  it('returns 409 and refreshes versions when an existing branch has a different updatedAt', async () => {
    tx.orderPlacementBranchState.delete.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('stale', { code: 'P2025', clientVersion: '7' }));
    vi.mocked(prisma.orderPlacementBranchState.findUnique).mockResolvedValue({ updatedAt: new Date('2026-10-29T00:00:00.000Z') } as never);
    await expect(deleteOrderPlacementBranch('branch', new Date('2026-10-28T00:00:00.000Z'))).rejects.toMatchObject({ statusCode: 409 });
    expect(tx.orderPlacementBranchTombstone.upsert).not.toHaveBeenCalled();
    expect(prisma.orderPlacementBranchState.findUnique).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'branch' }, select: { updatedAt: true }
    });
    expect(invalidateMobileDataVersions).toHaveBeenCalledTimes(1);
  });
  it('propagates database failures', async () => {
    const error = new Error('database unavailable');
    tx.orderPlacementBranchState.delete.mockRejectedValue(error);
    await expect(deleteOrderPlacementBranch('branch')).rejects.toBe(error);
  });
});

it('lists active branches while retaining the stored completed branch', async () => {
  const common = { manufacturingOrderBarcodeRaw: '001', branchNo: 1, shelfCodeRaw: 'A', csvDashboardRowId: null, updatedAt: new Date() };
  const rows = [
    { ...common, id: 'order', slipKind: 'manufacturing_order', scheduleSnapshot: null },
    { ...common, id: 'purchase', slipKind: 'purchase_order', scheduleSnapshot: null },
  ];
  vi.mocked(prisma.orderPlacementBranchState.findMany).mockResolvedValue(rows as never);
  vi.mocked(prisma.$queryRaw).mockResolvedValue([{ productNo: '001' }]);
  expect((await listOrderPlacementBranches('001')).map(row => row.id)).toEqual(['purchase']);
  expect(prisma.orderPlacementBranchState.delete).not.toHaveBeenCalled();
});
