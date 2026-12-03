import type { Prisma, ProductionScheduleGrindingPlanningBoardMount as Mount } from '@prisma/client';
import type { GrindingPlanningBoardItem, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';
import { beforeEach, expect, it, vi } from 'vitest';
import { runPlanningBoardMountAutoCompletion as tick } from '../grinding-planning-board/mount-auto-completion.js';
import type { MountCompletionGuard } from '../grinding-planning-board/shared.js';

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(), count: vi.fn(), updateMany: vi.fn(), project: vi.fn(), testBars: vi.fn(),
  row: vi.fn(), piece: vi.fn(), op: vi.fn(), warn: vi.fn()
}));
vi.mock('../../../lib/prisma.js', () => ({ prisma: {
  productionScheduleGrindingPlanningBoardMount: mocks,
  $transaction: (work: (tx: unknown) => unknown) => work({ productionScheduleGrindingPlanningBoardMount: mocks })
} }));
vi.mock('../../../lib/logger.js', () => ({ logger: { warn: mocks.warn } }));
vi.mock('../grinding-planning-board/source.js', () => ({
  readOverrides: async () => new Map(), readLaneCandidateKeys: async () => [{}], readWinnerRowsByFseibans: async () => []
}));
vi.mock('../grinding-planning-board/state.js', () => ({
  readState: async () => ({}), readStateUncheckedFseibans: async () => [], stateOrder: () => ['S']
}));
vi.mock('../grinding-planning-board/test-bars.js', async (original) => ({
  ...await original<typeof import('../grinding-planning-board/test-bars.js')>(), readPlanningTestBars: mocks.testBars
}));
vi.mock('../grinding-planning-board/write.js', () => ({ resolveCurrentProjectionInTransaction: mocks.project }));
vi.mock('../grinding-planning-board-resource-capacity.service.js', () => ({ getGrindingPlanningBoardResourceCapacity: async () => ({}) }));
vi.mock('../policies/resource-category-policy.service.js', async (original) => ({
  ...await original<typeof import('../policies/resource-category-policy.service.js')>(),
  getResourceCategoryPolicy: async () => ({ grindingResourceCds: [], cuttingExcludedResourceCds: [] })
}));
vi.mock('../production-schedule-command.service.js', () => ({ setProductionScheduleRowCompletionIntent: mocks.row }));
vi.mock('../sessaku-pieces/sessaku-pieces.service.js', () => ({
  setSessakuPieceCompletion: mocks.piece, setSessakuPieceOpCompletion: mocks.op
}));
vi.mock('../sessaku-pieces/piece-audit.js', () => ({
  runSessakuPieceOperation: (audit: unknown, run: (audit: unknown) => unknown) => run(audit)
}));

const date = (minutes: number) => new Date(minutes * 60_000);
let items: GrindingPlanningBoardItem[];
let mounts: Mount[];
let tests: GrindingPlanningBoardTestBar[];
const bar = (id: string, alternateRank: number, patch?: Partial<GrindingPlanningBoardItem>): GrindingPlanningBoardItem => ({
  itemId: id, sourceRowId: id, kind: 'row', fseiban: 'S', fhincd: 'P', productNo: '1', processOrder: '1',
  originalResourceCd: '1', effectiveResourceCd: '1', entered: true, alternateRank, isCompleted: false,
  itemRevision: 'revision-1', requiredMinutesKnown: true, requiredMinutes: 5, ...patch
} as GrindingPlanningBoardItem);
const mount = (item: GrindingPlanningBoardItem, patch?: Partial<Mount>): Mount => ({
  itemKey: item.itemId, sourceRowId: item.sourceRowId, siteKey: 'site', resourceCd: '1',
  pieceId: item.pieceId ?? null, opNos: [], palletNo: null, mountedAt: date(0), countingStartedAt: null, ...patch
});
function finish(item: GrindingPlanningBoardItem) {
  item.isCompleted = true;
  mounts = mounts.filter((mark) => mark.itemKey !== item.itemId);
}
const verify = (params: { verifyMount: MountCompletionGuard }, item: GrindingPlanningBoardItem) =>
  params.verifyMount({ productionScheduleGrindingPlanningBoardMount: mocks } as unknown as Prisma.TransactionClient, item.sourceRowId);

beforeEach(() => {
  vi.resetAllMocks();
  items = [];
  mounts = [];
  tests = [];
  const matching = (where: Record<string, unknown>) => mounts.find((mark) =>
    Object.entries(where).every(([key, value]) => value instanceof Date
      ? mark[key as keyof Mount] instanceof Date && Number(mark[key as keyof Mount]) === +value
      : mark[key as keyof Mount] === value));
  mocks.findMany.mockImplementation(async () => mounts.filter((mark) => mark.mountedAt && mark.siteKey).map((mark) => ({ ...mark })));
  mocks.count.mockImplementation(async ({ where }) => Number(Boolean(matching(where))));
  mocks.updateMany.mockImplementation(async ({ where, data }) => Object.assign(matching(where)!, data));
  mocks.testBars.mockImplementation(async () => ({ testBars: tests }));
  mocks.project.mockImplementation(async () => ({
    byItemId: new Map(items.map((item) => [item.itemId, item])), resourceMinutes: {
      ownSourceResourceCds: ['1'], values: [{ resourceCd: '1', fhincd: 'P', setupMinutes: 2 }]
    }
  }));
  mocks.row.mockImplementation(async (params) => {
    const item = items.find((bar) => bar.sourceRowId === params.rowId)!;
    await verify(params, item);
    finish(item);
  });
});

it('waits behind unmarked work and test bars, then counts and completes one mount at a time', async () => {
  const [previous, first, second] = items = [bar('previous', 1), bar('first', 3), bar('second', 4)];
  tests = [{ kind: 'test', resourceCd: '1', alternateRank: 2 }] as GrindingPlanningBoardTestBar[];
  mounts = [mount(first!), mount(second!)];
  await tick(date(1));
  expect(mounts.map((mark) => mark.countingStartedAt)).toEqual([null, null]);
  previous!.isCompleted = true;
  await tick(date(2));
  expect(mounts.map((mark) => mark.countingStartedAt)).toEqual([null, null]);
  tests[0]!.isCompleted = true;
  await tick(date(3));
  expect(mounts.map((mark) => mark.countingStartedAt)).toEqual([date(3), null]);
  await tick(date(8));
  expect(first!.isCompleted).toBe(true);
  expect(mounts[0]!.countingStartedAt).toBeNull();
  await tick(date(9));
  expect(mounts[0]!.countingStartedAt).toEqual(date(9));
  await tick(date(14));
  expect(second!.isCompleted).toBe(true);
  first!.isCompleted = false;
  await tick(date(60));
  expect(first!.isCompleted).toBe(false);
  expect(mocks.row.mock.calls.map(([params]) => params)).toEqual([
    expect.objectContaining({ rowId: 'first', locationKey: 'site', intent: 'complete' }),
    expect.objectContaining({ rowId: 'second', locationKey: 'site', intent: 'complete' })
  ]);
});

it('skips legacy marks and unknown standard times', async () => {
  const legacy = bar('legacy', 2);
  const unknown = bar('unknown', 1, { requiredMinutes: null, requiredMinutesKnown: false });
  items = [legacy, unknown];
  mounts = [mount(legacy, { mountedAt: null }), mount(unknown)];
  await tick(date(1));
  await tick(date(60));
  expect(mocks.row).not.toHaveBeenCalled();
  expect(mounts[0]!.countingStartedAt).toBeNull();
});

it('rechecks placement inside completion and resets the clock if an earlier bar reopens', async () => {
  const previous = bar('previous', 1, { isCompleted: true });
  const next = bar('next', 2);
  items = [previous, next];
  mounts = [mount(next)];
  await tick(date(1));
  mocks.row.mockImplementationOnce(async (params) => {
    previous.isCompleted = false;
    await verify(params, next);
    finish(next);
  });
  await tick(date(6));
  expect(mocks.warn).toHaveBeenCalledWith(expect.objectContaining({
    err: expect.objectContaining({ code: 'STALE_PLANNING_BOARD_MOUNT' })
  }), expect.any(String));
  await tick(date(7));
  expect(mounts[0]!.countingStartedAt).toBeNull();
  expect(next.isCompleted).toBe(false);
});

it.each([false, true])('uses unit processing plus setup and the matching piece completion service (range=%s)', async (range) => {
  const item = bar(range ? 'pieceops:p:2' : 'piece:p', 1, {
    kind: 'piece', pieceId: 'p', pieceSetVersion: 1, unitRequiredMinutes: 5,
    ...(range ? { opRange: { fromOpNo: 2, toOpNo: 3 }, ops: [{ opNo: 2, minutes: 2 }, { opNo: 3, minutes: 3 }],
      completedOpNos: [], setupMinutes: 2 } : {})
  });
  items = [item];
  mounts = [mount(item)];
  mocks.piece.mockImplementation(async (params) => { await verify(params, item); finish(item); });
  mocks.op.mockImplementation(async (params) => {
    await verify(params, item);
    expect(params.itemRevision).toBe(item.itemRevision);
    expect(params.expectedPieceSetVersion).toBe(item.pieceSetVersion);
    item.completedOpNos!.push(params.opNo);
    item.itemRevision = 'revision-2';
    item.pieceSetVersion = 2;
    if (params.opNo === 3) finish(item);
    return { pieces: [item] };
  });
  await tick(date(1));
  await tick(date(7));
  expect(item.isCompleted).toBe(false);
  await tick(date(8));
  expect(item.isCompleted).toBe(true);
  const completion = range ? mocks.op : mocks.piece;
  expect(completion).toHaveBeenNthCalledWith(1, expect.objectContaining({
    siteKey: 'site', pieceId: 'p', itemId: item.itemId, intent: 'complete',
    expectedPieceSetVersion: 1, itemRevision: 'revision-1',
    audit: expect.objectContaining({ actorDeviceName: 'planning-board-mount-scheduler' })
  }));
  expect(mocks.op.mock.calls.map(([params]) => params.opNo)).toEqual(range ? [2, 3] : []);
});
