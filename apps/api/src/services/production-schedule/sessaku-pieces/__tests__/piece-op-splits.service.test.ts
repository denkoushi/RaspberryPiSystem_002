import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { ProductionScheduleGrindingPlanningBoardOverride as Override, Prisma } from '@prisma/client';
import type { GrindingPlanningBoardResourceMinutesResponse } from '@raspi-system/shared-types';
import type { SessakuPieceSet } from '../piece-key.js';
import type { GrindingPlanningBoardProjectionRowDetail } from '../../grinding-planning-board-projection-input.types.js';

const mocks = vi.hoisted(() => ({
  tx: {
    $queryRaw: vi.fn(), $executeRaw: vi.fn(),
    productionScheduleSameModelResourceGroup: { findMany: vi.fn() },
    productionScheduleGrindingPlanningBoardState: { findMany: vi.fn(), update: vi.fn() },
    productionScheduleGrindingPlanningBoardProcessState: { findUnique: vi.fn(), findMany: vi.fn() },
    productionScheduleGrindingPlanningBoardTestBar: { findMany: vi.fn(), updateMany: vi.fn() },
    productionScheduleGrindingPlanningBoardOverride: { findMany: vi.fn(), groupBy: vi.fn(), deleteMany: vi.fn() },
    productionScheduleGrindingPlanningBoardArrival: { deleteMany: vi.fn() },
    productionScheduleGrindingPlanningBoardFirstProcessArrival: { deleteMany: vi.fn() },
    productionScheduleGrindingPlanningBoardMount: { findMany: vi.fn(), deleteMany: vi.fn() },
    site: { findMany: vi.fn() },
    productionScheduleOrderAssignment: { findMany: vi.fn() },
    productionScheduleGrindingPlanningBoardResourceCapacity: { findMany: vi.fn() },
    productionScheduleGrindingPlanningBoardResourceMinutesSource: { findMany: vi.fn(), createMany: vi.fn() },
    productionScheduleGrindingPlanningBoardSettingsVersion: { findUnique: vi.fn(), upsert: vi.fn() },
    productionScheduleGrindingPlanningBoardResourcePartMinutes: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
    productionScheduleGrindingPlanningBoardResourcePartOpMinutes: { findMany: vi.fn(), createMany: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
    productionScheduleSessakuPieceHistory: { findUnique: vi.fn(), upsert: vi.fn() },
    productionScheduleSessakuPieceSet: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    productionScheduleSessakuPiece: { findMany: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn() },
    productionScheduleSessakuPieceOpSplit: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
    productionScheduleSessakuPieceOpCompletion: { findFirst: vi.fn(), findMany: vi.fn(), upsert: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn() }
  },
  transaction: vi.fn(), readSet: vi.fn(), winner: vi.fn(), rows: vi.fn(), details: vi.fn(), sets: vi.fn(),
  overrides: vi.fn(), logicalLocks: vi.fn(), boardLocks: vi.fn(), progress: vi.fn(), quantities: vi.fn()
}));
vi.mock('../../../../lib/prisma.js', () => ({ prisma: { ...mocks.tx, $transaction: mocks.transaction } }));
vi.mock('../../grinding-planning-board/state.js', () => ({ ensurePlanningBoardState: vi.fn(), stateOrder: () => ['S'], readState: vi.fn(async () => ({})), boardRevision: () => 'board' }));
vi.mock('../../grinding-planning-board/source.js', () => ({ disableJit: vi.fn(),
  readWinnerRowsByLogicalKeyFseibans: mocks.rows, readWinnerRowsByFseibans: mocks.rows,
  readRowDetails: mocks.details, readOverrides: mocks.overrides, readRanks: async () => ({ rows: new Map() })
}));
vi.mock('../piece-key.js', async (importOriginal) => ({ ...await importOriginal<typeof import('../piece-key.js')>(),
  readSessakuPieceSet: mocks.readSet, readSessakuPieceSets: mocks.sets, findSessakuPieceWinner: mocks.winner,
  acquireSessakuPieceLogicalLocks: mocks.logicalLocks, acquireSessakuPieceBoardStateLocks: mocks.boardLocks,
  resolveSessakuPieceItemKeys: async (_client: unknown, keys: string[]) => new Map(keys.map((id) => [id, { fseiban: 'S', fhincd: 'PART', fsigencd: '021', fkojun: '10', productNo: '1' }]))
}));
vi.mock('../piece-audit.js', async () => ({ pieceTimingStage: new (await import('node:async_hooks')).AsyncLocalStorage(),
  readLaterPieceAuditSnapshots: async () => [], collectLaterPiecePropagationAudits: () => [],
  runSessakuPieceOperation: async (audit: unknown, callback: (audit: unknown) => unknown) => callback(audit) }));
vi.mock('../piece-completion.js', () => ({ reconcileSessakuPieceProgress: mocks.progress }));
vi.mock('../piece-quantity.js', () => ({ reconcileSessakuPieceQuantities: mocks.quantities }));
vi.mock('../../policies/resource-category-policy.service.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../policies/resource-category-policy.service.js')>(), getResourceCategoryPolicy: async () => ({}), isProductionScheduleCuttingResourceCd: () => true }));
vi.mock('../../fkojunst-status-mail-critical-lock.js', () => ({ acquireFkojunstStatusMailCriticalTransactionLock: vi.fn() }));
vi.mock('../../order-assignment/production-schedule-parent-row-lock.service.js', () => ({ acquireProductionScheduleParentRowLockInTransaction: vi.fn(), acquireProductionScheduleParentRowLocksInTransaction: vi.fn() }));
import { configureSessakuPieceOps, clearSessakuPieceOps, splitSessakuPieceOps, mergeSessakuPieceOps, splitSessakuPieces, mergeSessakuPieces, setSessakuPieceOpCompletion, setSessakuPieceCompletion } from '../sessaku-pieces.service.js';
import { projectGrindingPlanningBoard } from '../../grinding-planning-board-projection.js';
import { encodeSessakuPieceKey, sessakuPieceParentItemId } from '../piece-key.js';

const key = { fseiban: 'S', fhincd: 'PART', fsigencd: '021', fkojun: '10', productNo: '1' };
const row = { id: 'row', rowData: { FSEIBAN: 'S', FHINCD: 'PART', FSIGENCD: '021', FKOJUN: '10', ProductNo: '1', FSIGENSHOYORYO: '100' }, updatedAt: null };
const now = new Date('2026-11-11T00:00:00Z');
let set: SessakuPieceSet;
let overrides: Map<string, Override>;
let completed: Set<number>;
let detail: GrindingPlanningBoardProjectionRowDetail;
let settings: GrindingPlanningBoardResourceMinutesResponse;
const pieceId = () => set.pieces[0].id;
const headId = () => `piece:${pieceId()}`;
const barId = (opNo: number) => `pieceops:${pieceId()}:${opNo}`;
const items = () => projectGrindingPlanningBoard({ rows: [row], details: new Map([['row', detail]]), overrides,
  pieceSets: new Map([[encodeSessakuPieceKey(key), set]]), ranks: { rows: new Map() }, category: 'all', view: 'resource', seibanOrder: ['S'],
  includePieces: true, resourceMinutes: settings, resourceCapacity: { unitSplitEnabledByResource: { '021': true, '022': false }, dailyHoursByResource: {}, runsThroughBreaksResources: [] }
}).items;
const current = (itemId: string) => items().find((item) => item.itemId === itemId)!;
const request = (itemId: string) => ({ siteKey: 'site', itemId, expectedPieceSetVersion: set.version, itemRevision: current(itemId).itemRevision });
const split = (fromOpNo: number, itemId = headId()) => splitSessakuPieceOps({ ...request(itemId), fromOpNo });
const merge = (fromOpNo: number) => mergeSessakuPieceOps(request(barId(fromOpNo)));
const override = (itemKey: string, data: Partial<Override> = {}): Override => ({
  id: randomUUID(), csvDashboardId: 'dashboard', siteKey: 'site', itemKey, overrideResourceCd: '021', overrideDueDate: null, overrideDueDateSetAt: null,
  dueDateCleared: null, orderPinned: false, entered: false, specialDueKind: null, specialDueExpiresAt: null, alternateRank: 1, version: 1, createdAt: now, updatedAt: now, ...data
});
function syncCompletionRecords() { set.pieces[0].opCompletions = [...completed].map((opNo) => ({ opNo })); }

// The real lane writer uses one SQL statement for all copied placements. This delegate
// implements that statement's stored rows so the next real projection reads its result.
function persistLaneSql(sql: Prisma.Sql) {
  if (sql.sql?.includes('INSERT INTO "ProductionScheduleGrindingPlanningBoardOverride"')) {
    const [dashboard, updatedAt, ids, sites, keys, resources, dues, dueSetAts, cleared, pinned, entered, kinds, expires, ranks] = sql.values as unknown as [
      string, Date, string[], string[], string[], Array<string | null>, Array<string | null>, Array<string | null>, Array<boolean | null>, boolean[], boolean[], Array<string | null>, Array<string | null>, number[]
    ];
    keys.forEach((itemKey, index) => overrides.set(itemKey, override(itemKey, {
      id: ids[index], csvDashboardId: dashboard, siteKey: sites[index], overrideResourceCd: resources[index],
      overrideDueDate: dues[index] ? new Date(dues[index]!) : null, overrideDueDateSetAt: dueSetAts[index] ? new Date(dueSetAts[index]!) : null, dueDateCleared: cleared[index], orderPinned: pinned[index], entered: entered[index],
      specialDueKind: kinds[index], specialDueExpiresAt: expires[index] ? new Date(expires[index]!) : null,
      alternateRank: ranks[index], version: (overrides.get(itemKey)?.version ?? 0) + 1, updatedAt
    })));
  } else if (sql.sql?.includes('DELETE FROM "ProductionScheduleGrindingPlanningBoardOverride"')) {
    const keys = sql.values[1] as string[];
    keys.forEach((itemKey) => overrides.delete(itemKey));
  }
  return 1;
}

describe('piece operation boundary mutations', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  beforeEach(() => {
    vi.resetAllMocks(); vi.stubEnv('SESSAKU_PIECES_CREATE_ENABLED', 'true');
    mocks.tx.productionScheduleSameModelResourceGroup.findMany.mockResolvedValue([]);
    mocks.tx.productionScheduleSessakuPieceOpSplit.findMany.mockResolvedValue([]);
    mocks.tx.productionScheduleGrindingPlanningBoardMount.findMany.mockResolvedValue([]);
    completed = new Set(); overrides = new Map();
    set = { ...key, id: 'set', csvDashboardId: 'dashboard', version: 1, nextPosition: 2, plannedQuantity: 1, quantityWarning: null,
      sourcePieceSetId: null, createdAt: now, updatedAt: now, pieces: [{ id: randomUUID(), pieceSetId: 'set', quantity: 1, position: 1,
        sourcePieceId: null, isCompleted: false, completedAt: null, createdAt: now, updatedAt: now, opCompletions: [], opSplits: [] }] };
    settings = { ownSourceResourceCds: ['021', '022'], values: ['021', '022'].map((resourceCd, index) => ({
      resourceCd, fhincd: 'PART', perUnitMinutes: 100 * (index + 1), setupMinutes: 10,
      ops: [1, 2, 3, 4].map((opNo) => ({ id: `${resourceCd}-${opNo}`, opNo, minutes: opNo * 10 * (index + 1), setupMinutes: opNo }))
    })) };
    detail = { updatedAt: null, rowNotes: [], orderSupplements: [{ plannedQuantity: 1, plannedEndDate: null }], productionScheduleProgress: null, productionScheduleExternalCompletion: null };
    mocks.rows.mockResolvedValue([row]); mocks.details.mockImplementation(async () => new Map([['row', detail]]));
    mocks.readSet.mockImplementation(async () => set); mocks.sets.mockImplementation(async () => new Map([[encodeSessakuPieceKey(key), set]]));
    mocks.winner.mockResolvedValue(row); mocks.logicalLocks.mockResolvedValue(new Set([encodeSessakuPieceKey(key)]));
    mocks.transaction.mockImplementation((callback) => callback(mocks.tx));
    mocks.overrides.mockImplementation(async () => new Map(overrides));
    mocks.tx.$queryRaw.mockImplementation(async (sql) => String(sql).includes('FOR SHARE') ? [{ id: 'part' }] : []);
    mocks.tx.$executeRaw.mockImplementation(async (sql) => persistLaneSql(sql));
    mocks.tx.productionScheduleGrindingPlanningBoardOverride.findMany.mockImplementation(async ({ where, select }) => {
      const keys = where?.itemKey?.in;
      const rows = [...overrides.values()].filter((value) => (!keys || keys.includes(value.itemKey))
        && (where?.overrideResourceCd?.not !== null || value.overrideResourceCd !== null));
      return select ? rows.map((value) => ({ siteKey: value.siteKey, itemKey: value.itemKey, overrideResourceCd: value.overrideResourceCd })) : rows;
    });
    mocks.tx.productionScheduleGrindingPlanningBoardOverride.deleteMany.mockImplementation(async ({ where }) => {
      const ids = where.itemKey?.in ?? [where.itemKey]; let count = 0;
      for (const id of ids) if (overrides.delete(id)) count += 1;
      return { count };
    });
    for (const table of [mocks.tx.productionScheduleOrderAssignment, mocks.tx.productionScheduleSessakuPieceSet,
      mocks.tx.productionScheduleGrindingPlanningBoardResourceCapacity, mocks.tx.productionScheduleGrindingPlanningBoardTestBar]) table.findMany.mockResolvedValue([]);
    let settingsVersion = 0;
    mocks.tx.productionScheduleGrindingPlanningBoardSettingsVersion.findUnique.mockImplementation(async () => ({ version: settingsVersion }));
    mocks.tx.productionScheduleGrindingPlanningBoardSettingsVersion.upsert.mockImplementation(async ({ update }) => ({ version: settingsVersion += update.version.increment }));
    mocks.tx.productionScheduleGrindingPlanningBoardResourceMinutesSource.findMany.mockImplementation(async () => settings.ownSourceResourceCds.map((resourceCd) => ({ resourceCd })));
    mocks.tx.productionScheduleGrindingPlanningBoardResourceMinutesSource.createMany.mockResolvedValue({ count: 0 });
    mocks.tx.productionScheduleGrindingPlanningBoardResourcePartMinutes.findMany.mockImplementation(async () => settings.values);
    mocks.tx.productionScheduleGrindingPlanningBoardResourcePartOpMinutes.findMany.mockImplementation(async () => settings.values[0].ops);
    mocks.tx.productionScheduleGrindingPlanningBoardState.findMany.mockResolvedValue([{ siteKey: 'site', processStates: [{ seibanOrder: ['S'] }] }]);
    mocks.tx.productionScheduleGrindingPlanningBoardProcessState.findMany.mockResolvedValue([{ siteKey: 'site', seibanOrder: ['S'] }]);
    mocks.tx.productionScheduleGrindingPlanningBoardProcessState.findUnique.mockResolvedValue({ seibanOrder: ['S'] });
    mocks.tx.productionScheduleSessakuPieceSet.update.mockImplementation(async () => { set.version += 1; });
    mocks.tx.productionScheduleSessakuPiece.findMany.mockImplementation(async ({ where }) =>
      set.pieces.filter((piece) => where.id.in.includes(piece.id)).map((piece) => ({ ...piece, pieceSet: key })));
    mocks.tx.productionScheduleSessakuPieceOpSplit.create.mockImplementation(async ({ data }) => { set.pieces[0].opSplits!.push({ ...data }); return data; });
    mocks.tx.productionScheduleSessakuPieceOpSplit.update.mockImplementation(async ({ where, data }) => {
      const saved = set.pieces[0].opSplits!.find((split) => split.fromOpNo === where.pieceId_fromOpNo.fromOpNo)!;
      Object.assign(saved, data); return saved;
    });
    mocks.tx.productionScheduleSessakuPieceOpSplit.delete.mockImplementation(async ({ where }) => {
      set.pieces[0].opSplits = set.pieces[0].opSplits!.filter((split) => split.fromOpNo !== where.pieceId_fromOpNo.fromOpNo);
    });
    mocks.tx.productionScheduleSessakuPieceOpCompletion.findFirst.mockResolvedValue(null);
    mocks.tx.productionScheduleSessakuPieceOpCompletion.findMany.mockImplementation(async () => [...completed].map((opNo) => ({ pieceId: pieceId(), opNo })));
    mocks.tx.productionScheduleSessakuPieceOpCompletion.upsert.mockImplementation(async ({ create }) => { completed.add(create.opNo); syncCompletionRecords(); });
    mocks.tx.productionScheduleSessakuPieceOpCompletion.createMany.mockImplementation(async ({ data }) => {
      const before = completed.size; data.forEach((op: { opNo: number }) => completed.add(op.opNo)); syncCompletionRecords(); return { count: completed.size - before };
    });
    mocks.tx.productionScheduleSessakuPieceOpCompletion.deleteMany.mockImplementation(async ({ where }) => {
      const count = where.opNo === undefined ? completed.size : Number(completed.has(where.opNo));
      if (where.opNo === undefined) completed.clear(); else completed.delete(where.opNo);
      syncCompletionRecords(); return { count };
    });
    mocks.tx.productionScheduleSessakuPiece.update.mockImplementation(async ({ data }) => { Object.assign(set.pieces[0], data); });
    mocks.progress.mockImplementation(async () => ({ parentIsCompleted: set.pieces.every((piece) => piece.isCompleted) }));
  });

  function configuration(minutes: number[] = [10, 20], itemId = headId()) {
    const saved = settings.values.find((value) => value.resourceCd === '021');
    return { ...request(itemId), resourceCd: '021', minutes, expectedOpIds: saved?.ops?.flatMap((op) => op.id ? [op.id] : []) ?? [],
      expectedMinutes: saved ? { perUnitMinutes: saved.perUnitMinutes, setupMinutes: saved.setupMinutes,
        ops: (saved.ops ?? []).map((op) => ({ opNo: op.opNo, minutes: op.minutes, setupMinutes: op.setupMinutes ?? null })) } : null };
  }
  function installDefinitionWrites() {
    mocks.transaction.mockImplementation(async (callback) => {
      const before = structuredClone({ set, settings, overrides, completed });
      try { return await callback(mocks.tx); }
      catch (error) { ({ set, settings, overrides, completed } = before); throw error; }
    });
    const parts = mocks.tx.productionScheduleGrindingPlanningBoardResourcePartMinutes;
    const ops = mocks.tx.productionScheduleGrindingPlanningBoardResourcePartOpMinutes;
    parts.findUnique.mockImplementation(async ({ where }) => {
      const value = settings.values.find((value) => value.resourceCd === where.csvDashboardId_siteKey_resourceCd_fhincd.resourceCd);
      return value ? { ...value, id: 'part', ops: [...(value.ops ?? [])] } : null;
    });
    parts.upsert.mockImplementation(async ({ create, update }) => {
      let value = settings.values.find((value) => value.resourceCd === create.resourceCd);
      const before = value ? { ...value, id: 'part', ops: [...(value.ops ?? [])] } : null;
      if (!value) { value = { ...create, ops: [] }; settings.values.push(value!); }
      else Object.assign(value, update);
      return before ?? { ...value, id: 'part', ops: [] };
    });
    const configured = () => settings.values.find((value) => value.resourceCd === '021')!;
    parts.update.mockImplementation(async ({ data }) => Object.assign(configured(), data));
    ops.findMany.mockImplementation(async () => configured()?.ops ?? []);
    ops.update.mockImplementation(async ({ where, data }) => Object.assign(configured().ops!.find((op) => op.id === where.id)!, data));
    ops.deleteMany.mockImplementation(async ({ where }) => { configured().ops = configured().ops!.filter((op) => !where.id.in.includes(op.id)); });
    ops.createMany.mockImplementation(async ({ data }) => { configured().ops!.push(...data.map((op: { opNo: number }) => ({ ...op, id: `new-${op.opNo}` }))); });
    mocks.tx.productionScheduleSessakuPieceOpSplit.deleteMany.mockImplementation(async ({ where }) => {
      set.pieces.find((piece) => piece.id === where.pieceId)!.opSplits = [];
    });
    mocks.tx.productionScheduleSessakuPieceOpSplit.createMany.mockImplementation(async ({ data }) => {
      for (const split of data) set.pieces.find((piece) => piece.id === split.pieceId)!.opSplits!.push({ ...split });
    });
  }

  function expectNoWrites() {
    const { productionScheduleGrindingPlanningBoardSettingsVersion: versions, ...tables } = mocks.tx;
    // 増分0の upsert は行ロックだけで、版は進まない。
    for (const [{ update }] of versions.upsert.mock.calls) expect(update.version.increment).toBe(0);
    for (const table of Object.values(tables)) {
      if (typeof table === 'function') continue;
      for (const [name, write] of Object.entries(table)) {
        if (/^(create|update|upsert|delete)/.test(name)) expect(write).not.toHaveBeenCalled();
      }
    }
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
  }

  it.each(['completed', 'unit split disabled'] as const)('rejects configure for %s before any writes', async (reason) => {
    installDefinitionWrites();
    if (reason === 'completed') {
      set.pieces[0].isCompleted = true;
      set.pieces.push({ ...set.pieces[0], id: randomUUID(), position: 2, isCompleted: false });
    } else {
      mocks.tx.productionScheduleGrindingPlanningBoardResourceCapacity.findMany.mockResolvedValue([
        { resourceCd: '021', unitSplitEnabled: false, dailyHours: 8, runsThroughBreaks: false }
      ]);
    }
    const before = structuredClone({ set, settings, overrides });
    await expect(configureSessakuPieceOps(configuration([10, 20])))
      .rejects.toMatchObject({ statusCode: 409, code: reason === 'completed' ? 'COMPLETED_PIECE' : 'PIECE_NOT_UNIT' });
    expect({ set, settings, overrides }).toEqual(before);
    expectNoWrites();
  });

  it.each([false, true])('rejects a moved leading bar before any writes (all intervals moved=%s)', async (moveAll) => {
    installDefinitionWrites();
    set.pieces[0].opSplits = [{ fromOpNo: 3, sourceResourceCd: '021', leadingSourceResourceCd: '021' }];
    overrides.set(headId(), override(headId(), { overrideResourceCd: '022' }));
    if (moveAll) overrides.set(barId(3), override(barId(3), { overrideResourceCd: '022' }));
    expect(current(headId()).opSplitSourceResourceCd).toBe('021');
    const saved = settings.values.find((value) => value.resourceCd === '022')!;
    const payload = { ...configuration(), resourceCd: '022', expectedOpIds: saved.ops!.map((op) => op.id!),
      expectedMinutes: { perUnitMinutes: saved.perUnitMinutes, setupMinutes: saved.setupMinutes,
        ops: saved.ops!.map((op) => ({ opNo: op.opNo, minutes: op.minutes, setupMinutes: op.setupMinutes ?? null })) } };
    const before = structuredClone({ set, settings, overrides });
    await expect(configureSessakuPieceOps(payload)).rejects.toMatchObject({ statusCode: 409 });
    expect({ set, settings, overrides }).toEqual(before);
    expectNoWrites();
  });

  it('rejects configuring a later bar on a different machine before any board or definition writes', async () => {
    installDefinitionWrites();
    await split(2);
    overrides.set(barId(2), override(barId(2), { overrideResourceCd: '022' }));
    vi.clearAllMocks();
    const before = structuredClone({ set, settings, overrides });
    await expect(configureSessakuPieceOps({ ...configuration([10, 20], barId(2)), resourceCd: '022' }))
      .rejects.toMatchObject({ statusCode: 409 });
    expect({ set, settings, overrides }).toEqual(before);
    for (const write of [mocks.tx.productionScheduleGrindingPlanningBoardResourceMinutesSource.createMany,
      mocks.tx.productionScheduleGrindingPlanningBoardResourcePartMinutes.upsert,
      mocks.tx.productionScheduleSessakuPieceOpSplit.deleteMany,
      mocks.tx.productionScheduleSessakuPieceOpSplit.createMany, mocks.tx.$executeRaw]) expect(write).not.toHaveBeenCalled();
  });

  it('registers an unconfigured part once and splits all five unit pieces, leaving another lot untouched', async () => {
    installDefinitionWrites(); settings.values = [];
    set.pieces = Array.from({ length: 5 }, (_, index) => ({ ...set.pieces[0], id: randomUUID(), position: index + 1, opSplits: [], opCompletions: [] }));
    set.plannedQuantity = 5; detail.orderSupplements[0].plannedQuantity = 5;
    const other = { ...set, id: 'other', fseiban: 'OTHER', pieces: [{ ...set.pieces[0], id: randomUUID(), opSplits: [] }] };
    const otherBefore = structuredClone(other);
    mocks.sets.mockImplementation(async () => new Map([[encodeSessakuPieceKey(key), set], [encodeSessakuPieceKey(other), other]]));
    const response = await configureSessakuPieceOps(configuration([5, 10, 15]));
    expect(settings.values).toHaveLength(1);
    expect(settings.values[0]).toMatchObject({ resourceCd: '021', fhincd: 'PART', perUnitMinutes: 30,
      ops: [{ opNo: 1, minutes: 5, setupMinutes: 0 }, { opNo: 2, minutes: 10, setupMinutes: 0 }, { opNo: 3, minutes: 15, setupMinutes: 0 }] });
    expect(set.pieces.map((piece) => piece.opSplits!.map((split) => split.fromOpNo))).toEqual(Array.from({ length: 5 }, () => [2, 3]));
    expect(response.pieces).toHaveLength(15);
    expect(other).toEqual(otherBefore);
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
  });

  it('saves decimal minutes and accepts the saved snapshot on reconfiguration', async () => {
    installDefinitionWrites(); settings.values = [];
    await configureSessakuPieceOps(configuration([7.3, 2.1]));
    const saved = structuredClone(settings.values[0]);
    expect(saved.perUnitMinutes).toBeCloseTo(9.4);
    expect(saved.ops?.map((op) => op.minutes)).toEqual([7.3, 2.1]);
    const payload = configuration([7.3, 2.1]);
    expect(payload.expectedOpIds).toEqual(saved.ops!.map((op) => op.id));
    expect(payload.expectedMinutes).toEqual({ perUnitMinutes: saved.perUnitMinutes, setupMinutes: saved.setupMinutes,
      ops: saved.ops!.map((op) => ({ opNo: op.opNo, minutes: op.minutes, setupMinutes: op.setupMinutes ?? null })) });
    // A persisted/read decimal total may differ from the binary floating-point sum.
    payload.expectedMinutes!.perUnitMinutes = 9.4;
    await configureSessakuPieceOps(payload);
    expect(settings.values[0]).toEqual(saved);
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
  });

  it('preserves operation numbers and total setup across count changes, then replaces every boundary', async () => {
    installDefinitionWrites();
    settings.values[0].ops = [{ id: 'a', opNo: 3, minutes: 10, setupMinutes: 5 }, { id: 'b', opNo: 7, minutes: 20, setupMinutes: 10 }];
    settings.values[0].perUnitMinutes = 30; settings.values[0].setupMinutes = 15;
    await configureSessakuPieceOps(configuration([8, 12, 10]));
    expect(settings.values[0].ops).toMatchObject([{ opNo: 3, setupMinutes: 15 }, { opNo: 7, setupMinutes: 0 }, { opNo: 8, setupMinutes: 0 }]);
    expect(set.pieces[0].opSplits!.map((split) => split.fromOpNo)).toEqual([7, 8]);
    await configureSessakuPieceOps(configuration([30], barId(7)));
    expect(set.pieces[0].opSplits).toEqual([]);
    expect(settings.values[0].ops).toMatchObject([{ opNo: 3, minutes: 30, setupMinutes: 15 }]);
  });

  it('clears every boundary of the pressed piece or the whole lot and keeps the registration', async () => {
    installDefinitionWrites();
    set.pieces.push({ ...set.pieces[0], id: randomUUID(), position: 2, opSplits: [], opCompletions: [] });
    set.plannedQuantity = 2; detail.orderSupplements[0].plannedQuantity = 2;
    await configureSessakuPieceOps(configuration([10, 20, 30]));
    const saved = structuredClone(settings.values);
    overrides.set(barId(2), override(barId(2)));
    const head = overrides.get(headId());
    await clearSessakuPieceOps({ ...request(barId(2)), scope: 'piece' });
    expect(set.pieces[0].opSplits).toEqual([]);
    expect(set.pieces[1].opSplits).toHaveLength(2);
    expect(overrides.has(barId(2))).toBe(false);
    expect(overrides.get(headId())).toEqual(head);
    await clearSessakuPieceOps({ ...request(headId()), scope: 'set' });
    expect(set.pieces.every((piece) => !piece.opSplits!.length)).toBe(true);
    expect(settings.values).toEqual(saved);
  });

  it.each(['configure', 'set'] as const)('leaves completed pieces and their placements untouched during %s', async (action) => {
    installDefinitionWrites();
    await split(3);
    set.pieces[0].isCompleted = true;
    completed = new Set([1, 2, 3, 4]); syncCompletionRecords();
    const done = set.pieces[0];
    const unfinished = { ...done, id: randomUUID(), position: 2, isCompleted: false, completedAt: null,
      opCompletions: [], opSplits: [{ fromOpNo: 3, sourceResourceCd: '021', leadingSourceResourceCd: '021' }] };
    const nonUnit = { ...unfinished, id: randomUUID(), position: 3, quantity: 2, opSplits: [] };
    set.pieces.push(unfinished, nonUnit);
    set.plannedQuantity = 4; detail.orderSupplements[0].plannedQuantity = 4;
    overrides.set(headId(), override(headId(), { alternateRank: 1 }));
    overrides.set(barId(3), override(barId(3), { alternateRank: 2 }));
    const before = structuredClone(done);
    const placements = [structuredClone(overrides.get(headId())), structuredClone(overrides.get(barId(3)))];
    mocks.tx.productionScheduleSessakuPieceOpCompletion.findFirst.mockImplementation(async ({ where }) =>
      where.pieceId.in.includes(done.id) ? { pieceId: done.id } : null);
    const selectedId = `piece:${unfinished.id}`;
    if (action === 'configure') await configureSessakuPieceOps(configuration([10, 20, 30], selectedId));
    else await clearSessakuPieceOps({ ...request(selectedId), scope: 'set' });
    expect(done).toEqual(before);
    expect([overrides.get(headId()), overrides.get(barId(3))]).toEqual(placements);
    expect(unfinished.opSplits.map((split) => split.fromOpNo)).toEqual(action === 'configure' ? [2, 3] : []);
    expect(nonUnit.opSplits).toEqual([]);
    expect(mocks.tx.productionScheduleSessakuPieceOpCompletion.findFirst).not.toHaveBeenCalled();
    const changedIds = mocks.tx.productionScheduleSessakuPieceOpSplit.deleteMany.mock.calls.map(([args]) => args.where.pieceId);
    expect(changedIds).toEqual(action === 'configure' ? [unfinished.id] : [unfinished.id, nonUnit.id]);
  });

  it('configures another unfinished target with completed operations without remapping its evidence', async () => {
    installDefinitionWrites();
    const sibling = { ...set.pieces[0], id: randomUUID(), position: 2, opCompletions: [{ opNo: 1 }], opSplits: [] };
    set.pieces.push(sibling);
    set.plannedQuantity = 2; detail.orderSupplements[0].plannedQuantity = 2;
    await configureSessakuPieceOps(configuration());
    expect(sibling.opSplits).toHaveLength(1);
    expect(sibling.opCompletions).toEqual([{ opNo: 1 }]);
    expect(mocks.tx.productionScheduleSessakuPieceOpCompletion.findFirst).not.toHaveBeenCalled();
  });

  it.each(['piece', 'set'] as const)('clears %s boundaries while preserving operation completion evidence', async (scope) => {
    installDefinitionWrites();
    await split(3);
    completed = new Set([1]); syncCompletionRecords();
    mocks.tx.productionScheduleSessakuPieceOpCompletion.findFirst.mockResolvedValue({ pieceId: pieceId() });
    const evidence = structuredClone(set.pieces[0].opCompletions);
    const saved = structuredClone(settings.values);
    await clearSessakuPieceOps({ ...request(headId()), scope });
    expect(set.pieces[0].opSplits).toEqual([]);
    expect(set.pieces[0].opCompletions).toEqual(evidence);
    expect(settings.values).toEqual(saved);
    expect(mocks.tx.productionScheduleSessakuPieceOpCompletion.findFirst).not.toHaveBeenCalled();
    expect(mocks.tx.productionScheduleSessakuPieceOpCompletion.deleteMany).not.toHaveBeenCalled();
  });

  it.each(['other lot', 'other machine', 'non-unit'])('rejects a disappearing boundary used by %s before any writes', async (kind) => {
    installDefinitionWrites();
    const outside = { ...set.pieces[0], id: randomUUID(), position: 2, isCompleted: false,
      quantity: kind === 'non-unit' ? 2 : 1, opSplits: [{ fromOpNo: 3, sourceResourceCd: '021' }] };
    if (kind !== 'other lot') {
      set.pieces.push(outside); set.plannedQuantity += outside.quantity;
      detail.orderSupplements[0].plannedQuantity = set.plannedQuantity;
      if (kind === 'other machine') {
        overrides.set(`piece:${outside.id}`, override(`piece:${outside.id}`, { overrideResourceCd: '022' }));
        overrides.set(`pieceops:${outside.id}:3`, override(`pieceops:${outside.id}:3`, { overrideResourceCd: '022' }));
      }
    }
    mocks.tx.productionScheduleSessakuPieceOpSplit.findFirst.mockImplementation(async ({ where }) =>
      where.piece.isCompleted === outside.isCompleted && where.fromOpNo.in.includes(3) && !where.pieceId.notIn.includes(outside.id) ? { pieceId: outside.id } : null);
    const before = structuredClone({ set, values: settings.values });
    await expect(configureSessakuPieceOps(configuration())).rejects.toMatchObject({ statusCode: 409, code: 'OPERATION_SPLIT_IN_USE' });
    expect(mocks.tx.productionScheduleSessakuPieceOpSplit.findFirst.mock.calls[0][0].where.sourceResourceCd).toEqual({ in: [configuration().resourceCd] });
    expect({ set, values: settings.values }).toEqual(before);
    expect(mocks.tx.productionScheduleGrindingPlanningBoardResourcePartMinutes.upsert).not.toHaveBeenCalled();
    expect(mocks.tx.productionScheduleSessakuPieceOpSplit.deleteMany).not.toHaveBeenCalled();
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('does not configure a unit moved to another effective machine', async () => {
    installDefinitionWrites();
    const other = { ...set.pieces[0], id: randomUUID(), position: 2, opSplits: [] };
    set.pieces.push(other); set.plannedQuantity = 2; detail.orderSupplements[0].plannedQuantity = 2;
    overrides.set(`piece:${other.id}`, override(`piece:${other.id}`, { overrideResourceCd: '022' }));
    await configureSessakuPieceOps(configuration());
    expect(set.pieces[0].opSplits!.map((split) => split.fromOpNo)).toEqual([2]);
    expect(other.opSplits).toEqual([]);
    expect(overrides.get(`piece:${other.id}`)?.overrideResourceCd).toBe('022');
    expect(mocks.tx.productionScheduleSessakuPieceOpSplit.deleteMany).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('configures same-lot units on 022 from 021 while preserving 022 placement (existing intervals=%s)', async (splitBeforeMove) => {
    installDefinitionWrites();
    mocks.tx.productionScheduleSameModelResourceGroup.findMany.mockResolvedValue([
      { members: [{ resourceCd: '021' }, { resourceCd: '022' }] }
    ]);
    const moved = { ...set.pieces[0], id: randomUUID(), position: 2, opCompletions: [],
      opSplits: splitBeforeMove ? [{ fromOpNo: 3, sourceResourceCd: '021', leadingSourceResourceCd: '021' }] : [] };
    set.pieces.push(moved); set.plannedQuantity = 2; detail.orderSupplements[0].plannedQuantity = 2;
    const movedHeadId = `piece:${moved.id}`;
    overrides.set(movedHeadId, override(movedHeadId, { overrideResourceCd: '022', orderPinned: true }));
    if (splitBeforeMove) overrides.set(`pieceops:${moved.id}:3`, override(`pieceops:${moved.id}:3`, { overrideResourceCd: '022' }));
    const response = await configureSessakuPieceOps(configuration([12, 18]));
    expect(set.pieces.map((piece) => piece.opSplits!.map((split) => split.fromOpNo))).toEqual([[2], [2]]);
    expect(moved.opSplits).toMatchObject([{ fromOpNo: 2, sourceResourceCd: '022', leadingSourceResourceCd: '022' }]);
    expect(overrides.get(movedHeadId)).toMatchObject({ overrideResourceCd: '022', orderPinned: true });
    expect(overrides.get(`pieceops:${moved.id}:2`)).toMatchObject({ overrideResourceCd: '022', orderPinned: true });
    expect(response.pieces.filter((piece) => piece.itemId === movedHeadId || piece.itemId.startsWith(`pieceops:${moved.id}:`))
      .map((piece) => piece.effectiveResourceCd)).toEqual(['022', '022']);
    expect(overrides.has(`pieceops:${moved.id}:3`)).toBe(false);
    expect(mocks.tx.productionScheduleSessakuPieceOpSplit.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ sourceResourceCd: { in: ['021', '022'] }, pieceId: { notIn: set.pieces.map((piece) => piece.id) } })
    }));
  });

  it('rejects a disappearing boundary used by another lot on a same-model member', async () => {
    installDefinitionWrites();
    mocks.tx.productionScheduleSameModelResourceGroup.findMany.mockResolvedValue([
      { members: [{ resourceCd: '021' }, { resourceCd: '022' }] }
    ]);
    mocks.tx.productionScheduleSessakuPieceOpSplit.findFirst.mockImplementation(async ({ where }) =>
      where.sourceResourceCd.in.includes('022') && where.fromOpNo.in.includes(3) ? { pieceId: 'other-lot-piece' } : null);
    await expect(configureSessakuPieceOps(configuration())).rejects.toMatchObject({ statusCode: 409, code: 'OPERATION_SPLIT_IN_USE' });
    expect(mocks.tx.productionScheduleSessakuPieceOpSplit.deleteMany).not.toHaveBeenCalled();
    expect(mocks.tx.productionScheduleGrindingPlanningBoardResourcePartMinutes.upsert).not.toHaveBeenCalled();
  });

  it('does not configure a unit whose leading bar is on another machine even when a later bar is here', async () => {
    installDefinitionWrites();
    const other = { ...set.pieces[0], id: randomUUID(), position: 2,
      opSplits: [{ fromOpNo: 3, sourceResourceCd: '021', leadingSourceResourceCd: '021' }] };
    set.pieces.push(other); set.plannedQuantity = 2; detail.orderSupplements[0].plannedQuantity = 2;
    overrides.set(`piece:${other.id}`, override(`piece:${other.id}`, { overrideResourceCd: '022' }));
    await configureSessakuPieceOps(configuration());
    expect(set.pieces[0].opSplits!.map((split) => split.fromOpNo)).toEqual([2]);
    expect(other.opSplits).toEqual([{ fromOpNo: 3, sourceResourceCd: '021', leadingSourceResourceCd: '021' }]);
    expect(overrides.get(`piece:${other.id}`)?.overrideResourceCd).toBe('022');
  });

  it('keeps the placement of an existing moved operation interval when configuring', async () => {
    installDefinitionWrites(); await split(3);
    overrides.set(barId(3), override(barId(3), { overrideResourceCd: '022', overrideDueDate: new Date('2026-12-05'), orderPinned: true }));
    await configureSessakuPieceOps(configuration([10, 20, 30, 40]));
    for (const opNo of [3, 4]) expect(overrides.get(barId(opNo))).toMatchObject({
      overrideResourceCd: '022', overrideDueDate: new Date('2026-12-05'), orderPinned: true
    });
    expect(overrides.get(headId())?.overrideResourceCd ?? '021').toBe('021');
  });

  it('rejects adding operations beyond 20 instead of wrapping and reordering input', async () => {
    installDefinitionWrites();
    settings.values[0].ops = [{ id: 'last', opNo: 20, minutes: 30, setupMinutes: 5 }];
    await expect(configureSessakuPieceOps(configuration([12, 18]))).rejects.toMatchObject({ statusCode: 409, code: 'OPERATION_NUMBER_LIMIT' });
    expect(mocks.tx.productionScheduleGrindingPlanningBoardResourcePartMinutes.upsert).not.toHaveBeenCalled();
    expect(mocks.tx.productionScheduleSessakuPieceOpSplit.deleteMany).not.toHaveBeenCalled();
  });

  it('rejects stale versions, revisions and registration snapshots without persisting changes', async () => {
    installDefinitionWrites();
    const payload = configuration();
    await expect(configureSessakuPieceOps({ ...payload, expectedPieceSetVersion: 0 })).rejects.toMatchObject({ statusCode: 409 });
    await expect(configureSessakuPieceOps({ ...payload, itemRevision: '0'.repeat(64) })).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.tx.productionScheduleSessakuPieceOpSplit.deleteMany).not.toHaveBeenCalled();
    await expect(configureSessakuPieceOps({ ...payload, expectedOpIds: [] })).rejects.toMatchObject({ statusCode: 409, code: 'OPERATION_SET_CHANGED' });
    await expect(configureSessakuPieceOps({ ...payload, expectedMinutes: { ...payload.expectedMinutes!, perUnitMinutes: 99 } })).rejects.toMatchObject({ statusCode: 409, code: 'RESOURCE_MINUTES_CHANGED' });
    expect(mocks.tx.productionScheduleGrindingPlanningBoardResourcePartMinutes.upsert).not.toHaveBeenCalled();
    expect(set.pieces[0].opSplits).toEqual([]);
  });

  function installCompletionReconciliation() {
    installDefinitionWrites();
    mocks.tx.$queryRaw.mockImplementation(async (sql) => sql.text?.includes('JOIN "ProductionScheduleSessakuPieceSet"') ? [{ id: set.id }]
      : String(sql).includes('SELECT "fseiban"') ? [key]
      : String(sql).includes('FOR SHARE') ? [{ id: 'part' }] : []);
    mocks.tx.productionScheduleSessakuPieceSet.findMany.mockImplementation(async () => [set]);
    mocks.tx.productionScheduleGrindingPlanningBoardOverride.groupBy.mockResolvedValue([{ siteKey: 'site' }]);
    mocks.tx.site.findMany.mockResolvedValue([]);
    mocks.tx.productionScheduleGrindingPlanningBoardResourcePartMinutes.findMany.mockImplementation(async () =>
      settings.values.map((value) => ({ ...value, siteKey: 'site' })));
    mocks.tx.productionScheduleSessakuPieceOpCompletion.deleteMany.mockImplementation(async ({ where }) => {
      const obsolete = [...completed].filter((opNo) => !where.opNo?.notIn.includes(opNo));
      obsolete.forEach((opNo) => completed.delete(opNo)); syncCompletionRecords(); return { count: obsolete.length };
    });
    mocks.tx.productionScheduleSessakuPiece.updateMany.mockImplementation(async ({ where, data }) => {
      set.pieces.filter((piece) => where.id.in.includes(piece.id)).forEach((piece) => Object.assign(piece, data));
    });
    mocks.tx.productionScheduleSessakuPieceSet.updateMany.mockImplementation(async () => { set.version += 1; });
  }

  it.each(['021', '022'])('removes disappearing completed boundaries on %s before reconciliation without reopening the piece', async (resourceCd) => {
    installCompletionReconciliation();
    if (resourceCd === '022') mocks.tx.productionScheduleSameModelResourceGroup.findMany.mockResolvedValue([
      { members: [{ resourceCd: '021' }, { resourceCd: '022' }] }
    ]);
    const done = set.pieces[0];
    done.isCompleted = true; done.completedAt = now;
    done.opSplits = [2, 3].map((fromOpNo) => ({ fromOpNo, sourceResourceCd: resourceCd, leadingSourceResourceCd: resourceCd }));
    completed = new Set([1, 2, 3, 4]); syncCompletionRecords();
    overrides.set(barId(2), override(barId(2)));
    overrides.set(barId(3), override(barId(3)));
    const unfinished = { ...done, id: randomUUID(), position: 2, isCompleted: false, completedAt: null, opSplits: [], opCompletions: [] };
    set.pieces.push(unfinished);
    const retained = structuredClone(done.opSplits[0]);
    mocks.tx.productionScheduleSessakuPieceOpSplit.findFirst.mockImplementation(async ({ where }) =>
      where.piece.isCompleted === done.isCompleted ? { pieceId: done.id } : null);
    mocks.tx.productionScheduleSessakuPieceOpSplit.findMany.mockImplementation(async ({ where }) =>
      done.opSplits!.filter((split) => where.piece.isCompleted === done.isCompleted
        && where.sourceResourceCd.in.includes(split.sourceResourceCd) && where.fromOpNo.in.includes(split.fromOpNo))
        .map((split) => ({ pieceId: done.id, fromOpNo: split.fromOpNo })));
    mocks.tx.productionScheduleSessakuPieceOpSplit.deleteMany.mockImplementation(async ({ where }) => {
      if (!where.OR) return;
      done.opSplits = done.opSplits!.filter((split) => !where.OR.some((key: { pieceId: string; fromOpNo: number }) =>
        key.pieceId === done.id && key.fromOpNo === split.fromOpNo));
    });
    await configureSessakuPieceOps(configuration([12, 18], `piece:${unfinished.id}`));
    expect(done).toMatchObject({ isCompleted: true, completedAt: now, opSplits: [retained] });
    expect([...completed]).toEqual([1, 2]);
    expect(overrides.has(barId(2))).toBe(true);
    expect(overrides.has(barId(3))).toBe(false);
    expect(mocks.tx.productionScheduleSessakuPieceOpSplit.deleteMany.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.tx.productionScheduleGrindingPlanningBoardResourcePartMinutes.upsert.mock.invocationCallOrder[0]);
  });

  it.each([false, true])('retains completed numbers and removes obsolete evidence using the rewritten intervals (all remaining done=%s)', async (allDone) => {
    installCompletionReconciliation();
    // The old tail uses a different source which still defines op 4. Reconcile must see the NEW intervals.
    set.pieces[0].opSplits = [{ fromOpNo: 3, sourceResourceCd: '022', leadingSourceResourceCd: '021' }];
    completed = new Set(allDone ? [1, 2, 3, 4] : [1, 4]); syncCompletionRecords();
    mocks.tx.productionScheduleSessakuPieceOpCompletion.findFirst.mockResolvedValue({ pieceId: pieceId() });
    const response = await configureSessakuPieceOps(configuration([12, 18]));
    expect([...completed]).toEqual(allDone ? [1, 2] : [1]);
    expect(set.pieces[0].isCompleted).toBe(allDone);
    expect(response.pieces.map((bar) => [bar.itemId, bar.isCompleted, bar.completedOpNos])).toEqual([
      [headId(), true, [1]], [barId(2), allDone, allDone ? [2] : []]
    ]);
    expect(response.parentIsCompleted).toBe(allDone);
    expect(settings.values[0].ops?.map((op) => op.minutes)).toEqual([12, 18]);
  });

  it('copies placement to completed bars created from a completed multi-operation interval', async () => {
    installCompletionReconciliation();
    set.pieces[0].opSplits = [{ fromOpNo: 3, sourceResourceCd: '021', leadingSourceResourceCd: '021' }];
    completed = new Set([1, 2]); syncCompletionRecords();
    const due = new Date('2026-12-05');
    overrides.set(sessakuPieceParentItemId(key), override(sessakuPieceParentItemId(key), { overrideResourceCd: '022' }));
    const dueSetAt = new Date('2026-11-30T00:00:00Z');
    const expiresAt = new Date('2099-01-01T00:00:00Z');
    overrides.set(headId(), override(headId(), { overrideResourceCd: '021', overrideDueDate: due, overrideDueDateSetAt: dueSetAt,
      dueDateCleared: false, orderPinned: true, alternateRank: 5, specialDueKind: 'overnight', specialDueExpiresAt: expiresAt, version: 4 }));
    const response = await configureSessakuPieceOps(configuration([12, 18, 30]));
    expect(response.pieces.find((bar) => bar.itemId === barId(2))).toMatchObject({
      isCompleted: true, effectiveResourceCd: '021', effectiveDueDate: '2026-12-05', orderPinned: true
    });
    expect(overrides.get(barId(2))).toMatchObject({ overrideResourceCd: '021', overrideDueDate: due, overrideDueDateSetAt: dueSetAt,
      dueDateCleared: false, orderPinned: true, entered: false, alternateRank: 5, specialDueKind: 'overnight', specialDueExpiresAt: expiresAt,
      version: 1 });
    expect(overrides.get(headId())).toMatchObject({ alternateRank: 5, specialDueKind: 'overnight', version: 4 });
    expect(response.pieces.find((bar) => bar.itemId === barId(3))).toMatchObject({ isCompleted: false });
  });

  it('edits the time of a completed operation without changing its completion record', async () => {
    installDefinitionWrites();
    completed = new Set([1]); syncCompletionRecords();
    await configureSessakuPieceOps(configuration([11, 22, 33, 44]));
    expect([...completed]).toEqual([1]);
    expect(current(headId())).toMatchObject({ isCompleted: true, unitRequiredMinutes: 11 });
    expect(current(barId(2))).toMatchObject({ isCompleted: false, unitRequiredMinutes: 22 });
  });

  it('keeps all 15 setup minutes when reducing three operations to two', async () => {
    installDefinitionWrites();
    settings.values[0].ops = [10, 0, 5].map((setupMinutes, index) => ({ id: `op-${index}`, opNo: index + 1, minutes: 10, setupMinutes }));
    settings.values[0].setupMinutes = 15; settings.values[0].perUnitMinutes = 30;
    await configureSessakuPieceOps(configuration([12, 18]));
    expect(settings.values[0]).toMatchObject({ setupMinutes: 15, ops: [{ setupMinutes: 15 }, { setupMinutes: 0 }] });
  });

  it('registers setup from the minimum-position head even when pressing the second unit', async () => {
    installDefinitionWrites();
    settings.values = [{ resourceCd: '022', fhincd: 'PART', perUnitMinutes: 30, setupMinutes: 15,
      ops: [{ opNo: 1, minutes: 10, setupMinutes: 15 }, { opNo: 2, minutes: 20, setupMinutes: 0 }] }];
    const first = set.pieces[0];
    first.opSplits = [{ fromOpNo: 2, sourceResourceCd: '022', leadingSourceResourceCd: '022' }];
    const second = { ...first, id: randomUUID(), position: 2, opCompletions: [], opSplits: [] };
    set.pieces = [second, first]; set.plannedQuantity = 2; detail.orderSupplements[0].plannedQuantity = 2;
    expect(current(`piece:${second.id}`).setupMinutes).toBe(0);
    expect(current(`piece:${first.id}`).setupMinutes).toBe(15);
    await configureSessakuPieceOps(configuration([10, 20], `piece:${second.id}`));
    expect(settings.values.find((value) => value.resourceCd === '021')).toMatchObject({
      setupMinutes: 15, ops: [{ setupMinutes: 15 }, { setupMinutes: 0 }]
    });
  });

  it('keeps each registered operation setup unchanged when the count is unchanged', async () => {
    installDefinitionWrites();
    settings.values[0].ops = [{ id: 'a', opNo: 3, minutes: 10, setupMinutes: 10 }, { id: 'b', opNo: 7, minutes: 20, setupMinutes: 5 }];
    settings.values[0].setupMinutes = 15; settings.values[0].perUnitMinutes = 30;
    await configureSessakuPieceOps(configuration([12, 18]));
    expect(settings.values[0]).toMatchObject({ setupMinutes: 15, ops: [{ opNo: 3, setupMinutes: 10 }, { opNo: 7, setupMinutes: 5 }] });
  });

  it('creates stable bar IDs, ranges and source operation durations and invalidates old writes', async () => {
    const old = request(headId());
    const response = await split(3);
    expect(response.pieceSetVersion).toBe(2);
    expect(response.pieces.map((item) => ({ itemId: item.itemId, range: item.opRange, minutes: item.unitRequiredMinutes, setup: item.setupMinutes, ops: item.ops?.map((op) => op.opNo) }))).toEqual([
      { itemId: headId(), range: { fromOpNo: 1, toOpNo: 2 }, minutes: 30, setup: 3, ops: [1, 2] },
      { itemId: barId(3), range: { fromOpNo: 3, toOpNo: 4 }, minutes: 70, setup: 7, ops: [3, 4] }
    ]);
    expect(response.pieces.every((item) => item.parentItemId === sessakuPieceParentItemId(key) && item.pieceId === pieceId())).toBe(true);
    expect(mocks.tx.productionScheduleSessakuPieceOpSplit.create).toHaveBeenCalledWith({ data: {
      pieceId: pieceId(), fromOpNo: 3, sourceResourceCd: '021', leadingSourceResourceCd: '021'
    } });
    expect(response.pieces[0].itemRevision).not.toBe(old.itemRevision);
    await expect(splitSessakuPieceOps({ ...old, fromOpNo: 2 })).rejects.toMatchObject({ statusCode: 409 });
    await expect(splitSessakuPieceOps({ ...request(headId()), itemRevision: old.itemRevision, fromOpNo: 2 })).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.logicalLocks.mock.invocationCallOrder[0]).toBeLessThan(mocks.boardLocks.mock.invocationCallOrder[0]);
  });

  it('copies all placement fields immediately after the original and deletes only the merged bar override', async () => {
    const original = override(headId(), { overrideDueDateSetAt: new Date('2026-11-13T01:02:03.456Z'), overrideDueDate: new Date('2026-12-01'), orderPinned: true, dueDateCleared: false,
      specialDueKind: 'today', specialDueExpiresAt: new Date('2026-12-01T15:00:00Z'), alternateRank: 1 });
    overrides.set(headId(), original);
    const splitResponse = await split(3);
    expect(splitResponse.pieces.map((item) => item.itemId)).toEqual([headId(), barId(3)]);
    expect(overrides.get(barId(3))).toMatchObject({ overrideResourceCd: '021', overrideDueDate: original.overrideDueDate, overrideDueDateSetAt: original.overrideDueDateSetAt,
      orderPinned: true, dueDateCleared: false, specialDueKind: 'today', specialDueExpiresAt: original.specialDueExpiresAt, alternateRank: original.alternateRank });
    const headBefore = overrides.get(headId());
    const response = await merge(3);
    expect(response.pieces.map((item) => item.itemId)).toEqual([headId()]);
    expect(response.pieces[0].opRange).toBeUndefined();
    expect(response.pieces[0].unitRequiredMinutes).toBe(100);
    expect(overrides.has(barId(3))).toBe(false);
    expect(overrides.get(headId())).toEqual(headBefore);
  });

  it('inherits the entered flag on split and keeps it when merging an entered tail into the head', async () => {
    overrides.set(headId(), override(headId(), { entered: true }));
    const response = await split(3);
    expect(response.pieces.map(item => item.entered)).toEqual([true, true]);
    overrides.set(headId(), { ...overrides.get(headId())!, entered: false });
    const merged = await merge(3);
    expect(merged.pieces[0]).toMatchObject({ itemId: headId(), entered: true });
    expect(overrides.get(headId())?.entered).toBe(true);
  });

  it('keeps both bar durations on a different machine with unit splitting disabled', async () => {
    await split(3);
    for (const itemId of [headId(), barId(3)]) overrides.set(itemId, override(itemId, { overrideResourceCd: '022' }));
    expect(items().map((item) => [item.effectiveResourceCd, item.unitRequiredMinutes, item.ops?.map((op) => op.opNo)])).toEqual([
      ['022', 30, [1, 2]], ['022', 70, [3, 4]]
    ]);
  });

  it('copies machine, due date, pin and immediate rank when splitting an already completed piece', async () => {
    set.pieces[0].isCompleted = true;
    completed = new Set([1, 2, 3, 4]); syncCompletionRecords();
    const original = override(headId(), { overrideResourceCd: '021', overrideDueDate: new Date('2026-12-05'),
      overrideDueDateSetAt: new Date('2026-11-30T00:00:00Z'), dueDateCleared: false, orderPinned: true, alternateRank: 7,
      specialDueKind: 'overnight', specialDueExpiresAt: new Date('2099-01-01T00:00:00Z'), entered: true, version: 4 });
    overrides.set(headId(), original);
    const response = await split(3);
    expect(response.pieces).toHaveLength(2);
    expect(response.pieces.every((item) => item.isCompleted)).toBe(true);
    expect(overrides.get(barId(3))).toMatchObject({ overrideResourceCd: original.overrideResourceCd,
      overrideDueDate: original.overrideDueDate, overrideDueDateSetAt: original.overrideDueDateSetAt, dueDateCleared: false,
      orderPinned: true, entered: true, alternateRank: 7, specialDueKind: 'overnight', specialDueExpiresAt: original.specialDueExpiresAt,
      version: 1 });
    expect(response.pieces.find((item) => item.itemId === barId(3))).toMatchObject({
      effectiveResourceCd: '021', effectiveDueDate: '2026-12-05', orderPinned: true, alternateRank: 7
    });
  });

  it('copies the parent placement when splitting a completed piece without its own override', async () => {
    set.pieces[0].isCompleted = true;
    completed = new Set([1, 2, 3, 4]); syncCompletionRecords();
    const parent = override(sessakuPieceParentItemId(key), { overrideResourceCd: '021', overrideDueDate: new Date('2026-12-05'),
      overrideDueDateSetAt: new Date('2026-11-30T00:00:00Z'), dueDateCleared: true, orderPinned: true, entered: true, alternateRank: 9,
      specialDueKind: 'today', specialDueExpiresAt: new Date('2099-01-01T00:00:00Z'), version: 4 });
    overrides.set(parent.itemKey, parent);
    await split(3);
    expect(overrides.get(barId(3))).toMatchObject({ overrideDueDate: parent.overrideDueDate,
      overrideDueDateSetAt: parent.overrideDueDateSetAt, dueDateCleared: true, orderPinned: true, entered: false,
      specialDueKind: 'today', specialDueExpiresAt: parent.specialDueExpiresAt, version: 1 });
  });

  it('supports repeated inner splits and merging the earliest boundary without losing the original head source', async () => {
    await split(3);
    overrides.set(barId(3), override(barId(3), { overrideResourceCd: '022', alternateRank: 2 }));
    await split(4, barId(3));
    expect(items().map((item) => [item.itemId, item.unitRequiredMinutes])).toEqual([[headId(), 30], [barId(3), 60], [barId(4), 80]]);
    await merge(3);
    expect(items().map((item) => [item.itemId, item.opRange, item.unitRequiredMinutes])).toEqual([
      [headId(), { fromOpNo: 1, toOpNo: 3 }, 60], [barId(4), { fromOpNo: 4, toOpNo: 4 }, 80]
    ]);
    expect(set.pieces[0].opSplits).toMatchObject([{ fromOpNo: 4, sourceResourceCd: '022', leadingSourceResourceCd: '021' }]);
    await merge(4);
    expect(items().map((item) => item.itemId)).toEqual([headId()]);
    expect(set.pieces[0].opSplits).toEqual([]);
  });

  it.each([1, 0, 5, 2.5])('rejects an invalid split boundary %s without writing', async (fromOpNo) => {
    await expect(split(fromOpNo)).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_PIECE_OP_BOUNDARY' });
    expect(mocks.tx.productionScheduleSessakuPieceOpSplit.create).not.toHaveBeenCalled();
  });

  it('rejects splitting outside the selected interval and merging the leading bar', async () => {
    await split(3);
    await expect(split(3, barId(3))).rejects.toMatchObject({ statusCode: 400 });
    await expect(split(4, headId())).rejects.toMatchObject({ statusCode: 400 });
    await expect(mergeSessakuPieceOps(request(headId()))).rejects.toMatchObject({ statusCode: 400 });
  });

  it('propagates a quantity merge to the linked later non-grinding process', async () => {
    set.pieces.push(...[2, 3].map((position) => ({ ...set.pieces[0], id: randomUUID(), position, opCompletions: [], opSplits: [] })));
    set.plannedQuantity = 3; detail.orderSupplements[0].plannedQuantity = 3;
    const laterKey = { ...key, fsigencd: '031', fkojun: '20' };
    const laterRow = { id: 'later', rowData: { FSEIBAN: 'S', FHINCD: 'PART', FSIGENCD: '031', FKOJUN: '20', ProductNo: '1', FSIGENSHOYORYO: '100' }, updatedAt: null };
    const laterSet: SessakuPieceSet = { ...set, ...laterKey, id: 'later-set', sourcePieceSetId: set.id, pieces: [] };
    mocks.rows.mockResolvedValue([row, laterRow]);
    mocks.details.mockImplementation(async () => new Map([['row', detail], ['later', detail]]));
    mocks.sets.mockImplementation(async () => new Map([[encodeSessakuPieceKey(key), set], [encodeSessakuPieceKey(laterKey), laterSet]]));
    mocks.tx.productionScheduleSessakuPieceSet.findMany.mockResolvedValue([laterSet]);
    mocks.logicalLocks.mockResolvedValue(new Set([encodeSessakuPieceKey(key), encodeSessakuPieceKey(laterKey)]));
    // After the merge the service re-reads the set; the later process must receive the merged pieces, not the old ones.
    const merged: SessakuPieceSet = { ...set, pieces: [{ ...set.pieces[0], id: 'merged', quantity: 2 }, { ...set.pieces[2], position: 3 }] };
    mocks.tx.productionScheduleSessakuPiece.create.mockImplementation(async () => { mocks.readSet.mockImplementation(async () => merged); });
    const selected = set.pieces.slice(0, 2).map((piece) => current(`piece:${piece.id}`));
    await mergeSessakuPieces({ siteKey: 'site', parentItemId: sessakuPieceParentItemId(key), expectedPieceSetVersion: set.version,
      pieceIds: selected.map((item) => item.pieceId!), itemRevisions: Object.fromEntries(selected.map((item) => [item.itemId, item.itemRevision])) });
    expect(mocks.tx.productionScheduleSessakuPieceSet.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'later-set' } }));
    expect(mocks.quantities).toHaveBeenCalledWith(mocks.tx, expect.objectContaining(laterKey), expect.anything(), true,
      expect.objectContaining({ set: expect.objectContaining({ pieces: [expect.objectContaining({ quantity: 2 }), expect.objectContaining({ quantity: 1 })] }) }));
    expect(mocks.progress).toHaveBeenCalledWith(mocks.tx, expect.objectContaining(laterKey), expect.objectContaining({ emptyIsIncomplete: true }));
  });

  it.each(['split', 'merge'] as const)('rejects stale operation %s revisions and versions before writes', async (action) => {
    await split(3);
    const itemId = action === 'split' ? headId() : barId(3);
    const run = (params: ReturnType<typeof request>) => action === 'split' ? splitSessakuPieceOps({ ...params, fromOpNo: 2 }) : mergeSessakuPieceOps(params);
    mocks.tx.productionScheduleSessakuPieceOpSplit.create.mockClear();
    await expect(run({ ...request(itemId), expectedPieceSetVersion: set.version - 1 })).rejects.toMatchObject({ statusCode: 409 });
    await expect(run({ ...request(itemId), itemRevision: '0'.repeat(64) })).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.tx.productionScheduleSessakuPieceOpSplit.create).not.toHaveBeenCalled();
    expect(mocks.tx.productionScheduleSessakuPieceOpSplit.delete).not.toHaveBeenCalled();
  });

  it.each(['split', 'merge'] as const)('rejects quantity %s on a piece that has operation boundaries', async (action) => {
    await split(3);
    const params = { siteKey: 'site', parentItemId: sessakuPieceParentItemId(key), expectedPieceSetVersion: set.version };
    await expect(action === 'split'
      ? splitSessakuPieces({ ...params, targetPieceId: pieceId(), itemRevision: current(headId()).itemRevision, quantities: [1, 1] })
      : mergeSessakuPieces({ ...params, pieceIds: [pieceId(), randomUUID()], itemRevisions: {} }))
      .rejects.toMatchObject({ statusCode: 409, code: 'PIECE_OP_SPLITS_EXIST' });
    expect(mocks.tx.productionScheduleSessakuPiece.createMany).not.toHaveBeenCalled();
    expect(mocks.tx.productionScheduleSessakuPiece.deleteMany).not.toHaveBeenCalled();
  });

  it('completes intervals separately and completes the whole piece after all operations', async () => {
    await split(3);
    for (const opNo of [1, 2, 3, 4]) {
      const itemId = opNo < 3 ? headId() : barId(3);
      await setSessakuPieceOpCompletion({ ...request(itemId), pieceId: pieceId(), opNo, intent: 'complete' });
      expect(current(headId()).isCompleted).toBe(opNo >= 2);
      expect(current(barId(3)).isCompleted).toBe(opNo === 4);
      expect(set.pieces[0].isCompleted).toBe(opNo === 4);
    }
    await setSessakuPieceOpCompletion({ ...request(barId(3)), pieceId: pieceId(), opNo: 3, intent: 'incomplete' });
    expect(current(headId()).isCompleted).toBe(true);
    expect(current(barId(3)).isCompleted).toBe(false);
    expect(current(headId()).completedOpNos).toEqual([1, 2]);
    expect(current(barId(3)).completedOpNos).toEqual([4]);
  });

  it('applies whole-piece completion and undo to every interval from a trailing bar revision', async () => {
    await split(3);
    overrides.set(barId(3), override(barId(3), { overrideResourceCd: '022' }));
    await setSessakuPieceCompletion({ ...request(barId(3)), pieceId: pieceId(), intent: 'complete' });
    expect([...completed]).toEqual([1, 2, 3, 4]);
    expect(items().every((item) => item.isCompleted)).toBe(true);
    await setSessakuPieceCompletion({ ...request(barId(3)), pieceId: pieceId(), intent: 'incomplete' });
    expect([...completed]).toEqual([]);
    expect(items().every((item) => !item.isCompleted)).toBe(true);
  });

  it('rejects whole-piece completion when itemId and its valid revision belong to another piece', async () => {
    set.pieces.push({ ...set.pieces[0], id: randomUUID(), position: 2, opCompletions: [], opSplits: [] });
    set.plannedQuantity = 2; detail.orderSupplements[0].plannedQuantity = 2;
    const foreignItemId = `piece:${set.pieces[1].id}`;
    await expect(setSessakuPieceCompletion({ ...request(foreignItemId), pieceId: pieceId(), intent: 'complete' }))
      .rejects.toMatchObject({ statusCode: 409, code: 'STALE_SESSAKU_PIECES' });
    expect(mocks.tx.productionScheduleSessakuPieceOpCompletion.createMany).not.toHaveBeenCalled();
    expect(mocks.tx.productionScheduleSessakuPiece.update).not.toHaveBeenCalled();
    expect(set.pieces.every((piece) => !piece.isCompleted)).toBe(true);
  });
});
