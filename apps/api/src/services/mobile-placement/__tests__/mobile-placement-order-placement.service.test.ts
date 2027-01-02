import { Prisma } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../../lib/prisma.js';
import { listScheduleRowsByProductNo } from '../../production-schedule/production-schedule-lookup.service.js';
import { findPurchaseOrderLookupRows } from '../../purchase-order-lookup/purchase-order-lookup-query.service.js';
import { listPartShelfHistory, registerOrderPlacement } from '../mobile-placement-order-placement.service.js';

vi.mock('../../../lib/prisma.js', () => ({ prisma: {
  orderPlacementEvent: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), findUniqueOrThrow: vi.fn() },
  orderPlacementBranchState: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
  clientDevice: { findUnique: vi.fn() }, csvDashboardRow: { findFirst: vi.fn() }, $transaction: vi.fn(), $queryRaw: vi.fn(),
} }));
vi.mock('../../production-schedule/production-schedule-lookup.service.js', () => ({ listScheduleRowsByProductNo: vi.fn() }));

vi.mock('../../purchase-order-lookup/purchase-order-lookup-query.service.js', () => ({ findPurchaseOrderLookupRows: vi.fn() }));

const candidate = { rowId: 'first', productNo: '100', fseiban: 'S', fhincd: 'P', fhinmei: 'Name', fsigencd: 'MC', fkojun: 1 };
const input = { clientDeviceId: 'device', shelfCodeRaw: ' shelf ', manufacturingOrderBarcodeRaw: ' 100 ' };
const tx = {
  $executeRaw: vi.fn(),
  orderPlacementEvent: { create: vi.fn(), aggregate: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn() },
  orderPlacementBranchState: { aggregate: vi.fn(), create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
  orderPlacementBranchTombstone: { findMany: vi.fn() },
};

describe('order placement schedule snapshot compatibility', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(prisma.orderPlacementEvent.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.orderPlacementBranchState.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.csvDashboardRow.findFirst).mockResolvedValue({ id: 'first', rowData: {} } as never);
    tx.orderPlacementEvent.findUnique.mockResolvedValue(null);
    tx.orderPlacementEvent.findFirst.mockResolvedValue(null);
    vi.mocked(prisma.orderPlacementEvent.findFirst).mockResolvedValue(null);
    tx.orderPlacementEvent.findUniqueOrThrow.mockResolvedValue({ id: 'old-event', placedAt: new Date(0) });
    tx.orderPlacementBranchState.findMany.mockResolvedValue([]);
    tx.orderPlacementBranchTombstone.findMany.mockResolvedValue([]);
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValue({ id: 'device' } as never);
    vi.mocked(listScheduleRowsByProductNo).mockResolvedValue([candidate, { ...candidate, rowId: 'later' }]);
    tx.orderPlacementBranchState.aggregate.mockResolvedValue({ _max: { branchNo: 2 } });
    tx.orderPlacementEvent.aggregate.mockResolvedValue({ _max: { branchNo: null } });
    tx.orderPlacementEvent.create.mockResolvedValue({ id: 'event' });
    tx.orderPlacementBranchState.create.mockResolvedValue({ id: 'branch' });
    vi.mocked(prisma.$transaction).mockImplementation(async (fn) => fn(tx as unknown as Prisma.TransactionClient));
  });

  afterEach(() => vi.useRealTimers());

  it.each([
    [{ ProductNo: ' 100 ', FSEIBAN: ' S ', FHINCD: ' P ', FHINMEI: ' Name ' },
      { ProductNo: ' 100 ', FSEIBAN: ' S ', FHINCD: ' P ', FHINMEI: ' Name ' }],
    [{ ProductNo: 0, FSEIBAN: false, FHINCD: ['P'], FHINMEI: { name: 'Name' } },
      { ProductNo: 0, FSEIBAN: false, FHINCD: ['P'], FHINMEI: { name: 'Name' } }],
    [{ ProductNo: null, FSEIBAN: '', FHINCD: null },
      { ProductNo: null, FSEIBAN: '', FHINCD: null, FHINMEI: null }],
    [null, { ProductNo: null, FSEIBAN: null, FHINCD: null, FHINMEI: null }],
  ])('preserves stored JSON and the selected row (%j)', async (rowData, expectedSnapshot) => {
    vi.mocked(prisma.csvDashboardRow.findFirst).mockResolvedValue({ id: 'first', rowData } as never);
    await expect(registerOrderPlacement(input)).resolves.toEqual({
      action: 'created', event: { id: 'event' }, resolvedRowId: 'first', branchState: { id: 'branch' },
    });
    expect(listScheduleRowsByProductNo).toHaveBeenCalledExactlyOnceWith('100');
    expect(prisma.csvDashboardRow.findFirst).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'first' }, select: { id: true, rowData: true },
    });
    expect(tx.orderPlacementEvent.create).toHaveBeenCalledExactlyOnceWith({ data: {
      clientDeviceId: 'device', shelfCodeRaw: 'shelf', manufacturingOrderBarcodeRaw: '100',
      csvDashboardRowId: 'first', scheduleSnapshot: expectedSnapshot, branchNo: 3, actionType: 'CREATE_BRANCH',
      clientRecordId: undefined, slipKind: 'manufacturing_order', placedAt: expect.any(Date), isStale: false,
    } });
    expect(tx.orderPlacementBranchState.create).toHaveBeenCalledExactlyOnceWith({ data: {
      manufacturingOrderBarcodeRaw: '100', branchNo: 3, shelfCodeRaw: 'shelf', csvDashboardRowId: 'first',
      scheduleSnapshot: expectedSnapshot, lastEventId: 'event', slipKind: 'manufacturing_order',
    } });
  });

  it.each([
    [null, null, 1], [2, 5, 6], [null, 5, 6], [7, 5, 8]
  ])('allocates after both current (%s) and historical (%s) branch numbers', async (current, historical, next) => {
    vi.mocked(prisma.csvDashboardRow.findFirst).mockResolvedValue({ id: 'first', rowData: {} } as never);
    tx.orderPlacementBranchState.aggregate.mockResolvedValue({ _max: { branchNo: current } });
    tx.orderPlacementEvent.aggregate.mockResolvedValue({ _max: { branchNo: historical } });
    await registerOrderPlacement(input);
    for (const model of [tx.orderPlacementBranchState, tx.orderPlacementEvent]) {
      expect(model.aggregate).toHaveBeenCalledExactlyOnceWith({
        where: { manufacturingOrderBarcodeRaw: '100' }, _max: { branchNo: true }
      });
      expect(model.create).toHaveBeenCalledWith({ data: expect.objectContaining({ branchNo: next }) });
    }
  });

  it('preserves the error when the selected row disappears, without writing', async () => {
    vi.mocked(prisma.csvDashboardRow.findFirst).mockResolvedValue(null);
    await expect(registerOrderPlacement(input)).rejects.toMatchObject({
      statusCode: 404, code: 'ORDER_PLACEMENT_SCHEDULE_NOT_FOUND', message: 'スケジュール行の取得に失敗しました',
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('does not read or write when there are no candidates', async () => {
    vi.mocked(listScheduleRowsByProductNo).mockResolvedValue([]);
    await expect(registerOrderPlacement(input)).rejects.toMatchObject({
      statusCode: 404, code: 'ORDER_PLACEMENT_SCHEDULE_NOT_FOUND', message: '製造order番号に一致するスケジュール行がありません',
    });
    expect(prisma.csvDashboardRow.findFirst).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('propagates snapshot read failures without writing', async () => {
    const failure = new Error('snapshot read unavailable');
    vi.mocked(prisma.csvDashboardRow.findFirst).mockRejectedValue(failure);
    await expect(registerOrderPlacement(input)).rejects.toBe(failure);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  const poInput = { ...input, manufacturingOrderBarcodeRaw: '4501238876', slipKind: 'purchase_order' as const };
  const poRow = { seiban: 'S', purchasePartCodeRaw: 'MAT1', purchasePartName: '材料' };

  it('registers a purchase order with one non-empty seiban using the existing snapshot keys', async () => {
    vi.mocked(findPurchaseOrderLookupRows).mockResolvedValue([poRow, { ...poRow, seiban: ' S ' }, { ...poRow, seiban: '' }] as never);
    await expect(registerOrderPlacement(poInput)).resolves.toMatchObject({ resolvedRowId: null });
    expect(findPurchaseOrderLookupRows).toHaveBeenCalledWith('4501238876');
    for (const model of [tx.orderPlacementEvent, tx.orderPlacementBranchState]) {
      expect(model.create).toHaveBeenCalledWith({ data: expect.objectContaining({
        manufacturingOrderBarcodeRaw: '4501238876', csvDashboardRowId: null, slipKind: 'purchase_order', branchNo: 3,
        scheduleSnapshot: { FSEIBAN: 'S', FHINCD: 'MAT1', FHINMEI: '材料', PurchaseOrderNo: '4501238876' }
      }) });
    }
    expect(listScheduleRowsByProductNo).not.toHaveBeenCalled();
  });

  it.each([
    [[], 404, 'ORDER_PLACEMENT_PURCHASE_ORDER_NOT_FOUND', 'この注文番号は購買データにありません'],
    [[poRow, { ...poRow, seiban: 'OTHER' }], 409, 'ORDER_PLACEMENT_PURCHASE_ORDER_AMBIGUOUS', 'この注文番号は製番が複数あります']
  ])('rejects unusable purchase rows (%j)', async (rows, statusCode, code, message) => {
    vi.mocked(findPurchaseOrderLookupRows).mockResolvedValue(rows as never);
    await expect(registerOrderPlacement(poInput)).rejects.toMatchObject({ statusCode, code, message });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['123456789', '12345678901', '123456789A'])('rejects non-10-digit PO %s', async (number) => {
    await expect(registerOrderPlacement({ ...poInput, manufacturingOrderBarcodeRaw: number })).rejects.toMatchObject({
      statusCode: 400, message: '注文番号は10桁の数字で読んでください'
    });
    expect(findPurchaseOrderLookupRows).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('returns the existing event and current branch on replay without lookup or creation', async () => {
    const event = { id: 'original', csvDashboardRowId: null, manufacturingOrderBarcodeRaw: '4501238876', branchNo: 2 };
    const branchState = { id: 'branch', shelfCodeRaw: 'moved shelf' };
    vi.mocked(prisma.orderPlacementEvent.findUnique).mockResolvedValue(event as never);
    vi.mocked(prisma.orderPlacementBranchState.findUnique).mockResolvedValue(branchState as never);
    await expect(registerOrderPlacement({ ...poInput, clientRecordId: 'record' })).resolves.toEqual({ event, branchState, resolvedRowId: null, action: 'created' });
    expect(prisma.orderPlacementBranchState.findUnique).toHaveBeenCalledWith({ where: {
      manufacturingOrderBarcodeRaw_branchNo: { manufacturingOrderBarcodeRaw: '4501238876', branchNo: 2 }
    } });
    expect(findPurchaseOrderLookupRows).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('treats a replay whose branch was deleted as already registered', async () => {
    const event = { id: 'original', csvDashboardRowId: null, manufacturingOrderBarcodeRaw: '4501238876', branchNo: 2, shelfCodeRaw: 'A-1' };
    vi.mocked(prisma.orderPlacementEvent.findUnique).mockResolvedValue(event as never);
    vi.mocked(prisma.orderPlacementBranchState.findUnique).mockResolvedValue(null);
    await expect(registerOrderPlacement({ ...poInput, clientRecordId: 'record' })).resolves.toEqual({
      action: 'created', event, branchState: { id: '', branchNo: 2, shelfCodeRaw: 'A-1' }, resolvedRowId: null
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('re-reads the winning record after a concurrent unique constraint failure', async () => {
    vi.mocked(findPurchaseOrderLookupRows).mockResolvedValue([poRow] as never);
    vi.mocked(prisma.orderPlacementEvent.findUnique).mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'winner', csvDashboardRowId: null } as never);
    vi.mocked(prisma.orderPlacementBranchState.findUnique).mockResolvedValue({ id: 'branch' } as never);
    vi.mocked(prisma.$transaction).mockRejectedValue(new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: '5' }));
    await expect(registerOrderPlacement({ ...poInput, clientRecordId: 'record' })).resolves.toMatchObject({ event: { id: 'winner' } });
    expect(prisma.orderPlacementEvent.findUnique).toHaveBeenCalledTimes(2);
    expect(tx.orderPlacementEvent.create).not.toHaveBeenCalled();
  });

  it.each([-300001, -300000, 0, 3600000, 604800000, 604800001])('accepts or clamps client time (age %i ms)', async (age) => {
    vi.useFakeTimers();
    const now = new Date('2026-10-23T12:00:00Z');
    vi.setSystemTime(now);
    vi.mocked(findPurchaseOrderLookupRows).mockResolvedValue([poRow] as never);
    const placedAt = new Date(now.getTime() - age);
    await registerOrderPlacement({ ...poInput, placedAt: placedAt.toISOString() });
    expect(tx.orderPlacementEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      placedAt: age <= -300000 || age > 604800000 ? now : placedAt
    }) });
  });

  it.each([0, 1, 5])('creates the requested stamp %i without automatic numbering', async (branchNo) => {
    vi.mocked(prisma.csvDashboardRow.findFirst).mockResolvedValue({ id: 'first', rowData: {} } as never);
    await expect(registerOrderPlacement({ ...input, branchNo })).resolves.toMatchObject({ action: 'created' });
    expect(tx.$executeRaw).toHaveBeenCalledOnce();
    expect(tx.orderPlacementBranchState.findMany).toHaveBeenCalledWith({ where: { manufacturingOrderBarcodeRaw: '100' } });
    for (const model of [tx.orderPlacementEvent, tx.orderPlacementBranchState]) {
      expect(model.aggregate).not.toHaveBeenCalled();
      expect(model.create).toHaveBeenCalledWith({ data: expect.objectContaining({ branchNo }) });
    }
    expect(tx.orderPlacementEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ actionType: 'CREATE_BRANCH' }) });
  });

  const existing = { id: 'branch', branchNo: 2, shelfCodeRaw: 'old shelf', lastEventId: 'old-event',
    csvDashboardRowId: 'original-row', scheduleSnapshot: { FSEIBAN: 'original' }, slipKind: 'purchase_order' };
  it.each([0, 2])('moves existing stamp %i with its snapshot and replay identity', async (branchNo) => {
    const state = { ...existing, branchNo };
    vi.mocked(prisma.orderPlacementBranchState.findFirst).mockResolvedValue(state as never);
    vi.mocked(listScheduleRowsByProductNo).mockResolvedValue([]);
    vi.mocked(findPurchaseOrderLookupRows).mockResolvedValue([]);
    tx.orderPlacementBranchState.findMany.mockResolvedValue([state]);
    tx.orderPlacementBranchState.update.mockResolvedValue({ ...state, shelfCodeRaw: 'shelf' });
    await expect(registerOrderPlacement({ ...poInput, branchNo, clientRecordId: 'record' })).resolves.toMatchObject({
      action: 'moved', resolvedRowId: 'original-row', branchState: { branchNo, shelfCodeRaw: 'shelf' }
    });
    expect(tx.orderPlacementEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      branchNo, actionType: 'MOVE_BRANCH', clientRecordId: 'record', slipKind: 'purchase_order',
      scheduleSnapshot: existing.scheduleSnapshot, csvDashboardRowId: 'original-row'
    }) });
    expect(tx.orderPlacementBranchState.update).toHaveBeenCalledWith({ where: { id: 'branch' }, data: { shelfCodeRaw: 'shelf', lastEventId: 'event' } });
    expect(findPurchaseOrderLookupRows).not.toHaveBeenCalled();
    expect(listScheduleRowsByProductNo).not.toHaveBeenCalled();
    expect(tx.orderPlacementBranchState.create).not.toHaveBeenCalled();
  });

  it('returns the current state without writing when the shelf is unchanged', async () => {
    vi.mocked(prisma.orderPlacementBranchState.findFirst).mockResolvedValue(existing as never);
    tx.orderPlacementBranchState.findMany.mockResolvedValue([{ ...existing, shelfCodeRaw: 'shelf' }]);
    tx.orderPlacementEvent.findUniqueOrThrow.mockResolvedValue({ id: 'old-event' });
    await expect(registerOrderPlacement({ ...input, branchNo: 2 })).resolves.toMatchObject({
      action: 'unchanged', event: { id: 'old-event' }, branchState: { shelfCodeRaw: 'shelf' }
    });
    expect(tx.orderPlacementEvent.create).not.toHaveBeenCalled();
    expect(tx.orderPlacementBranchState.update).not.toHaveBeenCalled();
    expect(tx.orderPlacementBranchState.create).not.toHaveBeenCalled();
    expect(listScheduleRowsByProductNo).not.toHaveBeenCalled();
  });

  it.each([[0, 1], [0, 6], [1, 0], [5, 0]])('replaces stamp %i conflicts with existing stamp %i when newer', async (branchNo, current) => {
    tx.orderPlacementBranchState.findMany.mockResolvedValue([{ ...existing, branchNo: current }]);
    await expect(registerOrderPlacement({ ...input, branchNo })).resolves.toMatchObject({ action: 'created' });
    expect(tx.orderPlacementBranchState.deleteMany).toHaveBeenCalledExactlyOnceWith({ where: { id: { in: ['branch'] } } });
    expect(tx.orderPlacementBranchState.create).toHaveBeenCalledWith({ data: expect.objectContaining({ branchNo }) });
    expect(tx.orderPlacementBranchState.update).not.toHaveBeenCalled();
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.orderPlacementBranchState.deleteMany.mock.invocationCallOrder[0]);
    expect(tx.orderPlacementBranchState.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(tx.orderPlacementBranchState.create.mock.invocationCallOrder[0]);
  });

  it.each([0, 2])('stores an older scan for stamp %i without moving the current shelf', async (branchNo) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-27T12:00:00Z'));
    const state = { ...existing, branchNo, updatedAt: new Date('2026-10-27T09:00:00Z') };
    vi.mocked(prisma.orderPlacementBranchState.findFirst).mockResolvedValue(state as never);
    tx.orderPlacementBranchState.findMany.mockResolvedValue([state]);
    tx.orderPlacementEvent.findUniqueOrThrow.mockResolvedValue({ id: 'old-event', placedAt: new Date('2026-10-27T11:00:00Z') });
    await expect(registerOrderPlacement({ ...input, branchNo, placedAt: '2026-10-27T10:00:00Z', clientRecordId: 'late-record' })).resolves.toEqual({
      event: { id: 'event' }, branchState: state, resolvedRowId: 'original-row', action: 'stale'
    });
    expect(tx.orderPlacementEvent.findUniqueOrThrow).toHaveBeenCalledExactlyOnceWith({ where: { id: 'old-event' } });
    expect(tx.orderPlacementEvent.create).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({
      clientRecordId: 'late-record', placedAt: new Date('2026-10-27T10:00:00Z'), shelfCodeRaw: 'shelf', branchNo, actionType: 'MOVE_BRANCH'
    }) });
    expect(tx.orderPlacementBranchState.update).not.toHaveBeenCalled();
    expect(tx.orderPlacementBranchState.create).not.toHaveBeenCalled();
    expect(tx.orderPlacementBranchState.deleteMany).not.toHaveBeenCalled();
  });

  it('stores an older same-shelf scan even without a replay identity', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-27T12:00:00Z'));
    const state = { ...existing, shelfCodeRaw: 'shelf' };
    vi.mocked(prisma.orderPlacementBranchState.findFirst).mockResolvedValue(state as never);
    tx.orderPlacementBranchState.findMany.mockResolvedValue([state]);
    tx.orderPlacementEvent.findUniqueOrThrow.mockResolvedValue({ placedAt: new Date('2026-10-27T11:00:00Z') });
    await expect(registerOrderPlacement({ ...input, branchNo: 2, placedAt: '2026-10-27T10:00:00Z' })).resolves.toMatchObject({ action: 'stale', branchState: state });
    expect(tx.orderPlacementEvent.create).toHaveBeenCalledOnce();
    expect(tx.orderPlacementBranchState.update).not.toHaveBeenCalled();
  });

  it.each(['2026-10-27T09:00:00Z', '2026-10-27T10:30:00Z', '2026-10-27T11:00:00Z', '2026-10-27T11:30:00Z'])(
    'compares no-distribution with the newest of all conflicting events (%s)', async (placedAt) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-10-27T12:00:00Z'));
      const states = [
        { ...existing, id: 'branch-1', branchNo: 1, lastEventId: 'event-1' },
        { ...existing, id: 'branch-2', branchNo: 2, lastEventId: 'event-2' }
      ];
      tx.orderPlacementBranchState.findMany.mockResolvedValue(states);
      tx.orderPlacementEvent.findUniqueOrThrow.mockImplementation(async ({ where }) => ({
        placedAt: new Date(where.id === 'event-1' ? '2026-10-27T10:00:00Z' : '2026-10-27T11:00:00Z')
      }));
      const stale = placedAt < '2026-10-27T11:00:00Z';
      const result = await registerOrderPlacement({ ...input, branchNo: 0, placedAt });
      expect(result.action).toBe(stale ? 'stale' : 'created');
      expect(tx.orderPlacementEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ branchNo: 0, actionType: 'CREATE_BRANCH' }) });
      if (stale) {
        expect(result.branchState).toEqual(states[1]);
        expect(tx.orderPlacementBranchState.deleteMany).not.toHaveBeenCalled();
        expect(tx.orderPlacementBranchState.create).not.toHaveBeenCalled();
      } else {
        expect(tx.orderPlacementBranchState.deleteMany).toHaveBeenCalledExactlyOnceWith({ where: { id: { in: ['branch-1', 'branch-2'] } } });
        expect(tx.orderPlacementBranchState.create).toHaveBeenCalledOnce();
      }
      expect(tx.orderPlacementBranchState.update).not.toHaveBeenCalled();
    }
  );

  it.each(['2026-10-27T10:00:00Z', '2026-10-27T10:59:59Z'])('keeps no-distribution when a numbered scan is older (%s)', async (placedAt) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-27T12:00:00Z'));
    const state = { ...existing, branchNo: 0 };
    tx.orderPlacementBranchState.findMany.mockResolvedValue([state]);
    tx.orderPlacementEvent.findUniqueOrThrow.mockResolvedValue({ placedAt: new Date('2026-10-27T11:00:00Z') });
    await expect(registerOrderPlacement({ ...input, branchNo: 3, placedAt })).resolves.toMatchObject({ action: 'stale', branchState: state });
    expect(tx.orderPlacementEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ branchNo: 3, actionType: 'CREATE_BRANCH' }) });
    expect(tx.orderPlacementBranchState.deleteMany).not.toHaveBeenCalled();
    expect(tx.orderPlacementBranchState.create).not.toHaveBeenCalled();
  });

  it('replays MOVE_BRANCH without moving a branch back after a later move', async () => {
    const event = { id: 'move', actionType: 'MOVE_BRANCH', branchNo: 2, manufacturingOrderBarcodeRaw: '100', csvDashboardRowId: 'original-row' };
    vi.mocked(prisma.orderPlacementEvent.findUnique).mockResolvedValue(event as never);
    vi.mocked(prisma.orderPlacementBranchState.findUnique).mockResolvedValue({ ...existing, shelfCodeRaw: 'later shelf' } as never);
    await expect(registerOrderPlacement({ ...input, branchNo: 2, clientRecordId: 'record' })).resolves.toMatchObject({
      action: 'moved', event, branchState: { shelfCodeRaw: 'later shelf' }
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('checks replay again after acquiring the order lock', async () => {
    tx.orderPlacementEvent.findUnique.mockResolvedValue({ id: 'move', actionType: 'MOVE_BRANCH', branchNo: 2 });
    tx.orderPlacementBranchState.findUnique.mockResolvedValue(existing);
    await expect(registerOrderPlacement({ ...input, branchNo: 2, clientRecordId: 'record' })).resolves.toMatchObject({ action: 'moved' });
    expect(tx.orderPlacementBranchState.findMany).not.toHaveBeenCalled();
    expect(tx.orderPlacementEvent.create).not.toHaveBeenCalled();
  });

  it.each(['manufacturing_order', 'purchase_order'] as const)('resolves a new %s stamp before starting the transaction', async (slipKind) => {
    vi.mocked(findPurchaseOrderLookupRows).mockResolvedValue([poRow] as never);
    await registerOrderPlacement({ ...(slipKind === 'purchase_order' ? poInput : input), slipKind, branchNo: 3 });
    expect(prisma.orderPlacementBranchState.findFirst).toHaveBeenCalledWith({ where: {
      manufacturingOrderBarcodeRaw: slipKind === 'purchase_order' ? '4501238876' : '100', branchNo: 3
    } });
    const lookup = slipKind === 'purchase_order' ? findPurchaseOrderLookupRows : listScheduleRowsByProductNo;
    const calls = [
      vi.mocked(prisma.orderPlacementBranchState.findFirst).mock.invocationCallOrder[0],
      vi.mocked(lookup).mock.invocationCallOrder[0],
      ...(slipKind === 'manufacturing_order' ? [vi.mocked(prisma.csvDashboardRow.findFirst).mock.invocationCallOrder[0]] : []),
      vi.mocked(prisma.$transaction).mock.invocationCallOrder[0],
      tx.$executeRaw.mock.invocationCallOrder[0],
      tx.orderPlacementEvent.create.mock.invocationCallOrder[0]
    ];
    expect(calls.every((call) => typeof call === 'number')).toBe(true);
    expect(calls).toEqual([...calls].sort((a, b) => a - b));
    expect(lookup).toHaveBeenCalledOnce();
  });

  it('resolves inside the lock only when a previously existing stamp disappeared', async () => {
    vi.mocked(prisma.orderPlacementBranchState.findFirst).mockResolvedValue(existing as never);
    await expect(registerOrderPlacement({ ...input, branchNo: 2 })).resolves.toMatchObject({ action: 'created' });
    expect(vi.mocked(listScheduleRowsByProductNo).mock.invocationCallOrder[0]).toBeGreaterThan(tx.$executeRaw.mock.invocationCallOrder[0]);
  });

  it('records an unchanged request and replays it without undoing a later move', async () => {
    let current = { ...existing, shelfCodeRaw: 'shelf' };
    const events = new Map<string, { id: string; clientRecordId?: string }>();
    vi.mocked(prisma.orderPlacementBranchState.findFirst).mockImplementation(async () => current as never);
    vi.mocked(prisma.orderPlacementBranchState.findUnique).mockImplementation(async () => current as never);
    vi.mocked(prisma.orderPlacementEvent.findUnique).mockImplementation(async (args) => (events.get(args.where.clientRecordId!) ?? null) as never);
    tx.orderPlacementBranchState.findMany.mockImplementation(async () => [current]);
    tx.orderPlacementEvent.create.mockImplementation(async ({ data }) => {
      const event = { ...data, id: `event-${events.size}` };
      events.set(data.clientRecordId, event);
      return event;
    });
    tx.orderPlacementBranchState.update.mockImplementation(async ({ data }) => { current = { ...current, ...data }; return current; });
    const unchanged = { ...input, branchNo: 2, clientRecordId: 'unchanged-record' };
    await expect(registerOrderPlacement(unchanged)).resolves.toMatchObject({ action: 'unchanged' });
    expect(tx.orderPlacementEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      clientRecordId: 'unchanged-record', actionType: 'MOVE_BRANCH', branchNo: 2, shelfCodeRaw: 'shelf'
    }) });
    expect(current.lastEventId).toBe('event-0');
    await registerOrderPlacement({ ...input, branchNo: 2, shelfCodeRaw: 'later shelf', clientRecordId: 'move-record' });
    await expect(registerOrderPlacement(unchanged)).resolves.toMatchObject({
      action: 'moved', event: { id: 'event-0' }, branchState: { shelfCodeRaw: 'later shelf', lastEventId: 'event-1' }
    });
    expect(tx.orderPlacementEvent.create).toHaveBeenCalledTimes(2);
    expect(tx.orderPlacementBranchState.update).toHaveBeenCalledTimes(2);
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(listScheduleRowsByProductNo).not.toHaveBeenCalled();
  });

  it('preserves automatic numbering when replacing older no-distribution', async () => {
    tx.orderPlacementBranchState.findMany.mockResolvedValue([{ ...existing, branchNo: 0 }]);
    await expect(registerOrderPlacement(input)).resolves.toMatchObject({ action: 'created' });
    expect(tx.orderPlacementBranchState.deleteMany).toHaveBeenCalledExactlyOnceWith({ where: { id: { in: ['branch'] } } });
    expect(tx.orderPlacementBranchState.create).toHaveBeenCalledWith({ data: expect.objectContaining({ branchNo: 3 }) });
  });

  it('creates another numbered stamp alongside an existing numbered stamp', async () => {
    tx.orderPlacementBranchState.findMany.mockResolvedValue([existing]);
    await expect(registerOrderPlacement({ ...input, branchNo: 3 })).resolves.toMatchObject({ action: 'created' });
    expect(tx.orderPlacementBranchState.create).toHaveBeenCalledWith({ data: expect.objectContaining({ branchNo: 3 }) });
    expect(tx.orderPlacementBranchState.update).not.toHaveBeenCalled();
  });

});

describe('order placement replay of stale records', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(prisma.$transaction).mockImplementation(async (fn) => (fn as (client: typeof tx) => unknown)(tx) as never);
  });

  it('answers stale again with the current branch when the first answer was stale', async () => {
    const event = { id: 'old', manufacturingOrderBarcodeRaw: '100', branchNo: 0, shelfCodeRaw: 'scanner shelf',
      csvDashboardRowId: null, actionType: 'CREATE_BRANCH', placedAt: new Date('2026-10-27T10:00:00Z'),
      createdAt: new Date('2026-10-27T12:00:00Z') };
    const current = { id: 'branch-2', branchNo: 2, shelfCodeRaw: 'phone shelf', csvDashboardRowId: 'row', lastEventId: 'newer' };
    vi.mocked(prisma.orderPlacementEvent.findUnique).mockResolvedValue(event as never);
    vi.mocked(prisma.orderPlacementBranchState.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.orderPlacementEvent.findFirst).mockResolvedValue({ id: 'newer', branchNo: 2 } as never);
    vi.mocked(prisma.orderPlacementBranchState.findFirst).mockResolvedValue(current as never);
    const result = await registerOrderPlacement({ ...input, branchNo: 0, clientRecordId: '00000000-0000-4000-8000-000000000001' });
    expect(result).toMatchObject({ action: 'stale', branchState: current, event: { id: 'old' } });
    expect(prisma.orderPlacementEvent.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      createdAt: { lt: event.createdAt }, placedAt: { gt: event.placedAt }, OR: [{ branchNo: 0 }, { branchNo: { gt: 0 } }]
    }) }));
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a placement scanned before a related tombstone without resurrecting the branch', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-27T12:00:00Z'));
    vi.mocked(prisma.orderPlacementEvent.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.orderPlacementBranchState.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValue({ id: 'device' } as never);
    vi.mocked(listScheduleRowsByProductNo).mockResolvedValue([candidate]);
    vi.mocked(prisma.csvDashboardRow.findFirst).mockResolvedValue({ id: 'first', rowData: {} } as never);
    tx.orderPlacementEvent.findUnique.mockResolvedValue(null);
    tx.orderPlacementBranchState.findMany.mockResolvedValue([]);
    tx.orderPlacementBranchTombstone.findMany.mockResolvedValue([
      { manufacturingOrderBarcodeRaw: '100', branchNo: 0, deletedAt: new Date('2026-10-27T11:00:00Z') }
    ]);
    tx.orderPlacementEvent.create.mockResolvedValue({ id: 'stale-ev', branchNo: 0, isStale: true });

    const result = await registerOrderPlacement({
      ...input, branchNo: 0, placedAt: '2026-10-27T10:00:00Z', clientRecordId: 'offline-old'
    });
    expect(result).toEqual({
      event: { id: 'stale-ev', branchNo: 0, isStale: true },
      branchState: { id: '', branchNo: 0, shelfCodeRaw: '' },
      resolvedRowId: null,
      action: 'stale'
    });
    expect(tx.orderPlacementEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ branchNo: 0, actionType: 'CREATE_BRANCH', isStale: true })
    });
    expect(tx.orderPlacementBranchState.create).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('creates a new placement when scanned at or after the tombstone deletedAt', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-27T12:00:00Z'));
    vi.mocked(prisma.orderPlacementEvent.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.orderPlacementBranchState.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValue({ id: 'device' } as never);
    vi.mocked(listScheduleRowsByProductNo).mockResolvedValue([candidate]);
    vi.mocked(prisma.csvDashboardRow.findFirst).mockResolvedValue({ id: 'first', rowData: {} } as never);
    tx.orderPlacementEvent.findUnique.mockResolvedValue(null);
    tx.orderPlacementBranchState.findMany.mockResolvedValue([]);
    tx.orderPlacementBranchTombstone.findMany.mockResolvedValue([
      { manufacturingOrderBarcodeRaw: '100', branchNo: 0, deletedAt: new Date('2026-10-27T11:00:00Z') }
    ]);
    tx.orderPlacementEvent.create.mockResolvedValue({ id: 'new-ev', branchNo: 0, isStale: false });
    tx.orderPlacementBranchState.create.mockResolvedValue({ id: 'new-branch', branchNo: 0, shelfCodeRaw: 'shelf' });

    const result = await registerOrderPlacement({
      ...input, branchNo: 0, placedAt: '2026-10-27T11:00:01Z', clientRecordId: 'after-delete'
    });
    expect(result).toMatchObject({ action: 'created', branchState: { id: 'new-branch' } });
    expect(tx.orderPlacementEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ isStale: false })
    });
    expect(tx.orderPlacementBranchState.create).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it('replays a tombstone-stale event as stale without resurrecting or misclassifying', async () => {
    const event = {
      id: 'stale-ev', manufacturingOrderBarcodeRaw: '100', branchNo: 0, shelfCodeRaw: 'shelf',
      csvDashboardRowId: 'first', actionType: 'CREATE_BRANCH', isStale: true, placedAt: new Date('2026-10-27T10:00:00Z')
    };
    vi.mocked(prisma.orderPlacementEvent.findUnique).mockResolvedValue(event as never);
    vi.mocked(prisma.orderPlacementBranchState.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.orderPlacementBranchState.findMany).mockResolvedValue([]);

    const result = await registerOrderPlacement({ ...input, branchNo: 0, clientRecordId: 'offline-old' });
    expect(result).toEqual({
      event, branchState: { id: '', branchNo: 0, shelfCodeRaw: '' }, resolvedRowId: null, action: 'stale'
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('does not return an older opposite branch shelf when rejected only by a tombstone (initial and replay)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-27T12:00:00Z'));
    const olderOpposite = {
      id: 'branch-1', branchNo: 1, shelfCodeRaw: 'older shelf', lastEventId: 'ev-1',
      csvDashboardRowId: 'row-1', updatedAt: new Date('2026-10-27T09:00:00Z')
    };
    vi.mocked(prisma.orderPlacementEvent.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.orderPlacementBranchState.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValue({ id: 'device' } as never);
    vi.mocked(listScheduleRowsByProductNo).mockResolvedValue([candidate]);
    vi.mocked(prisma.csvDashboardRow.findFirst).mockResolvedValue({ id: 'first', rowData: {} } as never);
    tx.orderPlacementEvent.findUnique.mockResolvedValue(null);
    tx.orderPlacementBranchState.findMany.mockResolvedValue([olderOpposite]);
    tx.orderPlacementEvent.findUniqueOrThrow.mockResolvedValue({ id: 'ev-1', placedAt: new Date('2026-10-27T09:00:00Z') });
    tx.orderPlacementBranchTombstone.findMany.mockResolvedValue([
      { manufacturingOrderBarcodeRaw: '100', branchNo: 2, deletedAt: new Date('2026-10-27T11:00:00Z') }
    ]);
    const createdEvent = {
      id: 'stale-ev', manufacturingOrderBarcodeRaw: '100', branchNo: 0, shelfCodeRaw: 'shelf',
      csvDashboardRowId: 'first', actionType: 'CREATE_BRANCH', isStale: true, placedAt: new Date('2026-10-27T10:00:00Z')
    };
    tx.orderPlacementEvent.create.mockResolvedValue(createdEvent);

    const initial = await registerOrderPlacement({
      ...input, branchNo: 0, placedAt: '2026-10-27T10:00:00Z', clientRecordId: 'tombstone-only'
    });
    expect(initial).toEqual({
      event: createdEvent, branchState: { id: '', branchNo: 0, shelfCodeRaw: '' }, resolvedRowId: null, action: 'stale'
    });
    expect(tx.orderPlacementBranchState.deleteMany).not.toHaveBeenCalled();
    expect(tx.orderPlacementBranchState.create).not.toHaveBeenCalled();

    vi.mocked(prisma.orderPlacementEvent.findUnique).mockResolvedValue(createdEvent as never);
    vi.mocked(prisma.orderPlacementBranchState.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.orderPlacementBranchState.findMany).mockResolvedValue([olderOpposite] as never);
    vi.mocked(prisma.orderPlacementEvent.findUniqueOrThrow).mockResolvedValue({ id: 'ev-1', placedAt: new Date('2026-10-27T09:00:00Z') } as never);
    const replay = await registerOrderPlacement({ ...input, branchNo: 0, clientRecordId: 'tombstone-only' });
    expect(replay).toEqual({
      event: createdEvent, branchState: { id: '', branchNo: 0, shelfCodeRaw: '' }, resolvedRowId: null, action: 'stale'
    });
    vi.useRealTimers();
  });

  it('rejects a scan older than 7 days against a tombstone using pre-clamped input.placedAt', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-10T12:00:00Z'));
    vi.mocked(prisma.orderPlacementEvent.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.orderPlacementBranchState.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValue({ id: 'device' } as never);
    vi.mocked(listScheduleRowsByProductNo).mockResolvedValue([candidate]);
    vi.mocked(prisma.csvDashboardRow.findFirst).mockResolvedValue({ id: 'first', rowData: {} } as never);
    tx.orderPlacementEvent.findUnique.mockResolvedValue(null);
    tx.orderPlacementBranchState.findMany.mockResolvedValue([]);
    tx.orderPlacementBranchTombstone.findMany.mockResolvedValue([
      { manufacturingOrderBarcodeRaw: '100', branchNo: 0, deletedAt: new Date('2026-11-05T12:00:00Z') }
    ]);
    tx.orderPlacementEvent.create.mockResolvedValue({ id: 'very-old-ev', branchNo: 0, isStale: true });

    const result = await registerOrderPlacement({
      ...input, branchNo: 0, placedAt: '2026-11-01T12:00:00Z', clientRecordId: 'very-old'
    });
    expect(result).toEqual({
      event: { id: 'very-old-ev', branchNo: 0, isStale: true },
      branchState: { id: '', branchNo: 0, shelfCodeRaw: '' },
      resolvedRowId: null,
      action: 'stale'
    });
    expect(tx.orderPlacementBranchState.create).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('rejects a >7-day-old pre-delete scan even after the same branch was re-registered', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-10T12:00:00Z'));
    const reRegistered = {
      id: 'branch-re', branchNo: 0, shelfCodeRaw: 'current shelf', lastEventId: 'ev-re',
      csvDashboardRowId: 'row-re', scheduleSnapshot: { FSEIBAN: 'S' }, slipKind: 'manufacturing_order',
      updatedAt: new Date('2026-11-03T12:00:00Z')
    };
    vi.mocked(prisma.orderPlacementEvent.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.orderPlacementBranchState.findFirst).mockResolvedValue(reRegistered as never);
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValue({ id: 'device' } as never);
    tx.orderPlacementEvent.findUnique.mockResolvedValue(null);
    tx.orderPlacementBranchState.findMany.mockResolvedValue([reRegistered]);
    tx.orderPlacementEvent.findUniqueOrThrow.mockResolvedValue({ id: 'ev-re', placedAt: new Date('2026-11-03T12:00:00Z') });
    tx.orderPlacementBranchTombstone.findMany.mockResolvedValue([
      { manufacturingOrderBarcodeRaw: '100', branchNo: 0, deletedAt: new Date('2026-11-02T12:00:00Z') }
    ]);
    tx.orderPlacementEvent.create.mockResolvedValue({ id: 'stale-move', branchNo: 0, isStale: true });

    const result = await registerOrderPlacement({
      ...input, branchNo: 0, placedAt: '2026-11-01T12:00:00Z', clientRecordId: 'very-old-after-reregister'
    });
    expect(result).toEqual({
      event: { id: 'stale-move', branchNo: 0, isStale: true },
      branchState: reRegistered,
      resolvedRowId: 'row-re',
      action: 'stale'
    });
    expect(tx.orderPlacementEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ branchNo: 0, actionType: 'MOVE_BRANCH', isStale: true })
    });
    expect(tx.orderPlacementBranchState.update).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('rejects a >7-day-old pre-delete scan even after an opposite branch was re-registered', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-10T12:00:00Z'));
    const oppositeState = {
      id: 'branch-1', branchNo: 1, shelfCodeRaw: 'current shelf', lastEventId: 'ev-1',
      csvDashboardRowId: 'row-1', scheduleSnapshot: { FSEIBAN: 'S' }, slipKind: 'manufacturing_order',
      updatedAt: new Date('2026-11-03T12:00:00Z')
    };
    vi.mocked(prisma.orderPlacementEvent.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.orderPlacementBranchState.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValue({ id: 'device' } as never);
    vi.mocked(listScheduleRowsByProductNo).mockResolvedValue([candidate]);
    vi.mocked(prisma.csvDashboardRow.findFirst).mockResolvedValue({ id: 'first', rowData: {} } as never);
    tx.orderPlacementEvent.findUnique.mockResolvedValue(null);
    tx.orderPlacementBranchState.findMany.mockResolvedValue([oppositeState]);
    tx.orderPlacementEvent.findUniqueOrThrow.mockResolvedValue({ id: 'ev-1', placedAt: new Date('2026-11-03T12:00:00Z') });
    tx.orderPlacementBranchTombstone.findMany.mockResolvedValue([
      { manufacturingOrderBarcodeRaw: '100', branchNo: 0, deletedAt: new Date('2026-11-02T12:00:00Z') }
    ]);
    tx.orderPlacementEvent.create.mockResolvedValue({ id: 'stale-create', branchNo: 0, isStale: true });

    const result = await registerOrderPlacement({
      ...input, branchNo: 0, placedAt: '2026-11-01T12:00:00Z', clientRecordId: 'very-old-opposite'
    });
    expect(result).toEqual({
      event: { id: 'stale-create', branchNo: 0, isStale: true },
      branchState: { id: '', branchNo: 0, shelfCodeRaw: '' },
      resolvedRowId: null,
      action: 'stale'
    });
    expect(tx.orderPlacementBranchState.deleteMany).not.toHaveBeenCalled();
    expect(tx.orderPlacementBranchState.create).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('excludes is_stale = true events in listPartShelfHistory SQL while keeping legacy NULL rows', async () => {
    const lastPlacedAt = new Date('2026-10-27T11:00:00Z');
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ fhincd: 'PART01', shelfCodeRaw: 'A-1', count: 2, lastPlacedAt }] as never);
    const history = await listPartShelfHistory();
    expect(history).toEqual({ PART01: [{ shelfCodeRaw: 'A-1', count: 2, lastPlacedAt }] });
    const [sqlStrings] = vi.mocked(prisma.$queryRaw).mock.calls[0]!;
    expect(Array.from(sqlStrings as TemplateStringsArray).join('')).toContain('WHERE e.is_stale IS NOT TRUE');
  });

  it('replays a non-stale event as created without querying older event heuristic', async () => {
    const event = {
      id: 'ok-ev', manufacturingOrderBarcodeRaw: '100', branchNo: 0, shelfCodeRaw: 'shelf',
      csvDashboardRowId: 'first', actionType: 'CREATE_BRANCH', isStale: false
    };
    const state = { id: 'b1', branchNo: 0, shelfCodeRaw: 'shelf', csvDashboardRowId: 'first' };
    vi.mocked(prisma.orderPlacementEvent.findUnique).mockResolvedValue(event as never);
    vi.mocked(prisma.orderPlacementBranchState.findUnique).mockResolvedValue(state as never);

    const result = await registerOrderPlacement({ ...input, branchNo: 0, clientRecordId: 'ok-record' });
    expect(result).toEqual({ event, branchState: state, resolvedRowId: 'first', action: 'created' });
    expect(prisma.orderPlacementEvent.findFirst).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
