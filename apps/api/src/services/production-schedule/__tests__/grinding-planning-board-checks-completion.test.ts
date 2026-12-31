import { alternateOrderUnchanged, boardTarget, reorderAlternatePartKeys } from '@raspi-system/shared-types';
import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  cutting: { seibanOrder: [] as string[], uncheckedFseibans: [] as string[], alternatePartKeys: [] as string[] },
  upsert: vi.fn(),
  state: { id: 'board', version: 0, seibanOrder: ['A', 'B', 'C', 'D', 'E', 'F'], uncheckedFseibans: null as string[] | null },
  rows: [] as { id: string; rowData: Record<string, string> }[],
  details: new Map(),
  update: vi.fn(), transaction: vi.fn(), readWinners: vi.fn(), readOpen: vi.fn(),
  minutes: vi.fn().mockResolvedValue([]), missing: vi.fn().mockResolvedValue([])
}));
vi.mock('../missing-standard-hours-process.js', async (original) => ({
  ...await original<typeof import('../missing-standard-hours-process.js')>(), readMissingStandardHoursBoardRows: mocks.missing
}));
vi.mock('../../../lib/prisma.js', () => {
  const client = {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(async () => [{ siteKey: 'site', ...structuredClone(mocks.state) }]),
    productionScheduleGrindingPlanningBoardState: {
      findUnique: vi.fn(async () => structuredClone(mocks.state)),
      update: mocks.update
    },
    productionScheduleGrindingPlanningBoardProcessState: {
      findMany: vi.fn(async () => [
        { siteKey: 'site', process: 'grinding', ...structuredClone(mocks.state) },
        { siteKey: 'site', process: 'cutting', ...structuredClone(mocks.cutting) }
      ]),
      upsert: mocks.upsert
    },
    productionScheduleDScheduleMinutes: { findMany: mocks.minutes }
  };
  return { prisma: { ...client, $transaction: (...args: unknown[]) => mocks.transaction(...args, client) } };
});
vi.mock('../grinding-planning-board/source.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../grinding-planning-board/source.js')>(),
  readWinnerRowsByFseibans: mocks.readWinners,
  readFseibansWithOpenRow: mocks.readOpen,
  readRowDetails: vi.fn(async () => mocks.details)
}));
vi.mock('../sessaku-pieces/piece-key.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../sessaku-pieces/piece-key.js')>(),
  readSessakuPieceSets: vi.fn(async () => new Map())
}));
vi.mock('../policies/resource-category-policy.service.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../policies/resource-category-policy.service.js')>(),
  getResourceCategoryPolicy: vi.fn(async () => ({ grindingResourceCds: ['305'], cuttingExcludedResourceCds: ['999'] }))
}));

import { prisma } from '../../../lib/prisma.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { pruneCompletedGrindingPlanningBoardSeibans, readMachiningCompletionBySeiban } from '../grinding-planning-board/completion.js';
import { boardRevision } from '../grinding-planning-board/state.js';
import { updateGrindingPlanningBoardSeibanChecks, updateGrindingPlanningBoardSeibanOrder } from '../grinding-planning-board/write.js';

function revisionOfBoard() {
  const grinding = { seibanOrder: mocks.state.seibanOrder, uncheckedFseibans: mocks.state.uncheckedFseibans ?? [], alternatePartKeys: [] };
  return boardRevision({ ...mocks.state, siteKey: 'site', ...grinding, processStates: { grinding, cutting: mocks.cutting } });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state = { id: 'board', version: 0, seibanOrder: ['A', 'B', 'C', 'D', 'E', 'F'], uncheckedFseibans: null };
  mocks.cutting = { seibanOrder: [], uncheckedFseibans: [], alternatePartKeys: [] };
  mocks.upsert.mockImplementation(async ({ where, update }) => {
    Object.assign(where.csvDashboardId_siteKey_process.process === 'grinding' ? mocks.state : mocks.cutting, update);
  });
  mocks.rows = []; mocks.details = new Map(); mocks.missing.mockResolvedValue([]);
  mocks.minutes.mockResolvedValue([]);
  mocks.readWinners.mockImplementation(async () => mocks.rows);
  mocks.readOpen.mockImplementation(async () => new Set());
  mocks.transaction.mockImplementation(async (fn, _options, client) => fn(client));
  mocks.update.mockImplementation(async ({ data }) => {
    mocks.state = { ...mocks.state, ...data, version: mocks.state.version + 1 };
    return structuredClone(mocks.state);
  });
});

describe('board check persistence', () => {
  const first = JSON.stringify(['A', 'X', '1', '021']);
  const second = JSON.stringify(['A', 'Y', '1', '021']);
  const hidden = JSON.stringify(['A', 'Z', '1', '099']);
  const other = JSON.stringify(['B', 'X', '1', '021']);
  const removed = JSON.stringify(['OLD', 'X', '1', '021']);
  const missing = JSON.stringify(['A', 'N', '1', '021']);
  const original = [first, hidden, removed, other, second];
  const requested = [removed, second, missing, second, first];
  const reordered = [second, hidden, removed, other, first];

  it('replaces only submitted checked slots and tolerates duplicates and replay', () => {
    const apply = (keys: string[]) => reorderAlternatePartKeys(keys, requested, ['A', 'B']);
    expect(apply([...original])).toEqual(reordered);
    expect(apply([...reordered])).toEqual(reordered);
  });

  it('saves alternate order without changing visibility or unrelated slots, and is a no-op when repeated', async () => {
    Object.assign(mocks.state, { alternatePartKeys: original, uncheckedFseibans: ['B'] });
    const save = () => updateGrindingPlanningBoardSeibanChecks({
      siteKey: 'site', process: 'grinding' as const, sourceRevision: revisionOfBoard(), uncheckedFseibans: [],
      alternateOrder: { keys: requested }
    });
    expect(await save()).toMatchObject({ alternatePartKeys: reordered, uncheckedFseibans: ['B'] });
    expect(mocks.state).toMatchObject({ version: 1, alternatePartKeys: reordered });
    await save();
    expect(mocks.state.version).toBe(1);
    expect(mocks.update).toHaveBeenCalledTimes(1);
  });

  it('rejects an order built on a part order another terminal has since changed', async () => {
    Object.assign(mocks.state, { alternatePartKeys: [second, hidden, first], uncheckedFseibans: [] });
    await expect(updateGrindingPlanningBoardSeibanChecks({
      siteKey: 'site', process: 'grinding' as const, sourceRevision: revisionOfBoard(), uncheckedFseibans: [],
      alternateOrder: { keys: [second, first], expectedKeys: [first, second] }
    })).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(alternateOrderUnchanged([second, hidden, first], [second, missing, first])).toBe(true);
  });

  it('merges alternate checks by lane under the board revision without materializing legacy green checks', async () => {
    const first = JSON.stringify(['A', 'P', '1', '021']);
    const second = JSON.stringify(['A', 'P', '1', '099']);
    const initial = revisionOfBoard();
    const change = (keys: string[], checked: boolean, sourceRevision = revisionOfBoard()) =>
      updateGrindingPlanningBoardSeibanChecks({ siteKey: 'site', process: 'grinding' as const, sourceRevision, uncheckedFseibans: ['B'],
        alternateChange: { keys, checked } });
    mocks.minutes.mockResolvedValue([{ fseiban: 'C', assigneesKnown: true, assignees: ['組立課'] }]);
    const saved = await change([first, first, JSON.stringify(['absent', 'P', '', '021'])], true);
    expect(saved).toMatchObject({ alternatePartKeys: [first], uncheckedFseibans: ['C'] });
    expect(mocks.state.uncheckedFseibans).toBeNull();
    expect(mocks.state.version).toBe(1);
    await expect(change([second], true, initial)).rejects.toMatchObject({ statusCode: 409 });
    await change([first], true);
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(await change([second], true)).toMatchObject({ alternatePartKeys: [first, second] });
    expect(await change([first], false)).toMatchObject({ alternatePartKeys: [second] });
    const green = await updateGrindingPlanningBoardSeibanChecks({
      siteKey: 'site', process: 'grinding' as const, sourceRevision: revisionOfBoard(), uncheckedFseibans: ['B']
    });
    expect(green).toMatchObject({ alternatePartKeys: [second], uncheckedFseibans: ['B'] });
    const removed = await updateGrindingPlanningBoardSeibanOrder({ siteKey: 'site', process: 'grinding' as const, sourceRevision: green.sourceRevision, fseibans: ['B'] });
    expect(removed.alternatePartKeys).toEqual([]);
    expect(mocks.state).toMatchObject({ alternatePartKeys: [], uncheckedFseibans: ['B'] });
  });

  it('drops malformed stored alternate keys when retaining registered parts', async () => {
    const valid = JSON.stringify(['A', 'P', '', '021']);
    Object.assign(mocks.state, { alternatePartKeys: [null, 3, '{', 'null', '{}', '["A"]', '["A","P",1,"021"]', valid] });
    const saved = await updateGrindingPlanningBoardSeibanOrder({
      siteKey: 'site', process: 'grinding' as const, sourceRevision: revisionOfBoard(), fseibans: ['A']
    });
    expect(saved.alternatePartKeys).toEqual([valid]);
    expect(mocks.state).toMatchObject({ alternatePartKeys: [valid] });
  });

  it('saves a normalized board-scoped set, prunes absent seibans and keeps order unchanged', async () => {
    const order = [...mocks.state.seibanOrder];
    const revision = revisionOfBoard();
    const result = await updateGrindingPlanningBoardSeibanChecks({ siteKey: 'site', process: 'grinding' as const, sourceRevision: revision, uncheckedFseibans: [' B ', 'B', 'absent'] });
    expect(result.uncheckedFseibans).toEqual(['B']);
    expect(mocks.state.seibanOrder).toEqual(order);
    expect(mocks.upsert.mock.calls[0][0].update).toMatchObject({ uncheckedFseibans: ['B'] });
    expect(mocks.update.mock.calls[0][0].data).toEqual({ version: { increment: 1 } });
    expect(result.sourceRevision).not.toBe(revision);
    await expect(updateGrindingPlanningBoardSeibanChecks({ siteKey: 'site', process: 'grinding' as const, sourceRevision: revision, uncheckedFseibans: [] })).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.update).toHaveBeenCalledTimes(1);
  });
  it('materializes the first explicit empty save and is idempotent thereafter', async () => {
    for (let i = 0; i < 2; i++) await updateGrindingPlanningBoardSeibanChecks({ siteKey: 'site', process: 'grinding' as const, sourceRevision: revisionOfBoard(), uncheckedFseibans: [] });
    expect(mocks.state.uncheckedFseibans).toEqual([]);
    expect(mocks.update).toHaveBeenCalledTimes(1);
  });
  it('converts a serializable transaction conflict to 409', async () => {
    mocks.transaction.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('conflict', { code: 'P2034', clientVersion: '7' }));
    await expect(updateGrindingPlanningBoardSeibanChecks({ siteKey: 'site', process: 'grinding' as const, sourceRevision: revisionOfBoard(), uncheckedFseibans: [] })).rejects.toMatchObject({ statusCode: 409 });
  });
  it('manual addition is checked even on legacy boards and removal prunes checks', async () => {
    mocks.minutes.mockResolvedValue([{ fseiban: 'A', assigneesKnown: true, assignees: ['組立課'] }, { fseiban: 'NEW', assigneesKnown: true, assignees: ['組立課'] }]);
    mocks.rows = [{ id: 'new', rowData: { FSEIBAN: 'NEW' } }];
    await updateGrindingPlanningBoardSeibanOrder({ siteKey: 'site', process: 'grinding' as const, sourceRevision: revisionOfBoard(), fseibans: ['NEW', 'A'] });
    expect(mocks.state.uncheckedFseibans).toEqual(['A']);
    await updateGrindingPlanningBoardSeibanOrder({ siteKey: 'site', process: 'grinding' as const, sourceRevision: revisionOfBoard(), fseibans: ['NEW'] });
    expect(mocks.state.uncheckedFseibans).toEqual([]);
  });
  it('import defaults apply only to newly added seibans atomically with order', async () => {
    mocks.state.uncheckedFseibans = ['B'];
    mocks.rows = [{ id: 'new', rowData: { FSEIBAN: 'NEW' } }];
    await updateGrindingPlanningBoardSeibanOrder({ siteKey: 'site', process: 'grinding' as const, sourceRevision: revisionOfBoard(),
      fseibans: ['A', 'B', 'NEW'], newUncheckedFseibans: ['A', 'NEW'] });
    expect(mocks.state.uncheckedFseibans).toEqual(['B', 'NEW']);
    expect(mocks.update).toHaveBeenCalledTimes(1);
  });

  it.each([{ unchecked: ['A', 'B'] }, { unchecked: null }])(
    'rechecks A without reordering and preserves other unchecked seibans ($unchecked)', async ({ unchecked }) => {
      mocks.state.uncheckedFseibans = unchecked;
      mocks.minutes.mockResolvedValue([
        { fseiban: 'A', assigneesKnown: true, assignees: ['資材課', '機械課'] },
        { fseiban: 'B', assigneesKnown: true, assignees: ['資材課'] }
      ]);
      const input = { siteKey: 'site', process: 'grinding' as const, sourceRevision: revisionOfBoard(),
        fseibans: [...mocks.state.seibanOrder], recheckedFseibans: new Set(['A', 'ABSENT']) };
      const saveProgress = vi.fn().mockResolvedValue(undefined);
      const result = await updateGrindingPlanningBoardSeibanOrder(input, saveProgress);
      expect(saveProgress).toHaveBeenCalledExactlyOnceWith(mocks.transaction.mock.calls[0][2]);
      expect(result).toMatchObject({ seibanOrder: input.fseibans, uncheckedFseibans: ['B'] });
      expect(result.sourceRevision).not.toBe(input.sourceRevision);
      await expect(updateGrindingPlanningBoardSeibanOrder(input, saveProgress)).rejects.toMatchObject({ statusCode: 409 });
      expect(saveProgress).toHaveBeenCalledTimes(1);
      await expect(updateGrindingPlanningBoardSeibanOrder({ ...input, sourceRevision: result.sourceRevision })).resolves.toEqual(result);
      expect(mocks.update).toHaveBeenCalledTimes(1);
    });
});

function process(id: string, seiban: string, resource: string, manual: boolean, external = false, part = 'PART') {
  mocks.rows.push({ id, rowData: { FSEIBAN: seiban, FSIGENCD: resource, FHINCD: part, ProductNo: '1', FKOJUN: id, FSIGENSHOYORYO: '5' } });
  mocks.details.set(id, { rowNotes: [], orderSupplements: [], productionScheduleProgress: { isCompleted: manual }, productionScheduleExternalCompletion: { isExternallyCompleted: external } });
}

it('reports machining completion per seiban, keeping rows with missing details unfinished', async () => {
  process('1', 'A', '305', false, true);
  process('2', 'A', '581', false, false, 'SH-machine');
  process('3', 'B', '581', true);
  process('4', 'B', '305', true);
  mocks.details.delete('4');
  process('5', 'C', '999', false);
  process('6', 'D', '305', false, false, 'MH-machine');
  await expect(readMachiningCompletionBySeiban('site', ['A', 'B', 'C', 'D', 'E'])).resolves.toEqual(new Map([
    ['A', 'completed'], ['B', 'unfinished'], ['C', 'no-machining'], ['D', 'no-machining'], ['E', 'no-machining']
  ]));
});

describe('post-ingest completion pruning', () => {
  it('keeps registered seiban with active missing-hours marker even when donor is completed', async () => {
    process('200', 'A', '305', true);
    mocks.missing.mockResolvedValue([{ fsezono: '1', fkojun: '710', fkoteicd: '305',
      sourceUpdatedAt: new Date('2026-11-10'), rowData: mocks.rows[0].rowData, plannedQuantity: 1, plannedEndDate: null }]);
    await pruneCompletedGrindingPlanningBoardSeibans();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.state.seibanOrder).toContain('A');
  });
  it('removes only fully complete cutting/grinding parts and prunes their unchecked entries', async () => {
    mocks.state.uncheckedFseibans = ['A', 'B', 'C'];
    mocks.cutting = { seibanOrder: ['F', 'A', 'C'], uncheckedFseibans: ['A', 'F'], alternatePartKeys: [] };
    process('1', 'A', '305', true); process('2', 'A', '581', false, true);
    process('3', 'B', '305', true); process('4', 'B', '581', false);
    process('5', 'C', '999', true); // excluded resource only
    process('6', 'D', '', true); // no category items
    process('7', 'E', '305', true, false, 'MH-machine');
    // F has no rows at all.
    await pruneCompletedGrindingPlanningBoardSeibans();
    expect(mocks.state.seibanOrder).toEqual(['B', 'C', 'D', 'E', 'F']);
    expect(mocks.state.uncheckedFseibans).toEqual(['B', 'C']);
    expect(mocks.cutting).toMatchObject({ seibanOrder: ['F', 'C'], uncheckedFseibans: ['F'] });
    expect(mocks.state.version).toBe(1);
    expect(mocks.transaction.mock.calls[0][1]).toEqual({ isolationLevel: 'ReadCommitted' });
  });
  it('neither reads nor removes a seiban already returned as having an open row', async () => {
    process('1', 'A', '305', true); process('2', 'B', '305', true);
    mocks.readOpen.mockResolvedValue(new Set(['B']));
    mocks.readWinners.mockImplementation(async (_client, order: string[]) => mocks.rows.filter((row) => order.includes(row.rowData.FSEIBAN!)));
    await pruneCompletedGrindingPlanningBoardSeibans();
    expect(mocks.readWinners.mock.calls.map((call) => call[1])).toEqual([['A', 'C', 'D', 'E', 'F']]);
    expect(mocks.state.seibanOrder).toEqual(['B', 'C', 'D', 'E', 'F']);
  });
  it('keeps a seiban with another unfinished part or missing completion detail', async () => {
    process('1', 'A', '305', true); process('2', 'A', '305', false, false, 'OTHER');
    process('3', 'B', '305', true); process('4', 'B', '581', true);
    mocks.details.delete('4');
    await pruneCompletedGrindingPlanningBoardSeibans();
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it('retries serialization once against the current locked state and keeps seibans added after the snapshot', async () => {
    process('1', 'A', '305', true);
    mocks.transaction.mockImplementationOnce(async () => {
      mocks.state.seibanOrder = ['CONCURRENT', ...mocks.state.seibanOrder];
      mocks.state.uncheckedFseibans = ['CONCURRENT']; mocks.state.version++;
      throw new Prisma.PrismaClientKnownRequestError('conflict', { code: 'P2034', clientVersion: '7' });
    });
    await pruneCompletedGrindingPlanningBoardSeibans();
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
    expect(mocks.state.seibanOrder).toEqual(['CONCURRENT', 'B', 'C', 'D', 'E', 'F']);
    expect(mocks.state.uncheckedFseibans).toEqual(['CONCURRENT']);
    expect(mocks.readWinners).toHaveBeenCalledWith(expect.anything(), ['A', 'B', 'C', 'D', 'E', 'F']);
  });
  it('retains database null on boards with nothing to remove', async () => {
    await pruneCompletedGrindingPlanningBoardSeibans();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.state.uncheckedFseibans).toBeNull();
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(prisma.productionScheduleGrindingPlanningBoardProcessState.findMany).toHaveBeenCalledWith(expect.objectContaining({ select: { siteKey: true, seibanOrder: true } }));
  });
  it('continues with the next site when one site fails', async () => {
    vi.mocked(prisma.productionScheduleGrindingPlanningBoardProcessState.findMany).mockResolvedValueOnce([
      { siteKey: 'broken', seibanOrder: ['A'] }, { siteKey: 'site', seibanOrder: structuredClone(mocks.state.seibanOrder) }
    ] as never);
    process('1', 'A', '305', true);
    mocks.readWinners.mockRejectedValueOnce(new Error('boom'));
    await pruneCompletedGrindingPlanningBoardSeibans();
    expect(mocks.state.seibanOrder).toEqual(['B', 'C', 'D', 'E', 'F']);
    expect(mocks.readWinners.mock.calls.map((call) => call[1])).toEqual([['A'], ['A', 'B', 'C', 'D', 'E', 'F']]);
  });
  it('reads each seiban once per policy and prunes each site by its own snapshot', async () => {
    vi.mocked(prisma.productionScheduleGrindingPlanningBoardProcessState.findMany).mockResolvedValueOnce([
      { siteKey: 'one', seibanOrder: ['A', 'B'] }, { siteKey: 'two', seibanOrder: ['B', 'C'] }, { siteKey: 'other', seibanOrder: ['A', 'D'] }
    ] as never);
    vi.mocked(getResourceCategoryPolicy).mockImplementation(async (scope) => ({
      grindingResourceCds: ['305'], cuttingExcludedResourceCds: [(scope as { siteKey: string }).siteKey === 'other' ? '581' : '999'] }));
    process('1', 'A', '305', true); process('2', 'A', '581', false);
    process('3', 'B', '305', true); process('4', 'C', '305', true); process('5', 'D', '305', false);
    mocks.readWinners.mockImplementation(async (_client, order: string[]) => mocks.rows.filter((row) => order.includes(row.rowData.FSEIBAN!)));
    // Each site locks a board that has gained every seiban since the snapshot.
    const kept: string[][] = [];
    mocks.transaction.mockImplementation(async (fn, _options, client) => {
      mocks.state.seibanOrder = ['A', 'B', 'C', 'D'];
      await fn(client);
      kept.push(mocks.state.seibanOrder);
    });
    await pruneCompletedGrindingPlanningBoardSeibans();
    expect(mocks.readWinners.mock.calls.map((call) => call[1])).toEqual([['A', 'B'], ['C'], ['A', 'D']]);
    expect(kept).toEqual([['A', 'C', 'D'], ['A', 'D'], ['B', 'C', 'D']]);
  });
});

describe('alternate part rows', () => {
  const a = JSON.stringify(['A', 'X', '1', '021']);
  const a2 = JSON.stringify(['A', 'Y', '1', '021']);
  const b = JSON.stringify(['B', 'X', '1', '021']);
  const base = () => ({ siteKey: 'site', process: 'grinding' as const, sourceRevision: revisionOfBoard(), uncheckedFseibans: [] });
  const move = (key: string, host: string, keys: string[]) =>
    updateGrindingPlanningBoardSeibanChecks({ ...base(), alternateMove: { key, host, keys } });
  beforeEach(() => { Object.assign(mocks.state, { alternatePartKeys: [a, b], uncheckedFseibans: [] }); });

  it('moves a checked part under another seiban, naming it in the changed targets', async () => {
    const saved = await move(a, 'B', [b, a]);
    expect(saved).toMatchObject({ alternatePartKeys: [a, b], alternateRows: { B: [b, a] } });
    expect(mocks.state).toMatchObject({ version: 1, alternateRows: { B: [b, a] } });
    expect(vi.mocked(prisma.$executeRaw).mock.calls.flat()).toContainEqual([boardTarget('alternate', a, 'grinding')]);
    await move(a, 'B', [b, a]);
    expect(mocks.update).toHaveBeenCalledTimes(1);
  });

  it.each([{ key: a, host: 'absent' }, { key: a2, host: 'B' }])('rejects moving $key under $host', async ({ key, host }) => {
    await expect(move(key, host, [key])).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('returns an unchecked part to the end of its own seiban', async () => {
    Object.assign(mocks.state, { alternateRows: { A: [a2], B: [a, b] } });
    const saved = await updateGrindingPlanningBoardSeibanChecks({ ...base(), alternateChange: { keys: [a], checked: false } });
    expect(saved).toMatchObject({ alternatePartKeys: [b], alternateRows: { A: [a2, a], B: [b] } });
  });

  it('drops the rows of an unregistered seiban and returns its guests home', async () => {
    Object.assign(mocks.state, { alternateRows: { A: [b], B: [a] } });
    const saved = await updateGrindingPlanningBoardSeibanOrder({ ...base(), fseibans: ['B'] });
    expect(saved.alternateRows).toEqual({ B: [] });
    expect(mocks.state).toMatchObject({ alternateRows: { B: [] } });
  });

  it('does not write rows for a check change without any row order', async () => {
    await updateGrindingPlanningBoardSeibanChecks({ ...base(), alternateChange: { keys: [a2], checked: true } });
    expect(mocks.upsert.mock.calls[0][0].update).not.toHaveProperty('alternateRows');
  });

  it('keeps the rows of each process apart', async () => {
    mocks.cutting = { seibanOrder: ['A', 'B'], uncheckedFseibans: [], alternatePartKeys: [a] };
    await updateGrindingPlanningBoardSeibanChecks({ ...base(), process: 'cutting', alternateMove: { key: a, host: 'B', keys: [a] } });
    expect(mocks.cutting).toMatchObject({ alternateRows: { B: [a] } });
    expect(mocks.state).not.toHaveProperty('alternateRows');
  });
});
