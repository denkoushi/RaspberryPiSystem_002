import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma, type ProductionScheduleGrindingPlanningBoardOverride as Override } from '@prisma/client';
import { MAX_ALTERNATE_RANK } from '../grinding-planning-board/shared.js';
import { buildGrindingPlanningBoardRowItemId, projectGrindingPlanningBoard } from '../grinding-planning-board-projection.js';
import { updateGrindingPlanningBoardResourceMove } from '../grinding-planning-board/resource-move.js';
import { updateGrindingPlanningBoardSeibanOrder, updateGrindingPlanningBoardResourceOrderBulk, updateGrindingPlanningBoardOverrides, updateGrindingPlanningBoardRank, writeOverrideIfChanged } from '../grinding-planning-board/write.js';

const mocks = vi.hoisted(() => ({
  tx: { productionScheduleGrindingPlanningBoardProcessState: { upsert: vi.fn() }, productionScheduleResourceMaster: { findMany: vi.fn().mockResolvedValue([]) }, productionScheduleGrindingPlanningBoardState: { update: vi.fn() }, $queryRaw: vi.fn(), $executeRaw: vi.fn(), $transaction: vi.fn(), productionScheduleGrindingPlanningBoardOverride: { upsert: vi.fn(), findMany: vi.fn() }, productionScheduleGrindingPlanningBoardTestBar: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) }, productionScheduleSessakuPieceSet: { findMany: vi.fn().mockResolvedValue([]) },
    productionScheduleSessakuPiece: { findMany: vi.fn().mockResolvedValue([]) },
    csvDashboardIngestRun: { findMany: vi.fn().mockResolvedValue([]) },
    productionScheduleGrindingPlanningBoardResourceCapacity: { findMany: vi.fn().mockResolvedValue([]) },
    productionScheduleGrindingPlanningBoardSettingsVersion: { findUnique: vi.fn().mockResolvedValue(null) },
    productionScheduleGrindingPlanningBoardOperationLedger: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn() },
    productionScheduleGrindingPlanningBoardMount: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null), upsert: vi.fn(), updateMany: vi.fn().mockResolvedValue({ count: 1 }), deleteMany: vi.fn() } },
  cutting: vi.fn().mockReturnValue(false),
  reorder: vi.fn().mockResolvedValue({ reordered: true }),
  excluded: vi.fn().mockResolvedValue([]),
  source: { readLaneCandidateKeys: vi.fn().mockResolvedValue([]), readWinnerProgressRows: vi.fn().mockResolvedValue([]), readWinnerRowsByIds: vi.fn(), readWinnerRowsByFseibans: vi.fn(), readWinnerRowsByLogicalKeyFseibans: vi.fn(), readRowDetails: vi.fn(), readRanks: vi.fn(), readOverrides: vi.fn() }
}));
vi.mock('../grinding-planning-board/read.js', () => ({ readMovedLaneItems: vi.fn() }));
vi.mock('../production-schedule-command.service.js', () => ({ setProductionScheduleRowCompletionIntent: vi.fn() }));
vi.mock('../sessaku-pieces/sessaku-pieces.service.js', () => ({
  setSessakuPieceCompletion: vi.fn(), setSessakuPieceOpCompletion: vi.fn()
}));
vi.mock('../../../lib/prisma.js', () => ({ prisma: mocks.tx }));
vi.mock('../grinding-planning-board/source.js', () => mocks.source);
vi.mock('../grinding-planning-board/schedule-source.js', async (original) => ({ ...await original<typeof import('../grinding-planning-board/schedule-source.js')>(), readScheduleSourceExcludedFseibans: mocks.excluded }));
vi.mock('../grinding-planning-board/test-bars.js', async (original) => ({ ...await original<typeof import('../grinding-planning-board/test-bars.js')>(), reorderPlanningTestBarLane: mocks.reorder }));
vi.mock('../grinding-planning-board/state.js', async original => {
  const actual = await original<typeof import('../grinding-planning-board/state.js')>();
  const state = (seibanOrder: string[]) => {
    const row = { seibanOrder, uncheckedFseibans: [], alternatePartKeys: [] };
    return actual.planningState({ id: 'board', siteKey: 'site', version: 0 }, { grinding: row, cutting: row });
  };
  return {
    ...actual, ensurePlanningBoardState: vi.fn(), getOrCreateState: vi.fn().mockResolvedValue(state(['S', 'H'])),
    lockState: vi.fn().mockResolvedValue(state(['S', 'H'])), readState: vi.fn().mockResolvedValue(state(['S'])),
    boardRevision: () => 'board', assertBoardRevision: vi.fn()
  };
});
vi.mock('../sessaku-pieces/piece-key.js', async (original) => ({
  ...await original<typeof import('../sessaku-pieces/piece-key.js')>(),
  readSessakuPieceSets: vi.fn().mockResolvedValue(new Map()), lockSessakuPieceParts: vi.fn()
}));
vi.mock('../order-assignment/production-schedule-parent-row-lock.service.js', () => ({ acquireProductionScheduleParentRowLockInTransaction: vi.fn() }));
vi.mock('../grinding-planning-board-resource-minutes.service.js', () => ({ getGrindingPlanningBoardResourceMinutes: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../policies/resource-category-policy.service.js', () => ({
  getResourceCategoryPolicy: vi.fn().mockResolvedValue({ cuttingExcludedResourceCds: [] }),
  normalizeProductionScheduleResourceCd: (value: string) => value, isProductionScheduleGrindingResourceCd: () => true, isProductionScheduleCuttingResourceCd: mocks.cutting
}));

const row = { id: 'row', updatedAt: null, rowData: { FSEIBAN: 'S', FHINCD: 'P', FSIGENCD: '305', FKOJUN: '1' } };
const itemKey = buildGrindingPlanningBoardRowItemId(row.rowData);
const detail = { updatedAt: null, rowNotes: [], orderSupplements: [], productionScheduleProgress: null,
  productionScheduleExternalCompletion: null, excelDueDate: new Date('2026-11-13'), excelChangedAt: new Date('2026-10-31') };
const savedOverride = (extra: Partial<Override> = {}): Override => ({
  id: 'override', csvDashboardId: 'dashboard', siteKey: 'site', itemKey, overrideResourceCd: null,
  overrideDueDate: new Date('2026-11-02'), overrideDueDateSetAt: null, dueDateCleared: false, alternateRank: null,
  orderPinned: false, entered: false, specialDueKind: null, specialDueExpiresAt: null, version: 1, createdAt: new Date(0), updatedAt: new Date(0), ...extra
});

describe('planning due input timestamps', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-01T00:00:00Z')); });
  afterEach(() => vi.useRealTimers());

  it.each([
    { name: 'new due', current: undefined, date: '2026-11-02', writes: true },
    { name: 'same inactive stored due', current: savedOverride(), date: '2026-11-02', writes: true },
    { name: 'same effective Excel due', current: savedOverride({ alternateRank: 5 }), date: '2026-11-13', writes: false },
    { name: 'legacy due request keeps the entered flag and rank', current: savedOverride({ alternateRank: 5, entered: true }), date: '2026-11-02', writes: true }
  ])('$name', async ({ current, date, writes }) => {
    const overrides = new Map(current ? [[itemKey, current]] : []);
    mocks.source.readWinnerRowsByIds.mockResolvedValue([row]);
    mocks.source.readWinnerRowsByLogicalKeyFseibans.mockResolvedValue([row]);
    mocks.source.readRowDetails.mockResolvedValue(new Map([['row', detail]]));
    mocks.source.readRanks.mockResolvedValue({ rows: new Map() });
    mocks.source.readOverrides.mockResolvedValue(overrides);
    mocks.tx.productionScheduleResourceMaster.findMany.mockResolvedValue([{ resourceCd: '305' }]);
    mocks.tx.$queryRaw.mockResolvedValue([{ id: 'row' }]);
    mocks.tx.$transaction.mockImplementation(async (callback) => callback(mocks.tx));
    mocks.tx.productionScheduleGrindingPlanningBoardOverride.upsert.mockImplementation(async ({ create, update }) => ({
      ...savedOverride(), ...create, ...update, version: 2
    }));
    const item = projectGrindingPlanningBoard({ rows: [row], details: new Map([['row', detail]]),
      ranks: { rows: new Map() }, overrides, seibanOrder: ['S'], category: 'grinding', isResourceInCategory: () => true }).items[0];
    const result = await updateGrindingPlanningBoardOverrides({ siteKey: 'site', sourceRevision: 'board', items: [{
      itemId: itemKey, itemRevision: item.itemRevision, overrideVersion: item.version, due: { kind: 'date', date }
    }] });
    expect(result.items[0].effectiveDueDate).toBe(date);
    if (!writes) {
      expect(mocks.tx.productionScheduleGrindingPlanningBoardOverride.upsert).not.toHaveBeenCalled();
      expect(result.items[0].alternateRank).toBe(5);
      return;
    }
    expect(mocks.tx.productionScheduleGrindingPlanningBoardOverride.upsert).toHaveBeenCalledOnce();
    const write = mocks.tx.productionScheduleGrindingPlanningBoardOverride.upsert.mock.calls[0][0];
    if (current?.entered) {
      expect(write.update).toMatchObject({ entered: true, alternateRank: 5 });
      expect(result.items[0]).toMatchObject({ entered: true, alternateRank: 5 });
    }
    for (const data of [write.create, write.update]) {
      expect(data.overrideDueDateSetAt).toEqual(new Date());
      expect(data.overrideDueDate).toEqual(new Date('2026-11-02'));
    }
  });

  it.each([null, new Date('2026-10-30T12:34:56.789Z')])('preserves the timestamp on rank-only writes (%s)', async (timestamp) => {
    const current = savedOverride({ overrideDueDateSetAt: timestamp });
    const { overrideDueDateSetAt: _timestamp, ...unchanged } = current;
    await writeOverrideIfChanged(mocks.tx as unknown as Prisma.TransactionClient, 'site', itemKey, current, { ...unchanged, alternateRank: 2 });
    const write = mocks.tx.productionScheduleGrindingPlanningBoardOverride.upsert.mock.calls[0][0];
    expect(write.create.overrideDueDateSetAt).toEqual(timestamp);
    expect(write.update.overrideDueDateSetAt).toEqual(timestamp);
  });
});


describe('missing standard hours is read-only', () => {
  const id = 'missing-standard-hours:example';
  const ref = { itemId: id, itemRevision: 'revision' };
  const base = { ...ref, siteKey: 'site', sourceRevision: 'board' };
  it.each(['due', 'resource', 'special due', 'rank', 'pins', 'arrival', 'first arrival', 'order source', 'order target', 'bulk order', 'test insertion', 'test restoration'])('rejects %s before DB work', async (operation) => {
    vi.clearAllMocks();
    const writes = { ...await import('../grinding-planning-board/write.js'), ...await import('../grinding-planning-board/write-arrival.js') };
    const tests = await import('../grinding-planning-board/test-bars.js');
    let action: Promise<unknown>;
    switch (operation) {
      case 'due': action = writes.updateGrindingPlanningBoardOverrides({ ...base, items: [{ ...ref, due: { kind: 'date', date: '2026-12-01' } }] }); break;
      case 'resource': action = writes.updateGrindingPlanningBoardOverrides({ ...base, items: [{ ...ref, resourceCd: '587' }] }); break;
      case 'special due': action = writes.updateGrindingPlanningBoardOverrides({ ...base, items: [{ ...ref, specialDue: 'today' }] }); break;
      case 'rank': action = writes.updateGrindingPlanningBoardRank({ ...base, alternateRank: 1 }); break;
      case 'pins': action = writes.updateGrindingPlanningBoardPins({ ...base, items: [ref], pinned: true }); break;
      case 'arrival': action = writes.updateGrindingPlanningBoardArrival({ ...base, recorded: true }); break;
      case 'first arrival': action = writes.updateGrindingPlanningBoardFirstProcessArrival({ ...base, state: 'arrived' }); break;
      case 'order source': action = writes.updateGrindingPlanningBoardResourceOrder({ ...base, targetItemId: 'row:other', targetItemRevision: 'other', placement: 'after' }); break;
      case 'order target': action = writes.updateGrindingPlanningBoardResourceOrder({ ...base, itemId: 'row:other', targetItemId: id, targetItemRevision: 'other', placement: 'before' }); break;
      case 'bulk order': action = writes.updateGrindingPlanningBoardResourceOrderBulk({ ...base, resourceCd: '587', items: [ref] }); break;
      case 'test insertion': action = tests.createPlanningTestBar({ ...base, resourceCd: '587', minutes: 10, afterItem: ref }); break;
      default: action = tests.mutatePlanningTestBar({ ...base, id: 'test', expectedVersion: 0, action: 'restore', restoreAfterItemId: id });
    }
    await expect(action).rejects.toMatchObject({ statusCode: 400, code: 'READ_ONLY_MISSING_STANDARD_HOURS' });
    expect(mocks.tx.$transaction).not.toHaveBeenCalled();
    expect(mocks.tx.productionScheduleGrindingPlanningBoardOverride.upsert).not.toHaveBeenCalled();
    expect(mocks.source.readWinnerRowsByLogicalKeyFseibans).not.toHaveBeenCalled();
  });
  it('rejects synthetic source IDs at generic completion and row editing boundaries', async () => {
    const schemas = await import('../../../routes/kiosk/production-schedule/shared.js');
    for (const schema of [schemas.productionScheduleCompleteParamsSchema, schemas.productionScheduleOrderParamsSchema,
      schemas.productionScheduleNoteParamsSchema, schemas.productionScheduleDueDateParamsSchema, schemas.productionScheduleProcessingParamsSchema]) {
      expect(schema.safeParse({ rowId: id }).success).toBe(false);
    }
  });
  it('rejects missing marker IDs for piece splitting and merging', async () => {
    const { decodeSessakuPieceParentItemId } = await import('../sessaku-pieces/piece-key.js');
    expect(() => decodeSessakuPieceParentItemId(id)).toThrow();
  });
});


describe('atomic resource move with real item projection', () => {
  const other = { ...row, id: 'other', rowData: { ...row.rowData, FHINCD: 'OTHER', FSIGENCD: '581' } };
  const otherKey = buildGrindingPlanningBoardRowItemId(other.rowData);
  let overrides: Map<string, Override>;
  const ref = (item: import('@raspi-system/shared-types').GrindingPlanningBoardItem) => ({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version });
  const project = () => projectGrindingPlanningBoard({ rows: [row, other], details: new Map([['row', detail], ['other', detail]]),
    ranks: { rows: new Map() }, overrides, seibanOrder: ['S'], category: 'grinding', isResourceInCategory: () => true }).items;
  const writeRanks = vi.fn((sql: Prisma.Sql) => {
    const [dashboard, , ids, sites, keys, resources, dues, setAt, cleared, pins, entered, kinds, expires, ranks] = sql.values as [
      string, Date, string[], string[], string[], (string | null)[], (string | null)[], (string | null)[],
      (boolean | null)[], boolean[], boolean[], (string | null)[], (string | null)[], number[]
    ];
    const date = (value: string | null) => value === null ? null : new Date(value);
    keys.forEach((key, i) => {
      const previous = overrides.get(key);
      const saved = savedOverride({
        id: previous?.id ?? ids[i], csvDashboardId: dashboard, siteKey: sites[i], itemKey: key,
        overrideResourceCd: resources[i], overrideDueDate: date(dues[i]!), overrideDueDateSetAt: date(setAt[i]!),
        dueDateCleared: cleared[i], orderPinned: pins[i], entered: entered[i], specialDueKind: kinds[i],
        specialDueExpiresAt: date(expires[i]!), alternateRank: ranks[i], version: (previous?.version ?? 0) + 1
      });
      overrides.set(key, saved);
    });
    return keys.length;
  });
  const rowPieceKey = { fseiban: 'S', productNo: '', fhincd: 'P', fsigencd: '305', fkojun: '1' };
  const mockLockedRows = (...ids: string[]) => mocks.tx.$queryRaw.mockResolvedValue(ids.map((id) => ({ id })));
  beforeEach(() => {
    vi.clearAllMocks();
    overrides = new Map([[itemKey, savedOverride({ alternateRank: 9, orderPinned: true, specialDueKind: 'today', specialDueExpiresAt: new Date('2099-01-01') })]]);
    mocks.source.readWinnerRowsByIds.mockResolvedValue([row, other]);
    mocks.source.readWinnerRowsByLogicalKeyFseibans.mockResolvedValue([row, other]);
    mocks.source.readRowDetails.mockResolvedValue(new Map([['row', detail], ['other', detail]]));
    mocks.source.readRanks.mockResolvedValue({ rows: new Map() });
    mocks.source.readOverrides.mockImplementation(async () => new Map(overrides));
    mocks.tx.productionScheduleResourceMaster.findMany.mockResolvedValue([{ resourceCd: '305' }, { resourceCd: '581' }]);
    mocks.tx.productionScheduleGrindingPlanningBoardTestBar.count.mockResolvedValue(0);
    mocks.tx.productionScheduleGrindingPlanningBoardState.update.mockResolvedValue({ id: 'board', version: 1, seibanOrder: ['S', 'H'] });
    mockLockedRows('row', 'other');
    mocks.tx.$executeRaw.mockImplementation((sql) =>
      String(sql).trimStart().startsWith('INSERT INTO "PlanningBoardTargetChange"') ? 1 : writeRanks(sql));
    mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockImplementation(async ({ where }) =>
      [...overrides.values()].filter((row) => row.csvDashboardId === where.csvDashboardId &&
        row.siteKey === where.siteKey && where.itemKey.in.includes(row.itemKey)).reverse());
    mocks.tx.$transaction.mockImplementation(async (callback) => {
      const before = new Map(overrides);
      try { return await callback(mocks.tx); } catch (error) { overrides = before; throw error; }
    });
    mocks.tx.productionScheduleGrindingPlanningBoardOverride.upsert.mockImplementation(async ({ create, update }) => {
      const previous = overrides.get(create.itemKey);
      const saved = { ...savedOverride(), ...create, ...(previous ? update : {}), version: previous ? previous.version + 1 : 1 };
      overrides.set(create.itemKey, saved); return saved;
    });
  });
  it.each([['305', 'BKPL', false], ['BKPL', 'BKSH', true]] as const)('checks the plant for %s → %s', async (from, to, allowed) => {
    const source = { ...row, rowData: { ...row.rowData, FSIGENCD: from } };
    overrides.clear();
    mocks.source.readWinnerRowsByIds.mockResolvedValue([source]);
    mocks.source.readWinnerRowsByLogicalKeyFseibans.mockResolvedValue([source]);
    mocks.tx.productionScheduleResourceMaster.findMany.mockResolvedValue([
      { resourceCd: '305', resourceGroupCd: null }, { resourceCd: 'BKPL', resourceGroupCd: ' s-1 ' }, { resourceCd: 'BKSH', resourceGroupCd: 'S-2' }
    ]);
    const [item] = projectGrindingPlanningBoard({ rows: [source], details: new Map([['row', detail]]),
      ranks: { rows: new Map() }, overrides, seibanOrder: ['S'], category: 'grinding', isResourceInCategory: () => true }).items;
    const change = updateGrindingPlanningBoardOverrides({ siteKey: 'site', sourceRevision: 'board', items: [{ ...ref(item!), resourceCd: to }] });
    if (allowed) expect((await change).items[0]?.effectiveResourceCd).toBe(to);
    else {
      await expect(change).rejects.toMatchObject({ statusCode: 400, code: 'RESOURCE_PLANT_MISMATCH' });
      expect(mocks.tx.productionScheduleGrindingPlanningBoardOverride.upsert).not.toHaveBeenCalled();
    }
  });

  it.each(['582', '583'])('rejects the retired machine %s even while it stays in the resource master', async (to) => {
    overrides.clear();
    mocks.tx.productionScheduleResourceMaster.findMany.mockResolvedValue([{ resourceCd: '305' }, { resourceCd: '581' }, { resourceCd: to }]);
    const [item] = project();
    const change = updateGrindingPlanningBoardOverrides({ siteKey: 'site', sourceRevision: 'board', items: [{ ...ref(item!), resourceCd: to }] });
    await expect(change).rejects.toMatchObject({ statusCode: 400, code: 'UNKNOWN_RESOURCE' });
    expect(mocks.tx.productionScheduleGrindingPlanningBoardOverride.upsert).not.toHaveBeenCalled();
    // The move that also reorders the destination lane runs the same check before the batched rank write.
    const neighbour = project().find((other) => other.itemId !== item!.itemId)!;
    const move = updateGrindingPlanningBoardResourceMove({ siteKey: 'site', sourceRevision: 'board', move: { ...ref(item!), resourceCd: to }, items: [ref(neighbour), ref(item!)] });
    await expect(move).rejects.toMatchObject({ statusCode: 400, code: 'UNKNOWN_RESOURCE' });
    expect(writeRanks).not.toHaveBeenCalled();
    expect(overrides.size).toBe(0);
  });

  it('still returns a moved bar to its own retired machine (undo)', async () => {
    const source = { ...row, rowData: { ...row.rowData, FSIGENCD: '582' } };
    overrides = new Map([[itemKey, savedOverride({ overrideResourceCd: '305' })]]);
    mocks.source.readWinnerRowsByIds.mockResolvedValue([source]);
    mocks.source.readWinnerRowsByLogicalKeyFseibans.mockResolvedValue([source]);
    mocks.tx.productionScheduleResourceMaster.findMany.mockResolvedValue([{ resourceCd: '305' }, { resourceCd: '582' }]);
    const [item] = projectGrindingPlanningBoard({ rows: [source], details: new Map([['row', detail]]),
      ranks: { rows: new Map() }, overrides, seibanOrder: ['S'], category: 'grinding', isResourceInCategory: () => true }).items;
    const saved = await updateGrindingPlanningBoardOverrides({ siteKey: 'site', sourceRevision: 'board', items: [{ ...ref(item!), resourceCd: '582' }] });
    expect(saved.items[0]?.effectiveResourceCd).toBe('582');
  });

  async function guardedMove(tests: import('@raspi-system/shared-types').GrindingPlanningBoardTestBar[] = []) {
    const { planningLaneRevisions } = await import('../grinding-planning-board/lane-revisions.js');
    const { sessakuPieceKeyFromRow } = await import('../sessaku-pieces/piece-key.js');
    const left = { ...row, id: 'left', rowData: { ...row.rowData, FHINCD: 'LEFT' } };
    const rows = [row, other, left];
    const details = new Map(rows.map(r => [r.id, detail]));
    mocks.source.readLaneCandidateKeys.mockResolvedValueOnce([sessakuPieceKeyFromRow(row.rowData)]);
    mocks.source.readWinnerRowsByFseibans.mockResolvedValue(rows);
    mocks.source.readRowDetails.mockResolvedValue(details);
    mockLockedRows('row', 'other', 'left');
    const before = projectGrindingPlanningBoard({ rows, details, overrides, ranks: { rows: new Map() },
      seibanOrder: ['S'], category: 'grinding', isResourceInCategory: () => true }).items;
    const lanes = (items: typeof before) => planningLaneRevisions(items, tests, () => ['S'], ['305', '581']);
    const moved = ref(before.find(item => item.itemId === itemKey)!);
    const request = { siteKey: 'site', sourceRevision: 'board', laneCategory: 'grinding' as const,
      laneRevisions: lanes(before), move: { ...moved, resourceCd: '581' },
      items: [ref(before.find(item => item.itemId === otherKey)!), moved] };
    return { request, lanes, leftKey: buildGrindingPlanningBoardRowItemId(left.rowData) };
  }

  async function gappedLane(ranks = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 15, 19]) {
    const { planningLaneRevisions } = await import('../grinding-planning-board/lane-revisions.js');
    const { sessakuPieceKeyFromRow } = await import('../sessaku-pieces/piece-key.js');
    const rows = ranks.map(rank => ({ ...row, id: String(rank), rowData: { ...row.rowData, FHINCD: 'P' + rank } }));
    const keys = rows.map(r => buildGrindingPlanningBoardRowItemId(r.rowData));
    overrides = new Map(rows.map((r, i) => [keys[i]!, savedOverride({ itemKey: keys[i], alternateRank: Number(r.id) })]));
    const details = new Map(rows.map(r => [r.id, detail]));
    mocks.source.readWinnerRowsByIds.mockResolvedValue(rows);
    mocks.source.readWinnerRowsByFseibans.mockResolvedValue(rows);
    mocks.source.readWinnerRowsByLogicalKeyFseibans.mockResolvedValue(rows);
    mocks.source.readRowDetails.mockResolvedValue(details);
    mockLockedRows(...rows.map(r => r.id));
    const read = () => projectGrindingPlanningBoard({ rows, details, overrides, ranks: { rows: new Map() },
      seibanOrder: ['S'], category: 'grinding', isResourceInCategory: () => true }).items;
    const save = (order: number[], moved?: number) => {
      const before = read();
      mocks.source.readLaneCandidateKeys.mockResolvedValueOnce(rows.map(r => sessakuPieceKeyFromRow(r.rowData)));
      return updateGrindingPlanningBoardResourceOrderBulk({ siteKey: 'site', sourceRevision: 'board', resourceCd: '305',
        laneCategory: 'grinding', laneRevisions: planningLaneRevisions(before, [], () => ['S'], ['305']),
        ...(moved !== undefined && { movedIds: [keys[moved]!] }),
        items: order.map(i => ref(before.find(item => item.itemId === keys[i])!)) });
    };
    const lanes = () => planningLaneRevisions(read(), [], () => ['S'], ['305']);
    return { keys, first: keys.slice(0, 10).map((_, i) => i), read, save, lanes };
  }

  it('writes only the displaced row in a gapped lane and restores the order on undo', async () => {
    const { keys, first, read, save } = await gappedLane();
    for (const order of [[...first, 10, 12, 11, 13], [...first, 10, 11, 12, 13]]) {
      const saved = await save(order);
      const after = read().sort((a, b) => a.alternateRank! - b.alternateRank!);
      expect(after.map(item => item.itemId)).toEqual(order.map(i => keys[i]));
      expect(saved.items.map(ref)).toEqual(after.filter(item => item.itemId === keys[12]).map(ref));
      expect(saved.items[0]?.alternateRank).toBe(after.find(item => item.itemId === keys[12])?.alternateRank);
    }
    expect(writeRanks.mock.calls.map(([sql]) => sql.values[4])).toEqual([[keys[12]], [keys[12]]]);
  });

  it('does not push the later ranks above a bar brought forward from the end', async () => {
    const { first, save, read } = await gappedLane(Array.from({ length: 14 }, (_, i) => i + 1));
    const saved = await save([...first, 13, 10, 11, 12], 13);
    const after = read().sort((a, b) => a.alternateRank! - b.alternateRank!);
    expect(after.map(item => item.alternateRank)).toEqual(Array.from({ length: 14 }, (_, i) => i + 1));
    expect(saved.items.map(ref)).toEqual(after.slice(10).map(ref));
  });

  it('records the dragged bar even when its number is the only one sent', async () => {
    const { boardTarget } = await import('@raspi-system/shared-types');
    mocks.cutting.mockReturnValue(true);
    try {
      const { keys, read, lanes } = await gappedLane();
      const dragged = read().find(item => item.itemId === keys[10])!;
      await updateGrindingPlanningBoardOverrides({ siteKey: 'site', sourceRevision: 'board', entryOrder: true, movedIds: [keys[10]!],
        laneRevisions: lanes(), items: [{ ...ref(dragged), alternateRank: 16 }] });
      const recorded = mocks.tx.$executeRaw.mock.calls.filter(([sql]) =>
        String(sql).trimStart().startsWith('INSERT INTO "PlanningBoardTargetChange"')).map(call => call.at(-1));
      expect(recorded).toEqual([[boardTarget('order', keys[10]!)]]);
    } finally {
      mocks.cutting.mockReturnValue(false);
    }
  });

  it('records the dragged bar when entering it leaves every number as it was', async () => {
    const { boardTarget } = await import('@raspi-system/shared-types');
    mocks.cutting.mockReturnValue(true);
    try {
      const { keys, read, lanes } = await gappedLane();
      await updateGrindingPlanningBoardOverrides({ siteKey: 'site', sourceRevision: 'board', entryOrder: true, movedIds: [keys[13]!],
        laneRevisions: lanes(), items: [{ ...ref(read().find(item => item.itemId === keys[13])!), entered: true }] });
      const recorded = mocks.tx.$executeRaw.mock.calls.filter(([sql]) =>
        String(sql).trimStart().startsWith('INSERT INTO "PlanningBoardTargetChange"')).flatMap(call => call.at(-1));
      expect(recorded).toContain(boardTarget('order', keys[13]!));
    } finally {
      mocks.cutting.mockReturnValue(false);
    }
  });

  it('numbers a partial request from one because unsent bars keep their ranks', async () => {
    const { keys, read, save } = await gappedLane();
    await save([13, 10]);
    const ranks = new Map(read().map(item => [item.itemId, item.alternateRank]));
    expect(keys.map(key => ranks.get(key))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 2, 14, 15, 1]);
  });

  it('returns both guarded lanes including untouched origin rows with the saved versions and display fields', async () => {
    const { readMovedLaneItems } = await import('../grinding-planning-board/read.js');
    const { request, lanes } = await guardedMove();
    vi.mocked(readMovedLaneItems).mockImplementationOnce(async (_client, _site, _category, _saved, _resource, items) =>
      items.map(item => ({ ...item, arrived: true })));
    const result = await updateGrindingPlanningBoardResourceMove(request);
    expect(result.completeLaneItems).toBe(true);
    expect(result.items.map(i => i.sourceRowId)).toEqual(['other', 'row', 'left']);
    expect(result.items[1]).toMatchObject({ effectiveResourceCd: '581', arrived: true, version: overrides.get(itemKey)!.version });
    expect(result.laneRevisions).toEqual(lanes(result.items));
  });

  it('returns the ledger reply for an operation ID without reading display rows', async () => {
    const { readMovedLaneItems } = await import('../grinding-planning-board/read.js');
    const { request } = await guardedMove();
    const op = { siteKey: 'site', clientDeviceId: 'device', operationId: 'move-1', operationType: 'resource-move',
      requestHash: 'hash', routePath: '/resource-move', expected: {}, responseStatus: 200, replayed: false };
    const ledger = mocks.tx.productionScheduleGrindingPlanningBoardOperationLedger;
    mocks.tx.$executeRaw.mockResolvedValueOnce(1); // Operation lock before the rank update.
    const result = await updateGrindingPlanningBoardResourceMove(request, op);
    expect(overrides.get(itemKey)?.overrideResourceCd).toBe('581');
    expect(ledger.create).toHaveBeenCalledOnce();
    const saved = ledger.create.mock.calls[0]![0].data;
    expect(saved.responseBody).not.toHaveProperty('completeLaneItems');
    expect(result).toEqual(saved.responseBody);
    ledger.findUnique.mockResolvedValueOnce(saved);
    mocks.tx.$executeRaw.mockResolvedValueOnce(1);
    expect(await updateGrindingPlanningBoardResourceMove(request, { ...op })).toEqual(saved.responseBody);
    expect(readMovedLaneItems).not.toHaveBeenCalled();
    expect(ledger.create).toHaveBeenCalledOnce();
  });

  it('omits the display marker and partial test bars when the origin has a test', async () => {
    const { projectPlanningTestBar } = await import('../grinding-planning-board/test-bars.js');
    const { readMovedLaneItems } = await import('../grinding-planning-board/read.js');
    const test = { id: 'a', version: 1, sequence: 1, resourceCd: '305', minutes: 30, alternateRank: 2 };
    mocks.tx.productionScheduleGrindingPlanningBoardTestBar.findMany.mockResolvedValueOnce([test]);
    const { request } = await guardedMove([projectPlanningTestBar(test as Parameters<typeof projectPlanningTestBar>[0])]);
    const result = await updateGrindingPlanningBoardResourceMove(request);
    expect(result).not.toHaveProperty('testBars');
    expect(result).not.toHaveProperty('completeLaneItems');
    expect(readMovedLaneItems).not.toHaveBeenCalled();
  });

  it('reports a new counting start for a mounted cutting row left at the head after a move', async () => {
    const { alignPlanningBoardMountTiming } = await import('../grinding-planning-board/mount-auto-completion.js');
    const { request, leftKey } = await guardedMove();
    const mounts = mocks.tx.productionScheduleGrindingPlanningBoardMount;
    const mount = { sourceRowId: 'left', itemKey: leftKey, resourceCd: '305', siteKey: 'site',
      mountedAt: new Date(0), countingStartedAt: null, opNos: [] };
    mocks.cutting.mockReturnValue(true);
    try {
      await updateGrindingPlanningBoardResourceMove({ ...request, laneCategory: 'cutting' });
      mounts.findMany.mockResolvedValueOnce([mount]).mockResolvedValueOnce([mount]);
      mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockResolvedValueOnce([]);
      mocks.source.readLaneCandidateKeys.mockResolvedValueOnce([]).mockImplementationOnce(async (_tx, _site, _resources, ids) => ids);
      expect(await alignPlanningBoardMountTiming('site')).toBe(true);
      expect(mounts.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ itemKey: leftKey }), data: expect.objectContaining({ countingStartedAt: expect.any(Date) })
      }));
      expect(await alignPlanningBoardMountTiming('site')).toBe(false);
    } finally { mocks.cutting.mockReturnValue(false); }
  });

  it('matches overrides then bulk, checks the moving revision only before the override, and takes union locks once', async () => {
    const before = new Map(overrides);
    const items = project(); const moved = items.find((item) => item.itemId === itemKey)!;
    const neighbour = items.find((item) => item.itemId === otherKey)!;
    const changed = await updateGrindingPlanningBoardOverrides({ siteKey: 'site', sourceRevision: 'board', items: [{ ...ref(moved), resourceCd: '581' }] });
    const legacy = await updateGrindingPlanningBoardResourceOrderBulk({ siteKey: 'site', sourceRevision: 'board', resourceCd: '581', items: [ref(neighbour), ref(changed.items[0]!)] });
    overrides = before; vi.clearAllMocks();
    const atomic = await updateGrindingPlanningBoardResourceMove({ siteKey: 'site', sourceRevision: 'board', move: { ...ref(moved), resourceCd: '581' }, items: [ref(neighbour), ref(moved)] });
    expect(atomic.items).toEqual(legacy.items);
    expect(atomic.items.map((item) => [item.effectiveResourceCd, item.alternateRank])).toEqual([['581', 1], ['581', 2]]);
    expect(atomic.items[1]).toMatchObject({ orderPinned: true, specialDue: moved.specialDue, effectiveDueDate: moved.effectiveDueDate });
    expect(mocks.tx.$transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { isolationLevel: 'ReadCommitted', timeout: 30000, maxWait: 15000 });
    expect(mocks.tx.productionScheduleGrindingPlanningBoardMount.deleteMany).toHaveBeenCalledWith({
      where: { OR: [{ sourceRowId: moved.sourceRowId, itemKey: moved.itemId, resourceCd: moved.effectiveResourceCd }] }
    });
    const pieces = await import('../sessaku-pieces/piece-key.js');
    const state = await import('../grinding-planning-board/state.js');
    const locks = await import('../order-assignment/production-schedule-parent-row-lock.service.js');
    expect(pieces.lockSessakuPieceParts).toHaveBeenCalledOnce(); expect(state.lockState).toHaveBeenCalledOnce();
    expect(mocks.tx.$queryRaw.mock.calls[0]![0].join('')).toContain('ORDER BY "id" FOR NO KEY UPDATE');
    expect(mocks.tx.$queryRaw.mock.calls[0]![2]).toEqual(['other', 'row']);
    expect(locks.acquireProductionScheduleParentRowLockInTransaction).not.toHaveBeenCalled();
    // Only the row lock uses $queryRaw now; the rank upsert uses $executeRaw.
    expect(mocks.tx.$queryRaw).toHaveBeenCalledOnce();
    expect(writeRanks).toHaveBeenCalledOnce();
    const [upsert] = writeRanks.mock.calls[0]!;
    expect(mocks.tx.$executeRaw.mock.calls.filter(([sql]) =>
      !String(sql).trimStart().startsWith('INSERT INTO "PlanningBoardTargetChange"'))).toEqual([[upsert]]);
    expect(mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany).toHaveBeenCalledExactlyOnceWith({
      where: { csvDashboardId: upsert.values[0], siteKey: 'site', itemKey: { in: [otherKey, itemKey] } }
    });
    expect(mocks.tx.productionScheduleGrindingPlanningBoardOverride.upsert).toHaveBeenCalledOnce();
    expect(atomic.items.map((item) => item.version)).toEqual([1, 3]);
    const calls = [pieces.lockSessakuPieceParts, state.lockState, mocks.tx.$queryRaw]
      .map((fn) => vi.mocked(fn).mock.invocationCallOrder[0]!);
    expect(calls).toEqual([...calls].sort((a, b) => a - b));
  });

  it('saves a mount beside the existing placement, and entering then removing the item deletes the mount', async () => {
    mocks.cutting.mockReturnValue(true);
    try {
      const save = (patch: { mountedResourceCd: string | null; mountedPalletNo?: number } | { entered: boolean }) => {
        const current = project().find((item) => item.itemId === itemKey)!;
        return updateGrindingPlanningBoardOverrides({ siteKey: 'site', sourceRevision: 'board',
          ...('entered' in patch ? { entryOrder: true as const } : {}), items: [{ ...ref(current), ...patch }] });
      };
      await expect(save({ mountedResourceCd: '581' })).rejects.toMatchObject({ code: 'INVALID_MOUNT_RESOURCE' });
      mocks.tx.productionScheduleGrindingPlanningBoardMount.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(save({ mountedResourceCd: '305' })).resolves.toMatchObject({ items: [{ mountedResourceCd: '305' }] });
      const key = { sourceRowId: 'row', itemKey };
      const timing = { siteKey: 'site', mountedAt: expect.any(Date), countingStartedAt: null };
      expect(mocks.tx.productionScheduleGrindingPlanningBoardMount.upsert).toHaveBeenCalledExactlyOnceWith({
        where: { sourceRowId_itemKey: key }, create: { ...key, pieceId: null, resourceCd: '305', palletNo: null, opNos: [], ...timing },
        update: { pieceId: null, resourceCd: '305', palletNo: null, opNos: [], ...timing }
      });
      expect(mocks.tx.productionScheduleGrindingPlanningBoardOverride.upsert).not.toHaveBeenCalled();
      await expect(save({ mountedResourceCd: '305', mountedPalletNo: 12 })).resolves.toMatchObject({ items: [{ mountedResourceCd: '305', mountedPalletNo: 12 }] });
      expect(mocks.tx.productionScheduleGrindingPlanningBoardMount.updateMany).toHaveBeenCalledTimes(2);
      expect(mocks.tx.productionScheduleGrindingPlanningBoardMount.updateMany).toHaveBeenLastCalledWith({
        where: { ...key, resourceCd: '305' }, data: { pieceId: null, resourceCd: '305', palletNo: 12, opNos: [] }
      });
      expect(mocks.tx.productionScheduleGrindingPlanningBoardMount.upsert).toHaveBeenCalledOnce();
      await expect(save({ mountedResourceCd: null, mountedPalletNo: 12 })).rejects.toMatchObject({ code: 'INVALID_MOUNT_PALLET' });
      mocks.tx.productionScheduleGrindingPlanningBoardState.update.mockResolvedValue({ id: 'board', seibanOrder: ['S', 'H'] });
      await save({ entered: true });
      expect(mocks.tx.productionScheduleGrindingPlanningBoardMount.deleteMany).not.toHaveBeenCalled();
      await save({ entered: false });
      expect(mocks.tx.productionScheduleGrindingPlanningBoardMount.deleteMany).toHaveBeenCalledExactlyOnceWith({
        where: { OR: [{ ...key, resourceCd: '305' }] }
      });
    } finally {
      mocks.cutting.mockReturnValue(false);
    }
  });
  it('rejects a mount decided on a stale mount state, and older screens without the expectation still save', async () => {
    mocks.cutting.mockReturnValue(true);
    const mounts = mocks.tx.productionScheduleGrindingPlanningBoardMount;
    try {
      const save = (patch: { mountedResourceCd: string | null; mountedPalletNo?: number; expectedMountedResourceCd?: string | null }) => {
        const current = project().find((item) => item.itemId === itemKey)!;
        return updateGrindingPlanningBoardOverrides({ siteKey: 'site', sourceRevision: 'board', items: [{ ...ref(current), ...patch }] });
      };
      // Another screen mounted it on pallet 3 after this screen loaded it unmounted.
      mounts.findUnique.mockResolvedValue({ resourceCd: '305' });
      await expect(save({ mountedResourceCd: '305', expectedMountedResourceCd: null })).rejects.toMatchObject({ statusCode: 409, code: 'STALE_PLANNING_BOARD_ITEM' });
      expect(mounts.findUnique).toHaveBeenCalledWith({ where: { sourceRowId_itemKey: { sourceRowId: 'row', itemKey } }, select: { resourceCd: true } });
      // An unmount decided while it looked mounted, after the other screen already removed it.
      mounts.findUnique.mockResolvedValue(null);
      await expect(save({ mountedResourceCd: null, expectedMountedResourceCd: '305' })).rejects.toMatchObject({ statusCode: 409, code: 'STALE_PLANNING_BOARD_ITEM' });
      // A mount left on another machine is not shown, so it counts as unmounted.
      mounts.findUnique.mockResolvedValue({ resourceCd: '581' });
      await expect(save({ mountedResourceCd: '305', expectedMountedResourceCd: '581' })).rejects.toMatchObject({ code: 'STALE_PLANNING_BOARD_ITEM' });
      expect(mounts.updateMany).not.toHaveBeenCalled(); expect(mounts.upsert).not.toHaveBeenCalled(); expect(mounts.deleteMany).not.toHaveBeenCalled();
      await expect(save({ mountedResourceCd: '305', expectedMountedResourceCd: null })).resolves.toMatchObject({ items: [{ mountedResourceCd: '305' }] });
      mounts.findUnique.mockResolvedValue({ resourceCd: '305' });
      await expect(save({ mountedResourceCd: '305', mountedPalletNo: 12, expectedMountedResourceCd: '305' })).resolves.toMatchObject({ items: [{ mountedPalletNo: 12 }] });
      mounts.findUnique.mockClear();
      await expect(save({ mountedResourceCd: '305', mountedPalletNo: 4 })).resolves.toMatchObject({ items: [{ mountedPalletNo: 4 }] });
      expect(mounts.findUnique).not.toHaveBeenCalled();
    } finally {
      mocks.cutting.mockReturnValue(false);
      mounts.findUnique.mockResolvedValue(null);
    }
  });

  it('refuses a move or removal that would silently drop a mount another screen made, and older screens still save', async () => {
    mocks.cutting.mockReturnValue(true);
    const mounts = mocks.tx.productionScheduleGrindingPlanningBoardMount;
    try {
      const start = new Map(overrides);
      const patches = [{ resourceCd: '581' }, { entered: false, entryOrder: true as const }] as const;
      for (const { entryOrder, ...patch } of patches as readonly ({ entryOrder?: true } & Record<string, unknown>)[]) {
        const save = (expected?: string | null) => {
          const current = project().find((item) => item.itemId === itemKey)!;
          return updateGrindingPlanningBoardOverrides({ siteKey: 'site', sourceRevision: 'board', ...(entryOrder ? { entryOrder } : {}),
            items: [{ ...ref(current), ...patch, ...(expected === undefined ? {} : { expectedMountedResourceCd: expected }) }] });
        };
        mounts.deleteMany.mockClear(); overrides = new Map(start);
        mounts.findUnique.mockResolvedValue({ resourceCd: '305' });
        await expect(save(null)).rejects.toMatchObject({ statusCode: 409, code: 'STALE_PLANNING_BOARD_ITEM' });
        expect(mounts.deleteMany).not.toHaveBeenCalled();
        await expect(save('305')).resolves.toBeDefined();
        expect(mounts.deleteMany).toHaveBeenCalledOnce();
        mounts.deleteMany.mockClear(); overrides = new Map(start);
        await expect(save()).resolves.toBeDefined();
        expect(mounts.deleteMany).toHaveBeenCalledOnce();
      }
    } finally {
      mocks.cutting.mockReturnValue(false);
      mounts.findUnique.mockResolvedValue(null);
    }
  });

  it('refuses a resource move whose mount expectation is stale, before anything is deleted', async () => {
    mocks.cutting.mockReturnValue(true);
    const mounts = mocks.tx.productionScheduleGrindingPlanningBoardMount;
    try {
      mocks.source.readWinnerRowsByIds.mockResolvedValue([row, other]);
      mocks.source.readWinnerRowsByFseibans.mockResolvedValue([row, other]);
      mocks.source.readRowDetails.mockResolvedValue(new Map([['row', detail], ['other', detail]]));
      mocks.tx.$queryRaw.mockResolvedValue([{ id: 'row' }, { id: 'other' }]);
      const moved = project().find((item) => item.itemId === itemKey)!, neighbour = project().find((item) => item.itemId === otherKey)!;
      const move = (expectedMountedResourceCd?: string | null) => updateGrindingPlanningBoardResourceMove({ siteKey: 'site', sourceRevision: 'board', scheduleSource: 'general',
        move: { ...ref(moved), resourceCd: '581', ...(expectedMountedResourceCd === undefined ? {} : { expectedMountedResourceCd }) }, items: [ref(moved), ref(neighbour)] });
      mounts.findUnique.mockResolvedValue({ resourceCd: '305' });
      mocks.source.readLaneCandidateKeys.mockResolvedValue([rowPieceKey]);
      await expect(move(null)).rejects.toMatchObject({ statusCode: 409, code: 'STALE_PLANNING_BOARD_ITEM' });
      expect(mounts.deleteMany).not.toHaveBeenCalled();
      await expect(move('305')).resolves.toBeDefined();
      expect(mounts.deleteMany).toHaveBeenCalledOnce();
    } finally {
      mocks.cutting.mockReturnValue(false);
      mocks.source.readLaneCandidateKeys.mockResolvedValue([]);
      mounts.findUnique.mockResolvedValue(null);
    }
  });

  it('matches legacy filtered-source order including an excluded destination slot after the old rank clears', async () => {
    const hidden = { ...other, id: 'hidden', rowData: { ...other.rowData, FSEIBAN: 'H' } };
    const hiddenKey = buildGrindingPlanningBoardRowItemId(hidden.rowData);
    overrides = new Map([[itemKey, savedOverride({ alternateRank: 1 })],
      [otherKey, savedOverride({ itemKey: otherKey, alternateRank: 3 })], [hiddenKey, savedOverride({ itemKey: hiddenKey, alternateRank: 2 })]]);
    const before = new Map(overrides);
    mocks.excluded.mockResolvedValueOnce(['H']).mockResolvedValueOnce(['H']);
    mocks.source.readWinnerRowsByIds.mockResolvedValue([row, other, hidden]);
    mocks.source.readWinnerRowsByFseibans.mockResolvedValue([row, other, hidden]);
    mocks.source.readRowDetails.mockResolvedValue(new Map([['row', detail], ['other', detail], ['hidden', detail]]));
    mockLockedRows('row', 'other', 'hidden');
    const items = project(), moved = items.find((item) => item.itemId === itemKey)!, neighbour = items.find((item) => item.itemId === otherKey)!;
    const changed = await updateGrindingPlanningBoardOverrides({ siteKey: 'site', sourceRevision: 'board', items: [{ ...ref(moved), resourceCd: '581' }] });
    const legacy = await updateGrindingPlanningBoardResourceOrderBulk({ siteKey: 'site', sourceRevision: 'board', scheduleSource: 'general', resourceCd: '581', items: [ref(changed.items[0]!), ref(neighbour)] });
    const hiddenRank = overrides.get(hiddenKey)?.alternateRank;
    const unchanged = before.get(otherKey);
    overrides = before;
    mocks.source.readLaneCandidateKeys.mockResolvedValueOnce([rowPieceKey]);
    const atomic = await updateGrindingPlanningBoardResourceMove({ siteKey: 'site', sourceRevision: 'board', scheduleSource: 'general',
      move: { ...ref(moved), resourceCd: '581' }, items: [ref(moved), ref(neighbour)] });
    expect(atomic.items).toEqual(legacy.items);
    expect(overrides.get(hiddenKey)?.alternateRank).toBe(hiddenRank);
    expect(overrides.get(otherKey)).toBe(unchanged);
    expect(writeRanks.mock.calls.map(([sql]) => sql.values[4])).toEqual([[hiddenKey, itemKey], [hiddenKey, itemKey]]);
    expect(atomic.items.map((item) => item.alternateRank)).toEqual([2, 3]);
  });
  it.each(['moveRevision', 'neighbourRevision', 'version', 'completed', 'resource', 'testBars'] as const)('rejects %s without persisting a partial move', async (failure) => {
    if (failure === 'completed') mocks.source.readRowDetails.mockResolvedValue(new Map([['row', detail], ['other', { ...detail, productionScheduleProgress: { isCompleted: true } }]]));
    if (failure === 'testBars') mocks.tx.productionScheduleGrindingPlanningBoardTestBar.count.mockResolvedValue(1);
    const items = project(); const moved = items.find((item) => item.itemId === itemKey)!;
    const neighbour = items.find((item) => item.itemId === otherKey)!;
    const move = { ...ref(moved), resourceCd: failure === 'resource' ? '305' : '581',
      ...(failure === 'moveRevision' ? { itemRevision: 'stale' } : {}), ...(failure === 'version' ? { overrideVersion: 99 } : {}) };
    const before = new Map(overrides);
    await expect(updateGrindingPlanningBoardResourceMove({ siteKey: 'site', sourceRevision: 'board', move,
      items: [move, { ...ref(neighbour), ...(failure === 'neighbourRevision' ? { itemRevision: 'stale' } : {}) }] })).rejects.toMatchObject({ statusCode: 409 });
    expect(overrides).toEqual(before);
    expect(writeRanks).not.toHaveBeenCalled();
  });

  describe('bulk order write failures', () => {
    const bulk = () => {
      const neighbour = project().find((item) => item.itemId === otherKey)!;
      return { siteKey: 'site', sourceRevision: 'board', resourceCd: '581', items: [ref(neighbour)] };
    };
    const guarded = async () => {
      const { planningLaneRevisions } = await import('../grinding-planning-board/lane-revisions.js');
      mocks.source.readWinnerRowsByFseibans.mockResolvedValue([other]);
      return { ...bulk(), laneCategory: 'grinding' as const, laneRevisions: planningLaneRevisions(project(), [], () => ['S'], ['581']) };
    };
    it('discovers winners outside the transaction only for legacy orders', async () => {
      await updateGrindingPlanningBoardResourceOrderBulk(await guarded());
      expect(mocks.source.readWinnerRowsByLogicalKeyFseibans).not.toHaveBeenCalled();
      expect(mocks.source.readWinnerRowsByIds).not.toHaveBeenCalled();
      await updateGrindingPlanningBoardResourceOrderBulk(bulk());
      expect(mocks.source.readWinnerRowsByLogicalKeyFseibans).toHaveBeenCalledOnce();
    });
    it('preserves guarded order ID errors before starting the transaction', async () => {
      const { items, ...base } = await guarded();
      const save = (itemId: string) => updateGrindingPlanningBoardResourceOrderBulk({ ...base, items: [{ ...items[0]!, itemId }] });
      await expect(save('broken')).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_ITEM_ID' });
      await expect(updateGrindingPlanningBoardResourceOrderBulk({ ...base, itemIds: ['broken'], itemChecks: [], itemRevisionTags: ['a'] }))
        .rejects.toMatchObject({ statusCode: 409, code: 'STALE_PLANNING_BOARD_ITEM' });
      await expect(save('row:' + Buffer.from('["S","P","305","1"]').toString('base64url')))
        .rejects.toMatchObject({ statusCode: 409, code: 'STALE_PLANNING_BOARD_ITEM' });
      await expect(save('piece:gone')).rejects.toMatchObject({ statusCode: 409, code: 'STALE_SESSAKU_PIECES' });
      expect(mocks.tx.$transaction).not.toHaveBeenCalled();
    });
    it.each([[false, 'STALE_PLANNING_BOARD_LANE'], [true, 'STALE_PLANNING_BOARD_ITEM']])('rejects a missing lane member before writing ranks (source row gone: %s)', async (gone, code) => {
      const request = await guarded();
      mocks.source.readWinnerRowsByFseibans.mockResolvedValueOnce([]);
      if (gone) mocks.source.readWinnerRowsByLogicalKeyFseibans.mockResolvedValueOnce([]);
      await expect(updateGrindingPlanningBoardResourceOrderBulk(request)).rejects.toMatchObject({ statusCode: 409, code });
      expect(writeRanks).not.toHaveBeenCalled();
    });
    it.each([
      ['an order', {}, false, ['SENT']],
      ['a filtered order', { scheduleSource: 'general' as const }, false, ['LISTED']],
      ['a filtered move', { scheduleSource: 'general' as const }, true, ['SENT', 'LISTED']]
    ])('locks the parts of the pieces behind %s', async (_, filter, moves, parts) => {
      const pieces = await import('../sessaku-pieces/piece-key.js');
      const set = (fhincd: string) => ({ fseiban: 'S', fhincd, fsigencd: '581', fkojun: '10', productNo: '1' });
      const { items, ...base } = await guarded();
      const request = { ...base, ...filter, items: [{ ...items[0]!, itemId: 'piece:sent' }] };
      mocks.tx.productionScheduleSessakuPiece.findMany.mockResolvedValueOnce([{ id: 'sent', pieceSet: set('SENT') }]);
      if (parts.includes('LISTED')) mocks.tx.productionScheduleSessakuPieceSet.findMany.mockResolvedValueOnce([set('LISTED')]);
      // The piece is in no lane, so the save stops right after taking its locks.
      await expect(moves
        ? updateGrindingPlanningBoardResourceMove({ ...request, move: { ...request.items[0]!, resourceCd: '581' } })
        : updateGrindingPlanningBoardResourceOrderBulk(request)).rejects.toMatchObject({ statusCode: 409 });
      expect(pieces.lockSessakuPieceParts).toHaveBeenCalledExactlyOnceWith(mocks.tx, parts.map(set));
      expect(writeRanks).not.toHaveBeenCalled();
    });
    it('locks the replacement winner and rejects the original revision', async () => {
      const request = await guarded();
      mocks.source.readWinnerRowsByFseibans.mockResolvedValueOnce([{ ...other, id: 'replacement' }]);
      mocks.source.readRowDetails.mockResolvedValueOnce(new Map([['replacement', detail]]));
      mockLockedRows('replacement');
      await expect(updateGrindingPlanningBoardResourceOrderBulk(request)).rejects.toMatchObject({ statusCode: 409, code: 'STALE_PLANNING_BOARD_ITEM' });
      const locks = mocks.tx.$queryRaw.mock.calls.filter(([sql]) => [sql].flat().join('').includes('FOR NO KEY UPDATE'));
      expect(locks.map((call) => call[2])).toEqual([['replacement']]);
      expect(writeRanks).not.toHaveBeenCalled();
    });
    it('skips the rank SQL when every override already matches', async () => {
      const previous = savedOverride({ itemKey: otherKey, alternateRank: 1 });
      overrides.set(otherKey, previous);
      const result = await updateGrindingPlanningBoardResourceOrderBulk(bulk());
      expect(result.items[0]).toMatchObject({ itemId: otherKey, alternateRank: 1, version: previous.version });
      expect(overrides.get(otherKey)).toBe(previous);
      expect(writeRanks).not.toHaveBeenCalled();
      expect(mocks.tx.productionScheduleGrindingPlanningBoardOverride.upsert).not.toHaveBeenCalled();
    });
    it('hands a lane with test bars to the test bar reorder without writing overrides', async () => {
      // The pre-transaction check sees no test bars; the in-transaction check sees one.
      mocks.tx.productionScheduleGrindingPlanningBoardTestBar.count.mockResolvedValueOnce(0).mockResolvedValue(1);
      const params = bulk();
      await expect(updateGrindingPlanningBoardResourceOrderBulk(params)).resolves.toEqual({ reordered: true });
      expect(mocks.reorder).toHaveBeenCalledExactlyOnceWith(params);
      expect(writeRanks).not.toHaveBeenCalled();
      expect(mocks.tx.productionScheduleGrindingPlanningBoardOverride.upsert).not.toHaveBeenCalled();
    });
    it('writes ranks only and leaves mounts to the expectation-checked override save', async () => {
      mocks.tx.productionScheduleGrindingPlanningBoardMount.findUnique.mockResolvedValue({ resourceCd: '581' });
      try {
        await updateGrindingPlanningBoardResourceOrderBulk(bulk());
        expect(writeRanks).toHaveBeenCalledOnce();
        const mounts = mocks.tx.productionScheduleGrindingPlanningBoardMount;
        expect(mounts.upsert).not.toHaveBeenCalled(); expect(mounts.updateMany).not.toHaveBeenCalled(); expect(mounts.deleteMany).not.toHaveBeenCalled();
      } finally {
        mocks.tx.productionScheduleGrindingPlanningBoardMount.findUnique.mockResolvedValue(null);
      }
    });
    it('turns a unique violation into a 409 conflict', async () => {
      mocks.tx.$transaction.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' }));
      await expect(updateGrindingPlanningBoardResourceOrderBulk(bulk())).rejects.toMatchObject({ statusCode: 409, code: 'STALE_PLANNING_BOARD' });
    });
  });

  describe('single rank validation', () => {
    const rank = (alternateRank: number) => {
      const current = project().find((item) => item.itemId === itemKey)!;
      return updateGrindingPlanningBoardRank({ siteKey: 'site', sourceRevision: 'board', ...ref(current), alternateRank });
    };
    it.each([0, -1, 1.5, NaN, MAX_ALTERNATE_RANK + 1])('rejects %s', async (value) => {
      await expect(rank(value)).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_ALTERNATE_RANK' });
    });
    it.each([1, MAX_ALTERNATE_RANK])('accepts %s', async (value) => {
      await expect(rank(value)).resolves.toMatchObject({ alternateRank: value });
    });
  });
});

describe('planning board registered seiban order', () => {
  it('saves all 300 seibans in one state update', async () => {
    const fseibans = Array.from({ length: 300 }, (_, i) => `BULK-${i}`);
    mocks.source.readWinnerRowsByFseibans.mockResolvedValue(fseibans.map((FSEIBAN) => ({ rowData: { FSEIBAN } })));
    mocks.tx.$transaction.mockImplementation(async (callback) => callback(mocks.tx));
    mocks.tx.productionScheduleGrindingPlanningBoardState.update.mockImplementation(async ({ data }) => ({ id: 'board', ...data }));
    const result = await updateGrindingPlanningBoardSeibanOrder({ process: 'grinding', siteKey: 'site', sourceRevision: 'board', fseibans });
    expect(result.seibanOrder).toEqual(fseibans);
    expect(mocks.tx.productionScheduleGrindingPlanningBoardState.update).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'board' }, data: { version: { increment: 1 } }, select: { version: true, updatedAt: true }
    });
    expect(mocks.tx.productionScheduleGrindingPlanningBoardProcessState.upsert).toHaveBeenCalledExactlyOnceWith({
      where: { csvDashboardId_siteKey_process: expect.objectContaining({ process: 'grinding', siteKey: 'site' }) },
      create: expect.objectContaining({ seibanOrder: fseibans }),
      update: { seibanOrder: fseibans, uncheckedFseibans: [], alternatePartKeys: [] }
    });
    expect(mocks.source.readWinnerRowsByFseibans).toHaveBeenCalledExactlyOnceWith(mocks.tx, fseibans);
  });
});

it('records only A for a hinted adjacent move in a four-item lane', async () => {
  const { boardTarget } = await import('@raspi-system/shared-types');
  const { orderChanges } = await import('../grinding-planning-board/target-changes.js');
  const before = ['A','B','C','D'].map(itemId => ({ itemId })) as Parameters<typeof orderChanges>[0];
  expect(orderChanges(before, ['B','A','C','D'], ['A'])).toEqual([boardTarget('order', 'A')]);
  expect(orderChanges(before, ['B','A','C','D'], ['C'])).toEqual([boardTarget('order', 'B')]);
});
