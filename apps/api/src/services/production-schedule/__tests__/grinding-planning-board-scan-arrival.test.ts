import { beforeEach, describe, expect, it, vi } from 'vitest';
import { boardTarget, type GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const mocks = vi.hoisted(() => ({
  tx: {
    $transaction: vi.fn(),
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    haizenScanEvent: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    productionScheduleGrindingPlanningBoardArrival: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
    productionScheduleGrindingPlanningBoardFirstProcessArrival: { upsert: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
    orderPlacementBranchState: { findMany: vi.fn() }, mobileSlipVerifyRecord: { groupBy: vi.fn() }
  },
  lookup: vi.fn(), bySeiban: vi.fn(), purchases: vi.fn(), rows: vi.fn(), discover: vi.fn(), projection: vi.fn(), pieces: vi.fn(),
  pieceLocks: vi.fn(), stateLock: vi.fn(), parentLock: vi.fn(), parentLocks: vi.fn(), ensureState: vi.fn(), enrich: vi.fn(), policy: vi.fn(), complete: vi.fn(), completePiece: vi.fn(), align: vi.fn()
}));
vi.mock('../../../config/env/load-dotenv.js', () => ({}));
vi.mock('../../../lib/prisma.js', () => ({ prisma: mocks.tx }));
vi.mock('../production-schedule-lookup.service.js', () => ({ listScheduleRowsByProductNo: mocks.lookup, listScheduleRowsByFseiban: mocks.bySeiban }));
vi.mock('../../purchase-order-lookup/purchase-order-lookup-query.service.js', () => ({ findPurchaseOrderLookupRows: mocks.purchases }));
vi.mock('../policies/resource-category-policy.service.js', async importOriginal => ({
  ...await importOriginal<typeof import('../policies/resource-category-policy.service.js')>(), getResourceCategoryPolicy: mocks.policy
}));
vi.mock('../grinding-planning-board/source.js', () => ({ readWinnerRowsByIds: mocks.rows }));
vi.mock('../grinding-planning-board/write-source.js', () => ({ discoverSourceRows: mocks.discover }));
vi.mock('../grinding-planning-board/write.js', () => ({ readLivePieceKeys: mocks.pieces, resolveCurrentProjectionInTransaction: mocks.projection }));
vi.mock('../grinding-planning-board/state.js', () => ({ ensurePlanningBoardState: mocks.ensureState, lockState: mocks.stateLock }));
vi.mock('../sessaku-pieces/piece-key.js', async importOriginal => ({
  ...await importOriginal<typeof import('../sessaku-pieces/piece-key.js')>(), lockSessakuPieceParts: mocks.pieceLocks
}));
vi.mock('../order-assignment/production-schedule-parent-row-lock.service.js', () => ({
  acquireProductionScheduleParentRowLockInTransaction: mocks.parentLock, acquireProductionScheduleParentRowLocksInTransaction: mocks.parentLocks
}));
vi.mock('../process-arrival.service.js', () => ({ enrichRowsWithProcessArrival: mocks.enrich }));
vi.mock('../production-schedule-command.service.js', () => ({ setProductionScheduleRowCompletionIntent: mocks.complete }));
vi.mock('../sessaku-pieces/sessaku-pieces.service.js', () => ({ setSessakuPieceCompletion: mocks.completePiece }));
vi.mock('../grinding-planning-board/mount-auto-completion.js', () => ({ alignPlanningBoardMountTiming: mocks.align }));
import { listGrindingCompletionCandidates, readGrindingScanNext, setGrindingScanCompletion } from '../grinding-planning-board/scan-completion.js';
import { applyGrindingPlanningBoardScanArrival, undoGrindingPlanningBoardScanArrival } from '../grinding-planning-board/write-scan-arrival.js';
import { buildGrindingPlanningBoardRowItemId, projectGrindingPlanningBoard } from '../grinding-planning-board-projection.js';
import { planningBoardArrivalDate } from '../grinding-planning-board/shared.js';

const input = { clientDevice: { name: 'scanner', siteKey: 'factory', location: 'other - scanner' }, manufacturingOrderBarcodeRaw: ' 12345 ' };
const row = (id: string, order: string, resource = 'G1') => ({ id, updatedAt: null, rowData: { FSEIBAN: 'S', FHINCD: 'PART', FSIGENCD: resource, FKOJUN: order, ProductNo: '12345' } });
const item = (id: string, order: string, completed = false, resource = 'G1') => ({
  itemId: id, sourceRowId: id, parentItemId: null, fseiban: 'S', fhincd: 'PART', productNo: '12345',
  processOrder: order, originalResourceCd: resource, isCompleted: completed
} as GrindingPlanningBoardItem);
const run = () => applyGrindingPlanningBoardScanArrival(input);
const arrival = mocks.tx.productionScheduleGrindingPlanningBoardArrival;
const first = mocks.tx.productionScheduleGrindingPlanningBoardFirstProcessArrival;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.tx.$transaction.mockImplementation(async callback => callback(mocks.tx));
  mocks.tx.$queryRaw.mockResolvedValue([]);
  mocks.policy.mockResolvedValue({ grindingResourceCds: ['G1'], cuttingExcludedResourceCds: [] });
  mocks.lookup.mockResolvedValue([{ rowId: 'r', fsigencd: 'G1' }]);
  mocks.rows.mockResolvedValue([row('r', '020')]);
  mocks.discover.mockResolvedValue(new Map([['r', 'r']]));
  mocks.pieces.mockResolvedValue([]);
  mocks.projection.mockResolvedValue({ byItemId: new Map([['r', item('r', '020')]]) });
  mocks.enrich.mockResolvedValue([{ isFirstProcess: false }]);
  arrival.findFirst.mockResolvedValue(null);
  arrival.create.mockResolvedValue({ id: 'created' });
  arrival.findMany.mockResolvedValue([]);
  first.findMany.mockResolvedValue([]);
});

describe('grinding arrival scans', () => {
  it('selects only the smallest incomplete grinding process under the manual-operation locks', async () => {
    mocks.pieces.mockResolvedValue([{ fseiban: 'S' }]);
    mocks.projection.mockResolvedValue({ byItemId: new Map([
      ['later', item('later', '30')], ['done', item('done', '10', true)],
      ['other', item('other', '1', false, 'CUT')], ['next', item('next', '20')]
    ]) });
    expect(await run()).toMatchObject({ resolutionStatus: 'RESOLVED', arrival: { itemId: 'next', siteKey: 'factory' } });
    expect(arrival.create).toHaveBeenCalledExactlyOnceWith({ data: {
      csvDashboardId: expect.any(String), siteKey: 'factory', itemKey: 'next',
      arrivalDate: new Date(`${planningBoardArrivalDate()}T00:00:00.000Z`)
    } });
    expect(mocks.lookup).toHaveBeenCalledWith('12345');
    expect(mocks.discover).toHaveBeenCalledWith([buildGrindingPlanningBoardRowItemId(row('r', '020').rowData)]);
    expect(mocks.projection).toHaveBeenCalledWith(expect.objectContaining({ allowPieceParent: true, itemIds: [] }));
    expect(mocks.pieceLocks.mock.invocationCallOrder[0]).toBeLessThan(mocks.stateLock.mock.invocationCallOrder[0]!);
    expect(mocks.parentLocks).toHaveBeenCalledExactlyOnceWith(mocks.tx, ['r']);
    expect(mocks.parentLock).not.toHaveBeenCalled();
    expect(mocks.stateLock.mock.invocationCallOrder[0]).toBeLessThan(mocks.parentLocks.mock.invocationCallOrder[0]!);
    expect(mocks.parentLocks.mock.invocationCallOrder[0]).toBeLessThan(mocks.projection.mock.invocationCallOrder[0]!);
    expect(first.upsert).not.toHaveBeenCalled();
  });

  it('locks every parent row of the order in one call, sorted and without duplicates', async () => {
    mocks.lookup.mockResolvedValue([{ rowId: 'b', fsigencd: 'G1' }, { rowId: 'a', fsigencd: 'G1' }]);
    mocks.rows.mockResolvedValue([row('b', '020'), row('a', '010')]);
    mocks.discover.mockResolvedValue(new Map([['b', 'b'], ['a', 'a'], ['piece', 'b']]));
    mocks.projection.mockResolvedValue({ byItemId: new Map() });
    await run();
    expect(mocks.parentLocks).toHaveBeenCalledExactlyOnceWith(mocks.tx, ['a', 'b']);
    expect(mocks.parentLock).not.toHaveBeenCalled();
  });

  it('ignores resources outside the site policy before resolving the board', async () => {
    mocks.lookup.mockResolvedValue([{ rowId: 'cut', fsigencd: 'CUT' }, { rowId: 'r', fsigencd: ' g1 ' }]);
    await run();
    expect(mocks.rows).toHaveBeenCalledWith(mocks.tx, ['r']);
    expect(mocks.policy).toHaveBeenCalledWith({ siteKey: 'factory' });
  });

  it('upserts first-process arrived, replacing excluded and refreshing recordedAt', async () => {
    mocks.enrich.mockResolvedValue([{ isFirstProcess: true }]);
    mocks.projection.mockResolvedValue({ byItemId: new Map([['r', { ...item('r', '10'), parentItemId: 'parent' }]]) });
    await run();
    expect(first.upsert).toHaveBeenCalledExactlyOnceWith({
      where: { csvDashboardId_siteKey_itemKey: { csvDashboardId: expect.any(String), siteKey: 'factory', itemKey: 'parent' } },
      create: expect.objectContaining({ itemKey: 'parent', state: 'arrived', recordedAt: expect.any(Date) }),
      update: { state: 'arrived', recordedAt: expect.any(Date) }
    });
    expect(arrival.findFirst).not.toHaveBeenCalled();
    expect(arrival.create).not.toHaveBeenCalled();
  });

  it('does not create another arrival when an earlier date already exists', async () => {
    arrival.findFirst.mockResolvedValue({ arrivalDate: new Date('2020-01-01') });
    expect(await run()).toMatchObject({ resolutionStatus: 'RESOLVED' });
    expect(arrival.findFirst).toHaveBeenCalledWith({ where: { csvDashboardId: expect.any(String), siteKey: 'factory', itemKey: 'r' } });
    expect(arrival.create).not.toHaveBeenCalled();
  });

  it('repeated scans create only once', async () => {
    arrival.create.mockImplementation(async ({ data }) => { arrival.findFirst.mockResolvedValue(data); return data; });
    await run(); await run();
    expect(arrival.create).toHaveBeenCalledOnce();
  });

  it('rejects with 409 instead of skipping a winner row replaced by a concurrent import', async () => {
    mocks.rows.mockResolvedValueOnce([row('r', '020')]).mockResolvedValueOnce([]);
    await expect(run()).rejects.toMatchObject({ statusCode: 409, code: 'HAIZEN_SCAN_STALE_SOURCE' });
    expect(mocks.projection).not.toHaveBeenCalled();
    expect(arrival.create).not.toHaveBeenCalled(); expect(first.upsert).not.toHaveBeenCalled();
  });

  it.each(['unknown', 'non-grinding', 'completed'])('returns UNRESOLVED for %s orders', async reason => {
    if (reason === 'unknown') mocks.lookup.mockResolvedValue([]);
    if (reason === 'non-grinding') mocks.lookup.mockResolvedValue([{ rowId: 'cut', fsigencd: 'CUT' }]);
    if (reason === 'completed') mocks.projection.mockResolvedValue({ byItemId: new Map([['r', item('r', '10', true)]]) });
    expect(await run()).toMatchObject({ resolutionStatus: 'UNRESOLVED', arrival: { reason: 'NO_INCOMPLETE_GRINDING_PROCESS' } });
    expect(arrival.create).not.toHaveBeenCalled(); expect(first.upsert).not.toHaveBeenCalled();
  });

  it.each([null, '', 'shared', 'default', ' shared '])('rejects unassigned factory site %j with 400', async siteKey => {
    await expect(applyGrindingPlanningBoardScanArrival({ ...input, clientDevice: { name: 'scanner', location: 'factory - scanner', siteKey } }))
      .rejects.toMatchObject({ statusCode: 400, code: 'HAIZEN_SCAN_SITE_REQUIRED' });
    expect(mocks.lookup).not.toHaveBeenCalled();
  });

  it.each(['manual', 'external'])('uses the board completion projection for %s completion', async source => {
    const rows = [row('done', '10'), row('next', '20')];
    const details = new Map(rows.map(r => [r.id, {
      updatedAt: null, rowNotes: [], orderSupplements: [],
      productionScheduleProgress: { isCompleted: r.id === 'done' && source === 'manual', updatedAt: new Date() },
      productionScheduleExternalCompletion: { isExternallyCompleted: r.id === 'done' && source === 'external', updatedAt: new Date() }
    }]));
    const projection = projectGrindingPlanningBoard({ rows, details, ranks: { rows: new Map() }, overrides: new Map(),
      seibanOrder: ['S'], category: 'grinding', isResourceInCategory: cd => cd === 'G1' });
    mocks.projection.mockResolvedValue({ byItemId: new Map(projection.allItems.map(i => [i.itemId, i])) });
    expect(await run()).toMatchObject({ resolutionStatus: 'RESOLVED', arrival: { itemId: buildGrindingPlanningBoardRowItemId(rows[1]!.rowData) } });
  });

  const laterCompletion = (id: string) => mocks.tx.$queryRaw.mockImplementation((async (sql: TemplateStringsArray, _site: string, keys: string[]) =>
    String(sql).includes('PlanningBoardTargetChange')
      ? keys.filter(key => key === boardTarget('completion', id)).map(targetKey => ({ targetKey })) : []) as never);
  const completedThenOpen = () => new Map([['one', item('one', '10', true)], ['two', item('two', '20')]]);

  it.each([['after', 'one'], ['before', 'none']])('handles a completion recorded %s the scan', async (when, changed) => {
    mocks.projection.mockResolvedValue({ byItemId: completedThenOpen() });
    laterCompletion(changed);
    expect(await run()).toMatchObject(when === 'after'
      ? { resolutionStatus: 'UNRESOLVED', arrival: { reason: 'PROCESS_COMPLETED_AFTER_SCAN' } }
      : { resolutionStatus: 'RESOLVED', arrival: { itemId: 'two' } });
    expect(arrival.create).toHaveBeenCalledTimes(when === 'after' ? 0 : 1);
    expect(mocks.tx.$executeRaw.mock.calls.filter(([sql]) => String(sql).includes('PlanningBoardTargetChange')))
      .toHaveLength(when === 'after' ? 0 : 1);
  });

  it('leaves the scan unresolved when a split piece was completed after it', async () => {
    mocks.pieces.mockResolvedValue([{ fseiban: 'S' }]);
    mocks.projection.mockImplementation(async ({ allowPieceParent }) => ({ byItemId: allowPieceParent ? completedThenOpen()
      : new Map([['piece:x', { ...item('piece:x', '10', true), parentItemId: 'one' }]]) }));
    laterCompletion('piece:x');
    expect(await run()).toMatchObject({ resolutionStatus: 'UNRESOLVED', arrival: { reason: 'PROCESS_COMPLETED_AFTER_SCAN' } });
    expect(arrival.create).not.toHaveBeenCalled();
  });

  it('records the time of a rescan of an already arrived process', async () => {
    arrival.findFirst.mockResolvedValue({ arrivalDate: new Date('2020-01-01') });
    arrival.findMany.mockResolvedValue([{ itemKey: 'r' }]);
    await run();
    const changes = mocks.tx.$executeRaw.mock.calls.filter(([sql]) => String(sql).includes('PlanningBoardTargetChange'));
    expect(changes.map((call) => call[5])).toEqual([[boardTarget('arrival', 'r')]]);
  });

  const purchase = { seiban: 'S ', purchasePartCodeMatchKey: 'PART', purchasePartCodeNormalized: 'PART', purchasePartName: '足' };
  const purchaseRows = [
    { rowId: 'r', productNo: '0000012345', fhincd: 'PART-001', fsigencd: 'G1' },
    { rowId: 'o', productNo: '0000011111', fhincd: 'PART', fsigencd: 'G1' },
    { rowId: 'x', productNo: '0000099999', fhincd: 'OTHER', fsigencd: 'G1' }
  ];
  const scanPurchase = () => applyGrindingPlanningBoardScanArrival({ ...input, manufacturingOrderBarcodeRaw: '0005554987' });

  it('resolves a purchase order number to the only order with an incomplete grinding process', async () => {
    mocks.lookup.mockResolvedValue([]);
    mocks.purchases.mockResolvedValue([purchase]);
    mocks.bySeiban.mockResolvedValue(purchaseRows);
    mocks.projection.mockResolvedValue({ byItemId: new Map([
      ['r', { ...item('r', '020'), productNo: '0000012345' }], ['o', { ...item('o', '010', true), productNo: '0000011111' }]
    ]) });
    expect(await scanPurchase()).toMatchObject({ resolutionStatus: 'RESOLVED', arrival: { itemId: 'r', productNo: '0005554987' } });
    expect(mocks.purchases).toHaveBeenCalledWith('0005554987');
    expect(mocks.bySeiban).toHaveBeenCalledWith('S');
    expect(mocks.rows).toHaveBeenCalledWith(mocks.tx, ['r', 'o']);
  });

  it('leaves a purchase order number unresolved when two orders have incomplete grinding processes', async () => {
    mocks.lookup.mockResolvedValue([]);
    mocks.purchases.mockResolvedValue([purchase]);
    mocks.bySeiban.mockResolvedValue(purchaseRows);
    mocks.projection.mockResolvedValue({ byItemId: new Map([
      ['r', { ...item('r', '020'), productNo: '0000012345' }], ['o', { ...item('o', '010'), productNo: '0000011111' }]
    ]) });
    expect(await scanPurchase()).toMatchObject({ resolutionStatus: 'UNRESOLVED' });
    expect(arrival.create).not.toHaveBeenCalled();
    expect(first.upsert).not.toHaveBeenCalled();
  });

  it('leaves a purchase order number with several seibans unresolved', async () => {
    mocks.lookup.mockResolvedValue([]);
    mocks.purchases.mockResolvedValue([
      { seiban: 'S', purchasePartCodeMatchKey: 'PART', purchasePartCodeNormalized: 'PART', purchasePartName: '足' },
      { seiban: 'T', purchasePartCodeMatchKey: 'PART', purchasePartCodeNormalized: 'PART', purchasePartName: '足' }
    ]);
    const result = await applyGrindingPlanningBoardScanArrival({ ...input, manufacturingOrderBarcodeRaw: '0005554987' });
    expect(result).toMatchObject({ resolutionStatus: 'UNRESOLVED' });
    expect(mocks.bySeiban).not.toHaveBeenCalled();
    expect(arrival.create).not.toHaveBeenCalled();
  });
});

describe('grinding edge replay', () => {
  it('returns the original response after the next process changes', async () => {
    const events = mocks.tx.haizenScanEvent;
    events.create.mockImplementation(async ({ data }) => events.findUnique.mockResolvedValue(data));
    const edgeRecord = { clientDeviceId: 'scanner', clientRecordId: '6f1c2b0e-4d3a-4f5b-9c1d-2e3f4a5b6c7d', scannedAt: new Date().toISOString() };
    const firstResult = await applyGrindingPlanningBoardScanArrival({ ...input, edgeRecord });
    mocks.projection.mockResolvedValue({ byItemId: new Map([['next', item('next', '30')]]) });
    expect(await applyGrindingPlanningBoardScanArrival({ ...input, edgeRecord })).toEqual(firstResult);
    expect(firstResult).toMatchObject({ resolutionStatus: 'RESOLVED', arrival: { itemKey: 'r', resourceCd: 'G1' } });
    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(3);
    expect(mocks.tx.$executeRaw.mock.calls.filter(([sql]) => String(sql).includes('PlanningBoardTargetChange'))).toHaveLength(1);
    expect(mocks.tx.$executeRaw.mock.calls.filter(([sql]) => String(sql).includes('FOR NO KEY UPDATE'))).toHaveLength(1);
    expect(arrival.create).toHaveBeenCalledOnce();
    expect(events.create).toHaveBeenCalledOnce();
  });
});

describe('grinding arrival scan undo', () => {
  const events = mocks.tx.haizenScanEvent;
  const recordId = '6F1C2B0E-4D3A-4F5B-9C1D-2E3F4A5B6C7D';
  const scanWithEdge = () => applyGrindingPlanningBoardScanArrival({ ...input, edgeRecord: { clientDeviceId: 'scanner', clientRecordId: recordId, scannedAt: new Date().toISOString() } });
  const undo = (orderNumber = '12345') => undoGrindingPlanningBoardScanArrival({ clientDeviceId: 'scanner', arrivalRecordId: recordId, orderNumber });
  const firstKey = { csvDashboardId: expect.any(String), siteKey: 'factory', itemKey: 'r' };
  beforeEach(() => {
    events.create.mockImplementation(async ({ data }) => events.findUnique.mockResolvedValue(data));
    events.update.mockImplementation(async ({ data }) => events.findUnique.mockResolvedValue({ ...(await events.findUnique()), ...data }));
    arrival.deleteMany.mockResolvedValue({ count: 1 });
    first.updateMany.mockResolvedValue({ count: 1 });
    first.deleteMany.mockResolvedValue({ count: 1 });
  });

  it('removes only the arrival row its own scan created, under the board locks, once', async () => {
    const response = await scanWithEdge();
    expect(response).not.toHaveProperty('written');
    vi.clearAllMocks();
    mocks.tx.$transaction.mockImplementation(async callback => callback(mocks.tx));
    expect(await undo()).toEqual({ undone: true });
    expect(arrival.deleteMany).toHaveBeenCalledExactlyOnceWith({ where: { id: 'created' } });
    expect(mocks.parentLocks).toHaveBeenCalledExactlyOnceWith(mocks.tx, ['r']);
    expect(mocks.parentLocks.mock.invocationCallOrder[0]).toBeLessThan(arrival.deleteMany.mock.invocationCallOrder[0]!);
    expect(events.update).toHaveBeenCalledWith({ where: { id: `grinding-edge:scanner:${recordId.toLowerCase()}` },
      data: { scheduleSnapshot: expect.objectContaining({ undoneAt: expect.any(String) }) } });
    expect(await undo()).toEqual({ undone: true });
    expect(arrival.deleteMany).toHaveBeenCalledOnce();
    expect(await scanWithEdge()).toEqual(response);
  });

  it('refuses when the arrival existed before the scan', async () => {
    arrival.findFirst.mockResolvedValue({ arrivalDate: new Date('2020-01-01') });
    await scanWithEdge();
    await expect(undo()).rejects.toMatchObject({ statusCode: 422, code: 'HAIZEN_SCAN_ARRIVAL_NOT_WRITTEN' });
    expect(arrival.deleteMany).not.toHaveBeenCalled();
  });

  it('refuses a completed process and leaves its arrival', async () => {
    await scanWithEdge();
    mocks.projection.mockResolvedValue({ byItemId: new Map([['r', item('r', '020', true)]]) });
    await expect(undo()).rejects.toMatchObject({ statusCode: 422, code: 'COMPLETED_ITEM' });
    expect(arrival.deleteMany).not.toHaveBeenCalled(); expect(events.update).not.toHaveBeenCalled();
  });

  it('refuses when the created row is already gone', async () => {
    await scanWithEdge();
    arrival.deleteMany.mockResolvedValue({ count: 0 });
    await expect(undo()).rejects.toMatchObject({ statusCode: 422, code: 'HAIZEN_SCAN_ARRIVAL_CHANGED' });
    expect(events.update).not.toHaveBeenCalled();
  });

  it('restores the earlier first-process state only where the scan record is unchanged', async () => {
    mocks.enrich.mockResolvedValue([{ isFirstProcess: true }]);
    const earlier = { state: 'excluded', recordedAt: new Date('2026-01-01T00:00:00.000Z') };
    first.findUnique.mockResolvedValue(earlier);
    await scanWithEdge();
    const recordedAt = first.upsert.mock.calls[0]![0].update.recordedAt;
    await undo();
    expect(first.updateMany).toHaveBeenCalledExactlyOnceWith({ where: { ...firstKey, state: 'arrived', recordedAt }, data: earlier });
    expect(first.deleteMany).not.toHaveBeenCalled();
  });

  it('deletes a first-process record that did not exist before the scan, and refuses once it changed', async () => {
    mocks.enrich.mockResolvedValue([{ isFirstProcess: true }]);
    await scanWithEdge();
    first.deleteMany.mockResolvedValue({ count: 0 });
    await expect(undo()).rejects.toMatchObject({ statusCode: 422, code: 'HAIZEN_SCAN_ARRIVAL_CHANGED' });
    expect(first.deleteMany).toHaveBeenCalledExactlyOnceWith({ where: { ...firstKey, state: 'arrived', recordedAt: expect.any(Date) } });
  });

  it('does not undo a first-process arrival that was already arrived before the scan', async () => {
    mocks.enrich.mockResolvedValue([{ isFirstProcess: true }]);
    first.findUnique.mockResolvedValue({ state: 'arrived', recordedAt: new Date('2026-01-01T00:00:00.000Z') });
    await scanWithEdge();
    await expect(undo()).rejects.toMatchObject({ statusCode: 422, code: 'HAIZEN_SCAN_ARRIVAL_NOT_WRITTEN' });
    expect(first.updateMany).not.toHaveBeenCalled(); expect(first.deleteMany).not.toHaveBeenCalled();
  });

  it.each(['excluded', 'arrived'])('records the undo time only on pieces that lose their arrival, not on one already %s itself', async state => {
    const piece = (id: string) => ({ ...item(id, '020'), parentItemId: 'r' });
    mocks.projection.mockResolvedValue({ byItemId: new Map([['a', piece('a')], ['b', piece('b')]]) });
    mocks.enrich.mockResolvedValue([{ isFirstProcess: true }]);
    mocks.tx.orderPlacementBranchState.findMany.mockResolvedValue([]);
    mocks.tx.mobileSlipVerifyRecord.groupBy.mockResolvedValue([]);
    await scanWithEdge();
    const own = { itemKey: 'a', state, recordedAt: new Date() };
    first.findMany.mockResolvedValue([{ itemKey: 'r', state: 'arrived', recordedAt: new Date(0) }, own]);
    first.deleteMany.mockImplementation(async () => { first.findMany.mockResolvedValue([own]); return { count: 1 }; });
    mocks.tx.$executeRaw.mockClear();
    await undo();
    const changes = mocks.tx.$executeRaw.mock.calls.filter(([sql]) => String(sql).includes('PlanningBoardTargetChange'));
    expect(changes.map((call) => call[5])).toEqual([[boardTarget('first-process-arrival', 'b')]]);
  });

  it('rejects an unknown scan and a scan of another slip', async () => {
    await expect(undo()).rejects.toMatchObject({ statusCode: 404, code: 'HAIZEN_SCAN_ARRIVAL_NOT_FOUND' });
    await scanWithEdge();
    await expect(undo('99999')).rejects.toMatchObject({ statusCode: 409, code: 'HAIZEN_SCAN_RECORD_CONFLICT' });
    expect(arrival.deleteMany).not.toHaveBeenCalled();
  });
});

describe('grinding completion scans', () => {
  const order = '0000012345';
  const operation = { orderNumber: order, siteKey: 'factory', locationKey: 'factory - scanner' };
  const operationItem = (id: string, process: string, completed = false, resource = 'G1') =>
    ({ ...item(id, process, completed, resource), productNo: order });
  const piece = (id: string, position: number, completed = false) => ({
    ...operationItem('split', '20', completed), itemId: `piece:${id}`, kind: 'piece' as const,
    pieceId: id, piecePosition: position, manualIsCompleted: completed, pieceSetVersion: 4, itemRevision: 'latest'
  });
  const project = (...items: GrindingPlanningBoardItem[]) =>
    mocks.projection.mockResolvedValue({ byItemId: new Map(items.map((entry) => [entry.itemId, entry])) });

  it('lists only open grinding winner rows in process order and keeps only the first piece', async () => {
    mocks.lookup.mockResolvedValue([{ rowId: 'r', fsigencd: 'G1' }, { rowId: 'loser', fsigencd: 'G1' }]);
    project(operationItem('last', '100'), piece('second', 2), operationItem('done', '5', true),
      operationItem('cut', '8', false, 'CUT'), operationItem('early', '9'), piece('first', 1),
      { ...operationItem('another-order', '7'), productNo: '0000099999' });
    expect(await listGrindingCompletionCandidates(order, 'factory')).toEqual({ productNo: order, candidates: [
      { rowId: 'early', resourceCd: 'G1', processOrder: '9' },
      { rowId: 'piece:first', resourceCd: 'G1', processOrder: '20' },
      { rowId: 'last', resourceCd: 'G1', processOrder: '100' }
    ] });
    expect(mocks.discover).toHaveBeenCalledExactlyOnceWith([buildGrindingPlanningBoardRowItemId(row('r', '020').rowData)]);
  });

  it('does not promote the second piece after the first is complete', async () => {
    project(piece('second', 2), piece('first', 1, true));
    expect(await listGrindingCompletionCandidates(order, 'factory')).toEqual({ productNo: order, candidates: [] });
    await expect(setGrindingScanCompletion({ ...operation, rowId: 'piece:second', intent: 'complete' }))
      .rejects.toMatchObject({ statusCode: 404 });
    expect(mocks.completePiece).not.toHaveBeenCalled();
  });

  it.each(['complete', 'incomplete'] as const)('sends %s to the same command even when already in that state', async (intent) => {
    project(operationItem('r', '20', intent === 'complete'));
    expect(await setGrindingScanCompletion({ ...operation, rowId: 'r', intent })).toEqual({ success: true });
    expect(mocks.complete).toHaveBeenCalledExactlyOnceWith({ rowId: 'r', locationKey: 'factory - scanner', intent,
      expectedUnsplit: true, boardWrite: expect.objectContaining({ tx: mocks.tx, verify: expect.any(Function) }) });
    expect(mocks.align).toHaveBeenCalledExactlyOnceWith('factory');
  });

  it.each(['complete', 'incomplete'] as const)('applies %s to the same first piece with its current revision', async (intent) => {
    project(piece('second', 2), piece('first', 1, intent === 'complete'));
    expect(await setGrindingScanCompletion({ ...operation, rowId: 'piece:first', intent })).toEqual({ success: true });
    expect(mocks.completePiece).toHaveBeenCalledExactlyOnceWith({
      pieceId: 'first', siteKey: 'factory', expectedPieceSetVersion: 4, itemRevision: 'latest', intent,
      boardOperation: undefined, omitLaneRevisions: true, verifyMount: expect.any(Function)
    });
    expect(mocks.complete).not.toHaveBeenCalled();
    expect(mocks.align).toHaveBeenCalledExactlyOnceWith('factory');
  });

  it('rejects a later arrived process when an earlier process is still open under lock', async () => {
    project(operationItem('r', '20'), operationItem('earlier', '10'));
    arrival.findMany.mockResolvedValue([{ itemKey: 'earlier' }, { itemKey: 'r' }]);
    mocks.complete.mockImplementationOnce(({ boardWrite }) => boardWrite.verify(boardWrite.tx, 'r'));
    await expect(setGrindingScanCompletion({ ...operation, rowId: 'r', intent: 'complete' }))
      .rejects.toMatchObject({ statusCode: 422, code: 'GRINDING_COMPLETION_NOT_ELIGIBLE' });
    expect(mocks.align).not.toHaveBeenCalled();
  });

  it('rejects a winner row replaced before the completion lock', async () => {
    project(operationItem('r', '20'));
    mocks.rows.mockResolvedValueOnce([row('r', '020')]).mockResolvedValueOnce([]);
    mocks.complete.mockImplementationOnce(({ boardWrite }) => boardWrite.verify(boardWrite.tx, 'r'));
    await expect(setGrindingScanCompletion({ ...operation, rowId: 'r', intent: 'complete' }))
      .rejects.toMatchObject({ statusCode: 409, code: 'HAIZEN_SCAN_STALE_SOURCE' });
  });

  it('rejects a row from another order before calling a writer', async () => {
    project({ ...operationItem('other', '20'), productNo: '0000099999' });
    await expect(setGrindingScanCompletion({ ...operation, rowId: 'other', intent: 'complete' }))
      .rejects.toMatchObject({ statusCode: 404, code: 'GRINDING_COMPLETION_ROW_NOT_FOUND' });
    expect(mocks.complete).not.toHaveBeenCalled();
    expect(mocks.align).not.toHaveBeenCalled();
  });
});

describe('touch-free scan decision', () => {
  const order = '0000012345';
  const at = (id: string, process: string, completed = false) => ({ ...item(id, process, completed), productNo: order });
  const project = (...items: GrindingPlanningBoardItem[]) =>
    mocks.projection.mockResolvedValue({ byItemId: new Map(items.map((entry) => [entry.itemId, entry])) });
  const next = () => readGrindingScanNext(order, 'factory');
  // Stores what the arrival scan writes, and answers the decision's lookups from it.
  const recorded = () => {
    const keys = new Set<string>();
    arrival.create.mockImplementation(async ({ data }) => { keys.add(data.itemKey); return data; });
    first.upsert.mockImplementation(async ({ create }) => { keys.add(create.itemKey); return create; });
    const find = async ({ where }: { where: { itemKey: string | { in: string[] } } }) =>
      (typeof where.itemKey === 'string' ? [where.itemKey] : where.itemKey.in).some((key) => keys.has(key)) ? { id: 'a' } : null;
    const findMany = async ({ where }: { where: { itemKey: { in: string[] } } }) =>
      where.itemKey.in.filter((key) => keys.has(key)).map((itemKey) => ({ itemKey }));
    arrival.findFirst.mockImplementation(find as never);
    arrival.findMany.mockImplementation(findMany as never);
    first.findMany.mockImplementation(findMany as never);
    return keys;
  };
  const scan = () => applyGrindingPlanningBoardScanArrival({ ...input, manufacturingOrderBarcodeRaw: order });

  it('offers completion only after the arrival scan recorded the same item', async () => {
    recorded();
    project(at('r', '20'));
    expect(await next()).toEqual({ productNo: order, next: 'arrival', candidates: [] });
    await scan();
    expect(await next()).toEqual({ productNo: order, next: 'complete', candidates: [{ rowId: 'r', resourceCd: 'G1', processOrder: '20' }] });
    expect(first.findMany).toHaveBeenCalledWith(expect.objectContaining({ select: { itemKey: true, state: true, recordedAt: true } }));
  });

  it('asks for the arrival of the next process once the first is complete', async () => {
    recorded();
    project(at('one', '10'), at('two', '20'));
    await scan();
    expect(await next()).toMatchObject({ next: 'complete' });
    project(at('one', '10', true), at('two', '20'));
    expect(await next()).toEqual({ productNo: order, next: 'arrival', candidates: [] });
  });

  it('offers only the arrived process, and nothing when that process has no completion candidate', async () => {
    recorded();
    project(at('one', '10'), at('two', '20'));
    await scan();
    expect(await next()).toEqual({ productNo: order, next: 'complete', candidates: [{ rowId: 'one', resourceCd: 'G1', processOrder: '10' }] });
    // The completion list reads pieces differently; it must never fall through to a later, unarrived process.
    project(at('one', '10'), at('two', '20'));
    mocks.projection.mockResolvedValueOnce({ byItemId: new Map([['one', at('one', '10')], ['two', at('two', '20')]]) })
      .mockResolvedValueOnce({ byItemId: new Map([['one', at('one', '10', true)], ['two', at('two', '20')]]) });
    expect(await next()).toEqual({ productNo: order, next: 'none', candidates: [] });
  });

  it('offers only the arrived row when another machine has the same process order', async () => {
    recorded();
    mocks.policy.mockResolvedValue({ grindingResourceCds: ['G1', 'G2'], cuttingExcludedResourceCds: [] });
    const onG2 = { ...at('g2', '20'), originalResourceCd: 'G2' };
    project(at('g1', '20'), onG2);
    await scan();
    expect(arrival.create).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({ itemKey: 'g1' }) });
    expect(await next()).toEqual({ productNo: order, next: 'complete', candidates: [{ rowId: 'g1', resourceCd: 'G1', processOrder: '20' }] });
    project(at('g1', '20', true), onG2);
    expect(await next()).toEqual({ productNo: order, next: 'arrival', candidates: [] });
  });

  it('also offers a row on another machine of the same process when its arrival was recorded on the board', async () => {
    const keys = recorded();
    mocks.policy.mockResolvedValue({ grindingResourceCds: ['G1', 'G2'], cuttingExcludedResourceCds: [] });
    project(at('g1', '20'), { ...at('g2', '20'), originalResourceCd: 'G2' });
    await scan();
    keys.add('g2');
    expect(await next()).toEqual({ productNo: order, next: 'complete', candidates: [
      { rowId: 'g1', resourceCd: 'G1', processOrder: '20' }, { rowId: 'g2', resourceCd: 'G2', processOrder: '20' }
    ] });
  });

  it('matches a split row by its source row when the arrival read sees the parent', async () => {
    recorded();
    const parent = { ...at('parent', '20'), sourceRowId: 'split' };
    const piece = { ...parent, itemId: 'piece:x', parentItemId: 'parent', pieceId: 'x', piecePosition: 1, manualIsCompleted: false };
    const other = { ...at('z-other', '20'), sourceRowId: 'z-other' };
    project(parent, other);
    await scan();
    mocks.projection.mockResolvedValueOnce({ byItemId: new Map([['parent', parent], ['z-other', other]]) })
      .mockResolvedValueOnce({ byItemId: new Map([['piece:x', piece], ['z-other', other]]) });
    expect(await next()).toEqual({ productNo: order, next: 'complete', candidates: [{ rowId: 'piece:x', resourceCd: 'G1', processOrder: '20' }] });
  });

  it('treats a first-process arrival recorded on the parent as arrived', async () => {
    recorded();
    mocks.enrich.mockResolvedValue([{ isFirstProcess: true }]);
    project({ ...at('r', '10'), parentItemId: 'parent' });
    await scan();
    expect(first.upsert).toHaveBeenCalledOnce();
    expect(await next()).toMatchObject({ next: 'complete' });
  });

  it('reads without writing and answers none when nothing is open', async () => {
    project(at('r', '20', true));
    expect(await next()).toEqual({ productNo: order, next: 'none', candidates: [] });
    mocks.lookup.mockResolvedValue([]);
    mocks.purchases.mockResolvedValue([]);
    expect(await next()).toEqual({ productNo: order, next: 'none', candidates: [] });
    expect(mocks.tx.$transaction).not.toHaveBeenCalled();
    expect(arrival.create).not.toHaveBeenCalled();
    expect(first.upsert).not.toHaveBeenCalled();
  });
});
