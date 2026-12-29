import type { Prisma, ProductionScheduleGrindingPlanningBoardMount as Mount, ProductionScheduleGrindingPlanningBoardTestBar as TestBar } from '@prisma/client';
import type { GrindingPlanningBoardItem, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';
import { beforeEach, expect, it, vi } from 'vitest';
import { alignPlanningBoardMountTiming, alignPlanningBoardMountTimingForActiveSites, runPlanningBoardMountAutoCompletion as tick, updatePlanningBoardMountTiming } from '../grinding-planning-board/mount-auto-completion.js';
import type { MountCompletionGuard } from '../grinding-planning-board/shared.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { projectPlanningTestBar } from '../grinding-planning-board/test-bars.js';

const mocks = vi.hoisted(() => ({
  overrides: { findMany: vi.fn() }, findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn(), updateMany: vi.fn(), project: vi.fn(), testBars: vi.fn(),
  lockState: vi.fn(async () => ({ id: 'board', processStates: { cutting: { seibanOrder: ['S'], uncheckedFseibans: [] } } })), lockSourceRows: vi.fn(async () => undefined),
  testTable: { findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() }, boardTable: { update: vi.fn() },
  row: vi.fn(), piece: vi.fn(), op: vi.fn(), warn: vi.fn(), presence: vi.fn(), gone: new Map<string, Date>(), laneKeys: vi.fn(), winners: vi.fn()
}));
vi.mock('../../../lib/prisma.js', () => {
  const tables = { $executeRaw: vi.fn(), productionScheduleGrindingPlanningBoardMount: mocks,
    productionScheduleGrindingPlanningBoardOverride: mocks.overrides,
    productionScheduleGrindingPlanningBoardTestBar: mocks.testTable, productionScheduleGrindingPlanningBoardState: mocks.boardTable };
  return { prisma: { ...tables, $transaction: (work: (tx: unknown) => unknown) => work(tables) } };
});
vi.mock('../../../lib/logger.js', () => ({ logger: { warn: mocks.warn } }));
vi.mock('../grinding-planning-board/source.js', () => ({
  readLaneCandidateKeys: mocks.laneKeys, readOverrides: async () => new Map(),
  // A row gone from the production schedule since a day is dropped only by a presence cutoff at or after that day.
  readWinnerRowsByFseibans: async (...args: unknown[]) => { mocks.winners(...args); return readWinners(...args as Parameters<typeof readWinners>); }
}));
const readWinners = (_client: unknown, _order: unknown, scope: { inboundKeys: string[]; presenceCutoff?: Date | null }) =>
  [...new Set(items.filter(({ itemId }) => scope.inboundKeys.includes(itemId)).map(({ sourceRowId }) => sourceRowId))]
    .filter((id) => {
      const goneSince = mocks.gone.get(id);
      return !(goneSince && scope.presenceCutoff && scope.presenceCutoff >= goneSince);
    }).map((id) => ({ id, rowData: {} }));
vi.mock('../schedule-row-presence.service.js', async (original) => ({
  ...await original<typeof import('../schedule-row-presence.service.js')>(), readScheduleRowPresence: mocks.presence
}));
vi.mock('../grinding-planning-board/state.js', () => ({
  checkedSeibanOrder: ({ seibanOrder, uncheckedFseibans }: { seibanOrder: string[]; uncheckedFseibans?: string[] }) =>
    seibanOrder.filter(value => !(uncheckedFseibans ?? []).includes(value)),
  lockState: mocks.lockState, readState: async () => ({ processStates: { cutting: { seibanOrder: ['S'], uncheckedFseibans: [] } } }),
  planningState: (_state: unknown, states: Record<string, unknown>, process: string) => states[process]
}));
vi.mock('../grinding-planning-board/source-row-lock.js', () => ({ lockPlanningSourceRows: mocks.lockSourceRows }));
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
vi.mock('../sessaku-pieces/piece-key.js', async (original) => ({
  ...await original<typeof import('../sessaku-pieces/piece-key.js')>(), readSessakuPieceSets: async () => new Map()
}));
vi.mock('../sessaku-pieces/piece-audit.js', () => ({
  runSessakuPieceOperation: (audit: unknown, run: (audit: unknown) => unknown) => run(audit)
}));

const date = (minutes: number) => new Date(minutes * 60_000);
let items: GrindingPlanningBoardItem[];
let mounts: Mount[];
let tests: GrindingPlanningBoardTestBar[];
let mountedTests: TestBar[];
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
  params.verifyMount({ productionScheduleGrindingPlanningBoardMount: mocks, productionScheduleGrindingPlanningBoardOverride: mocks.overrides } as unknown as Prisma.TransactionClient, item.sourceRowId);

beforeEach(() => {
  vi.resetAllMocks();
  items = [];
  mounts = [];
  tests = [];
  mountedTests = [];
  const matching = (where: Record<string, unknown>) => mounts.find((mark) =>
    Object.entries(where).every(([key, value]) => value instanceof Date
      ? mark[key as keyof Mount] instanceof Date && Number(mark[key as keyof Mount]) === +value
      : key === 'mountedAt' && value && typeof value === 'object' && 'not' in value ? mark.mountedAt != null
      : mark[key as keyof Mount] === value));
  mocks.findMany.mockImplementation(async ({ where }) => mounts.filter((mark) =>
    mark.mountedAt && mark.siteKey && (typeof where.siteKey !== 'string' || mark.siteKey === where.siteKey)).map((mark) => ({ ...mark })));
  mocks.findFirst.mockImplementation(async ({ where }) => matching(where) ?? null);
  mocks.count.mockImplementation(async ({ where }) => Number(Boolean(matching(where))));
  mocks.updateMany.mockImplementation(async ({ where, data }) => {
    const mark = matching(where);
    if (!mark) return { count: 0 };
    Object.assign(mark, data);
    return { count: 1 };
  });
  mocks.testTable.findMany.mockImplementation(async ({ where }) => mountedTests.filter((row) =>
    row.mountedAt && !row.completedAt && !row.deletedAt && (!where.siteKey || row.siteKey === where.siteKey)).map((row) => ({ ...row })));
  const matchingTest = (where: Record<string, unknown>) => mountedTests.find((row) => Object.entries(where).every(([key, value]) =>
    value instanceof Date ? row[key as keyof TestBar] instanceof Date && Number(row[key as keyof TestBar]) === +value
      : key === 'mountedAt' && value && typeof value === 'object' && 'not' in value ? row.mountedAt != null
      : row[key as keyof TestBar] === value));
  mocks.testTable.findFirst.mockImplementation(async ({ where }) => matchingTest(where) ?? null);
  mocks.testTable.updateMany.mockImplementation(async ({ where, data }) => {
    const row = matchingTest(where);
    if (!row) return { count: 0 };
    Object.assign(row, data, { version: row.version + (data.version?.increment ?? 0) });
    return { count: 1 };
  });
  mocks.testBars.mockImplementation(async () => ({ testBars: [...tests, ...mountedTests.map(projectPlanningTestBar)] }));
  mocks.gone.clear();
  mocks.overrides.findMany.mockImplementation(async () =>
    items.filter((item) => item.entered).map(({ itemId, effectiveResourceCd }) => ({ itemKey: itemId, overrideResourceCd: effectiveResourceCd })));
  mocks.laneKeys.mockImplementation(async (_client, _site, _resources, ids: string[]) => [...new Set(ids)]);
  mocks.presence.mockResolvedValue({ key: '1970-01-01', cutoff: date(0) });
  mocks.project.mockImplementation(async ({ preloaded }: { preloaded: { rows: Array<{ id: string }> } }) => ({
    byItemId: new Map(items.filter(({ sourceRowId }) => preloaded.rows.some(({ id }) => id === sourceRowId))
      .map((item) => [item.itemId, item])), resourceMinutes: {
      ownSourceResourceCds: ['1'], values: [{ resourceCd: '1', fhincd: 'P', setupMinutes: 2 }]
    }
  }));
  mocks.row.mockImplementation(async (params) => {
    const item = items.find((bar) => bar.sourceRowId === params.rowId)!;
    await verify(params, item);
    finish(item);
  });
});

const shift = (target: GrindingPlanningBoardItem, to: number, siteKey = 'site') =>
  updatePlanningBoardMountTiming({ siteKey, itemId: target.itemId, sourceRowId: target.sourceRowId,
    expectedCountingStartedAt: date(50).toISOString(), countingStartedAt: date(to).toISOString() }, date(59));

it('saves the start with the board and source-row locks and delays automatic completion', async () => {
  const target = bar('head', 1, { requiredMinutes: 20 });
  items = [target];
  mounts = [mount(target, { countingStartedAt: date(50) })];
  expect(await shift(target, 65)).toEqual({ countingStartedAt: date(65).toISOString() });
  expect(mocks.lockState).toHaveBeenCalledWith(expect.anything(), 'site');
  expect(mocks.lockSourceRows).toHaveBeenCalledWith(expect.anything(), [target.sourceRowId]);
  await tick(date(70));
  expect(target.isCompleted).toBe(false);
  await tick(date(85));
  expect(target.isCompleted).toBe(true);
});

it('clamps the start so processing plus setup ends exactly five minutes from now', async () => {
  const target = bar('head', 1, { kind: 'piece', pieceId: 'p', unitRequiredMinutes: 20 });
  items = [target];
  mounts = [mount(target, { countingStartedAt: date(50) })];
  expect(await shift(target, 0)).toEqual({ countingStartedAt: date(42).toISOString() });
  expect(mounts[0]?.countingStartedAt).toEqual(date(42));
});

it('never delays completion when moved earlier with less than one step left', async () => {
  const target = bar('head', 1, { requiredMinutes: 10 });
  items = [target];
  mounts = [mount(target, { countingStartedAt: date(50) })];
  expect(await shift(target, 45)).toEqual({ countingStartedAt: date(50).toISOString() });
});

it.each(['not head', 'not mounted', 'not counting', 'unknown minutes', 'other site', 'concurrent change'] as const)
  ('rejects a shift when %s', async (reason) => {
    const target = bar('head', 2, reason === 'unknown minutes' ? { requiredMinutes: null } : {});
    items = reason === 'not head' ? [bar('earlier', 1), target] : [target];
    mounts = reason === 'not mounted' ? [] : [mount(target, { countingStartedAt: reason === 'not counting' ? null : date(50) })];
    if (reason === 'concurrent change') mocks.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(shift(target, 65, reason === 'other site' ? 'elsewhere' : 'site')).rejects.toMatchObject({
      statusCode: 409, code: reason === 'unknown minutes' ? 'PLANNING_BOARD_MOUNT_MINUTES_UNKNOWN' : 'STALE_PLANNING_BOARD_MOUNT'
    });
    if (reason !== 'concurrent change') expect(mocks.updateMany).not.toHaveBeenCalled();
  });

const mountedTest = (patch?: Partial<TestBar>): TestBar => ({
  id: '22a2ef84-772f-4822-b4e3-bc1c930a9c83', csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: 'site',
  sequence: 1, partName: '試作部品', resourceCd: '1', minutes: 20, alternateRank: 2, version: 1, completedAt: null,
  deletedAt: null, createdAt: date(0), updatedAt: date(1), mountedAt: date(50), countingStartedAt: date(50), palletNo: 12, ...patch
});
const shiftTest = (target: TestBar, to: number, expected = 50) => updatePlanningBoardMountTiming({
  siteKey: 'site', itemId: `test:${target.id}`, expectedCountingStartedAt: date(expected).toISOString(), countingStartedAt: date(to).toISOString()
}, date(59));

it.each([[65, 65], [0, 44]])('shifts a mounted test head from 50 to %i (saved %i)', async (requested, saved) => {
  const target = mountedTest();
  mountedTests = [target];
  expect(await shiftTest(target, requested)).toEqual({ countingStartedAt: date(saved).toISOString() });
  expect(mocks.lockState).toHaveBeenCalledWith(expect.anything(), 'site');
  expect(mocks.lockSourceRows).not.toHaveBeenCalled();
  expect(mocks.testTable.updateMany).toHaveBeenCalledExactlyOnceWith({
    where: expect.objectContaining({ version: 1, mountedAt: date(50), countingStartedAt: date(50) }),
    data: { countingStartedAt: date(saved), updatedAt: date(1) }
  });
  expect(target).toMatchObject({ countingStartedAt: date(saved), updatedAt: date(1), version: 1 });
});

it.each(['not head', 'stale expectation', 'concurrent change'] as const)('rejects a test shift when %s', async (reason) => {
  const target = mountedTest();
  mountedTests = [target];
  if (reason === 'not head') items = [bar('earlier', 1)];
  if (reason === 'concurrent change') mocks.testTable.updateMany.mockResolvedValueOnce({ count: 0 });
  await expect(shiftTest(target, 65, reason === 'stale expectation' ? 55 : 50)).rejects.toMatchObject({
    statusCode: 409, code: 'STALE_PLANNING_BOARD_MOUNT'
  });
  expect(mocks.testTable.updateMany).toHaveBeenCalledTimes(reason === 'concurrent change' ? 1 : 0);
});

it('passes over a mounted head gone from the production schedule, like the board list', async () => {
  const [gone, next] = items = [bar('gone', 1), bar('next', 2)];
  mounts = [mount(gone!, { countingStartedAt: date(0) }), mount(next!)];
  mocks.gone.set('gone', date(0));
  await tick(date(1));
  expect(mounts.map((mark) => mark.countingStartedAt)).toEqual([null, date(1)]);
  await tick(date(10));
  expect(gone!.isCompleted).toBe(false);
  expect(next!.isCompleted).toBe(true);
  expect(mocks.presence).toHaveBeenCalled();
});

it('rereads the presence cutoff under the completion locks', async () => {
  const gone = bar('gone', 1);
  items = [gone];
  mounts = [mount(gone, { countingStartedAt: date(0) })];
  // The day's last ingest finishes after the timing pass read the cutoff: the elapsed head is now gone from the schedule.
  mocks.gone.set('gone', date(60));
  mocks.presence.mockResolvedValueOnce({ key: '1970-01-01', cutoff: date(0) }).mockResolvedValue({ key: '1970-01-01', cutoff: date(60) });
  await tick(date(30));
  expect(mocks.row).toHaveBeenCalledOnce();
  expect(gone.isCompleted).toBe(false);
  expect(mocks.warn).toHaveBeenCalledWith(expect.objectContaining({
    err: expect.objectContaining({ code: 'STALE_PLANNING_BOARD_MOUNT' })
  }), expect.any(String));
});

it('reads lane candidates for every mounted machine in one call and passes them to the winner read', async () => {
  const [first, second] = items = [
    bar('first', 1, { entered: false }), bar('second', 2, { effectiveResourceCd: '2', originalResourceCd: '2', entered: false }),
    bar('entered', 3), bar('ordinary', 4, { entered: false }), bar('elsewhere', 5, { effectiveResourceCd: '3' })
  ];
  mounts = [mount(first!), mount(second!, { resourceCd: '2' })];
  await tick(date(1));
  expect(mocks.overrides.findMany).toHaveBeenCalledExactlyOnceWith({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: 'site', entered: true }
  });
  const ids = ['first', 'second', 'entered'];
  expect(mocks.laneKeys).toHaveBeenLastCalledWith(expect.anything(), 'site', [], ids);
  expect(mocks.winners).toHaveBeenCalledExactlyOnceWith(expect.anything(), ['S'], {
    resourceCds: [], inboundKeys: ids, presenceCutoff: date(0)
  });
});

it('does not wait behind unentered unmarked work for an unentered mount', async () => {
  const [ahead, target] = items = [bar('unentered', 1, { entered: false }), bar('mounted', 2, { entered: false })];
  mounts = [mount(target!)];
  await tick(date(1));
  expect(mounts[0]?.countingStartedAt).toEqual(date(1));
  await tick(date(100));
  expect(target!.isCompleted).toBe(true);
  expect(ahead!.isCompleted).toBe(false);
});

it('does not wait behind unentered unmarked work for a mounted test bar', async () => {
  const target = mountedTest({ countingStartedAt: null });
  items = [bar('unentered', 1, { entered: false })];
  mountedTests = [target];
  await tick(date(60));
  expect(target.countingStartedAt).toEqual(date(60));
  await tick(date(80));
  expect(target.completedAt).toEqual(date(80));
  expect(items[0]!.isCompleted).toBe(false);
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
  expect(mounts[0]).toMatchObject({ itemKey: 'second', countingStartedAt: date(8) });
  expect(second!.isCompleted).toBe(false);
  await tick(date(13));
  expect(second!.isCompleted).toBe(true);
  first!.isCompleted = false;
  await tick(date(60));
  expect(first!.isCompleted).toBe(false);
  expect(mocks.row.mock.calls.map(([params]) => params)).toEqual([
    expect.objectContaining({ rowId: 'first', locationKey: 'site', intent: 'complete' }),
    expect.objectContaining({ rowId: 'second', locationKey: 'site', intent: 'complete' })
  ]);
});

it('resets a test bar behind earlier work and completes it after its own minutes as head', async () => {
  const previous = bar('previous', 1, { isCompleted: true });
  const next = bar('next', 3);
  items = [previous, next];
  const target = mountedTest({ minutes: 5, updatedAt: date(0), mountedAt: date(0), countingStartedAt: null });
  mountedTests = [target];
  await tick(date(1));
  expect(target.countingStartedAt).toEqual(date(1));

  // A reorder after the timing pass must still stop completion under the board lock.
  mocks.lockState.mockImplementationOnce(async () => { previous.isCompleted = false; return { id: 'board', processStates: { cutting: { seibanOrder: ['S'], uncheckedFseibans: [] } } }; });
  await tick(date(6));
  expect(target.completedAt).toBeNull();
  await tick(date(7));
  expect(target.countingStartedAt).toBeNull();

  previous.isCompleted = true;
  await tick(date(8));
  mounts = [mount(next)];
  await tick(date(12));
  expect(target.completedAt).toBeNull();
  expect(mounts[0]!.countingStartedAt).toBeNull();
  await tick(date(13));
  expect(target).toMatchObject({ completedAt: date(13), version: 2, mountedAt: null, countingStartedAt: null, palletNo: null });
  expect(mounts[0]!.countingStartedAt).toEqual(date(13));
});

it('starts a new head right after a write but leaves stopping to the scheduler', async () => {
  const [previous, first] = items = [bar('previous', 1), bar('first', 3)];
  mounts = [mount(previous!, { countingStartedAt: date(1) }), mount(first!)];
  await alignPlanningBoardMountTiming('site');
  expect(mounts.map((mark) => mark.countingStartedAt)).toEqual([date(1), null]);
  previous!.isCompleted = true;
  await alignPlanningBoardMountTiming('site');
  expect(mounts.map((mark) => mark.countingStartedAt)).toEqual([date(1), expect.any(Date)]);
  expect(first!.isCompleted).toBe(false);
  await tick(date(2));
  expect(mounts.map((mark) => mark.countingStartedAt)).toEqual([null, expect.any(Date)]);
});

it('aligns only sites with active mounts or active test mounts and continues after a site fails', async () => {
  const first = bar('first', 1);
  items = [first];
  mounts = [
    mount(first, { siteKey: 'row-only' }),
    mount(first, { siteKey: 'inactive', mountedAt: null }),
    mount(first, { siteKey: null })
  ];
  mountedTests = [
    mountedTest({ siteKey: 'row-only', mountedAt: date(0) }),
    mountedTest({ siteKey: 'test-only', mountedAt: date(0) }),
    mountedTest({ siteKey: 'completed', mountedAt: date(0), completedAt: date(1) }),
    mountedTest({ siteKey: 'deleted', mountedAt: date(0), deletedAt: date(1) })
  ];
  const error = new Error('site unavailable');
  mocks.project.mockRejectedValueOnce(error);

  await alignPlanningBoardMountTimingForActiveSites();

  expect(mocks.findMany).toHaveBeenNthCalledWith(1, {
    where: { mountedAt: { not: null }, siteKey: { not: null } }, select: { siteKey: true }, distinct: ['siteKey']
  });
  expect(mocks.testTable.findMany).toHaveBeenNthCalledWith(1, {
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, mountedAt: { not: null }, deletedAt: null, completedAt: null },
    select: { siteKey: true }, distinct: ['siteKey']
  });
  expect(mocks.findMany.mock.calls.slice(1).filter(([{ where }]) => !where.resourceCd).map(([{ where }]) => where.siteKey)).toEqual(['row-only', 'test-only']);
  expect(mocks.project).toHaveBeenCalledTimes(2);
  expect(mocks.warn).toHaveBeenCalledExactlyOnceWith({ err: error, siteKey: 'row-only' }, expect.any(String));
  expect(mocks.row).not.toHaveBeenCalled();
});

it('warns and resolves if active-site discovery fails', async () => {
  const error = new Error('discovery unavailable');
  mocks.findMany.mockRejectedValueOnce(error);
  await expect(alignPlanningBoardMountTimingForActiveSites()).resolves.toBeUndefined();
  expect(mocks.warn).toHaveBeenCalledExactlyOnceWith({ err: error }, 'Planning board mount site discovery failed');
  expect(mocks.project).not.toHaveBeenCalled();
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
