import { beforeEach, expect, expectTypeOf, it, vi } from 'vitest';
import type { LeaderboardGenerationParts } from '../leaderboard/leaderboard-shell-snapshot-generation.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { readSessakuPieceSets } from '../sessaku-pieces/piece-key.js';
import { resolveSeibanMachineDisplayNamesBatched } from '../seiban-machine-display-names.service.js';
import { readPlanningSource } from './planning-source.js';
import { canReuseRows, clearPlanningSourcesForTests, effects, preparePlanningSource } from './planning-source-cache.js';

vi.mock('../policies/resource-category-policy.service.js', () => ({ getResourceCategoryPolicy: vi.fn() }));
vi.mock('../../../lib/prisma.js', () => ({ prisma: { $queryRaw: async () => [] } }));
vi.mock('./planning-source.js', () => ({ readPlanningSource: vi.fn() }));
vi.mock('../sessaku-pieces/piece-key.js', () => ({ readSessakuPieceSets: vi.fn(async () => new Map()) }));
vi.mock('../seiban-machine-display-names.service.js', () => ({
  resolveSeibanMachineDisplayNamesBatched: vi.fn(async (order: string[]) => ({
    machineNames: Object.fromEntries(order.map(f => [f, 'machine-' + f]))
  }))
}));

type Request = Parameters<typeof preparePlanningSource>[0];
const generation = { leaderboardGeneration: '{"rowsRevision":"1"}', pieceSetFingerprint: 'a' } as Request['generation'];
const prepare = (readOrder: number, params: Partial<Request> = {}) =>
  preparePlanningSource({ snapshot: '1:1:', siteKey: 'A', category: 'grinding', order: ['B', 'A'], selected: ['B', 'A'], generation, readOrder, ...params });

beforeEach(() => {
  clearPlanningSourcesForTests();
  vi.clearAllMocks();
  vi.mocked(getResourceCategoryPolicy).mockResolvedValue({ grindingResourceCds: ['2', '1'], cuttingExcludedResourceCds: ['A', 'B'] });
  vi.mocked(readPlanningSource).mockImplementation(async ({ fseibans, registeredFseibans }) => ({
    generationToken: generation.leaderboardGeneration, baseWhere: {} as never,
    rows: [...fseibans].sort().map(id => ({ id, rowData: { FSEIBAN: id }, updatedAt: null })),
    details: new Map(), pieceSets: new Map(),
    progressRows: [...fseibans].sort().map(id => ({ rowId: id, fseiban: id, productNo: id, fhincd: id, isCompleted: false })),
    plantRegisteredFseibans: [...registeredFseibans ?? fseibans]
  }));
});

it('covers exactly the components of both serialized objects', () => {
  type Keys = Exclude<keyof Request['generation'], 'leaderboardGeneration'> | keyof LeaderboardGenerationParts;
  expectTypeOf<keyof typeof effects>().toEqualTypeOf<Keys>();
  expect(effects.fkojunstStatusMailRowsRevision).toBe('projection');
  expect(effects.rowPresenceKey).toBe('full');
  for (const [key, effect] of Object.entries(effects)) {
    expect(canReuseRows(generation, { ...generation, [key]: 2 })).toBe(['projection', 'individual'].includes(effect));
  }
});

it('rejects unknown changes, removals and malformed tokens', () => {
  const future = { ...generation, newKey: 1 };
  expect(canReuseRows(generation, future)).toBe(false);
  expect(canReuseRows(future, generation)).toBe(false);
  for (const leaderboardGeneration of ['bad', '{"rowsRevision":"1","unknown":1}', '{"rowsRevision":"2"}']) {
    expect(canReuseRows(generation, { ...generation, leaderboardGeneration })).toBe(false);
  }
});

it('discards an unconfirmed build and ignores a late older completion', async () => {
  await prepare(1);
  const [old, latest] = await Promise.all([
    prepare(2), prepare(3, { generation: { ...generation, rowPresenceKey: 'next' } })
  ]);
  latest.retain();
  old.retain();
  await prepare(4, { generation: { ...generation, rowPresenceKey: 'next', overrideCount: 1 } });
  expect(readPlanningSource).toHaveBeenCalledTimes(3);
});

it('shares selected subsets and reads only additions, hiding removed rows without mutating the old source', async () => {
  const original = await prepare(1);
  original.retain();
  const subset = await prepare(2, { selected: ['A'] });
  subset.retain();
  expect(subset.source.progressRows.map(r => r.rowId)).toEqual(['A']);
  expect(subset.names).toEqual({ B: 'machine-B', A: 'machine-A' });
  const order = ['C', 'B'];
  const client = { $queryRaw: async () => [] } as unknown as NonNullable<Request['client']>;
  const changed = await prepare(3, { order, selected: order, client });
  changed.retain();
  expect(readPlanningSource).toHaveBeenCalledTimes(2);
  expect(readPlanningSource).toHaveBeenLastCalledWith(expect.objectContaining({ fseibans: ['C'] }));
  expect(resolveSeibanMachineDisplayNamesBatched).toHaveBeenLastCalledWith(['C'], client);
  expect(changed.source.rows.map(r => r.id)).toEqual(['B', 'C']);
  expect(changed.source.plantRegisteredFseibans).toEqual(order);
  expect(original.source.rows.map(r => r.id)).toEqual(['A', 'B']);
  await prepare(4);
  expect(readPlanningSource).toHaveBeenCalledTimes(2);
});

it('refreshes only pieces on a piece version change', async () => {
  (await prepare(1)).retain();
  await prepare(2, { generation: { ...generation, pieceSetFingerprint: 'b' } });
  expect(readSessakuPieceSets).toHaveBeenCalledTimes(2);
  expect(readPlanningSource).toHaveBeenCalledTimes(1);
  expect(resolveSeibanMachineDisplayNamesBatched).toHaveBeenCalledTimes(1);
});

it('evicts the oldest key after six distinct combinations', async () => {
  for (let i = 0; i < 7; i++) {
    vi.mocked(getResourceCategoryPolicy).mockResolvedValueOnce({ grindingResourceCds: [String(i)], cuttingExcludedResourceCds: [] });
    (await prepare(i)).retain();
  }
  vi.mocked(getResourceCategoryPolicy).mockResolvedValueOnce({ grindingResourceCds: ['0'], cuttingExcludedResourceCds: [] });
  await prepare(8, { siteKey: '0' });
  expect(readPlanningSource).toHaveBeenCalledTimes(8);
});

it('shares reordered policies across sites but separates both policy fields, category and plant', async () => {
  (await prepare(1)).retain();
  const policy = { grindingResourceCds: ['1', '2'], cuttingExcludedResourceCds: ['B', 'A'] };
  vi.mocked(getResourceCategoryPolicy).mockResolvedValue(policy);
  (await prepare(2, { siteKey: 'B', generation: { ...generation, boardVersion: 2, overrideCount: 4 } })).retain();
  expect(readPlanningSource).toHaveBeenCalledOnce();
  await prepare(3, { siteKey: 'B', includeLoad: true });
  await prepare(4, { category: 'cutting' });
  await prepare(5, { plant: 'sendai' });
  vi.mocked(getResourceCategoryPolicy).mockResolvedValueOnce({ ...policy, grindingResourceCds: [] });
  await prepare(6);
  const other = { ...policy, cuttingExcludedResourceCds: [] };
  vi.mocked(getResourceCategoryPolicy).mockResolvedValueOnce(other);
  await prepare(7);
  expect(getResourceCategoryPolicy).toHaveBeenCalledTimes(7);
  expect(readPlanningSource).toHaveBeenCalledTimes(5);
  expect(vi.mocked(readPlanningSource).mock.calls.at(-1)?.[0].policy).toBe(other);
});

it('keeps the larger site after a smaller site adds a seiban', async () => {
  (await prepare(1)).retain();
  (await prepare(2, { order: ['A'], selected: ['A'] })).retain();
  await prepare(3);
  expect(readPlanningSource).toHaveBeenCalledOnce();
  const small = await prepare(4, { siteKey: 'B', order: ['C'], selected: ['C'] });
  small.retain();
  expect(small.names).toEqual({ C: 'machine-C' });
  const next = await prepare(5);
  expect(readPlanningSource).toHaveBeenCalledTimes(2);
  expect(next.source.rows.map(row => row.id)).toEqual(['A', 'B']);
});

it('expires twelve hours from the original full read despite reuse and additions', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
  try {
    (await prepare(1)).retain();
    clock.mockReturnValue(120_000);
    (await prepare(2)).retain();
    const order = ['A', 'B', 'C'];
    clock.mockReturnValue(240_000);
    (await prepare(3, { order, selected: order })).retain();
    clock.mockReturnValue(43_199_999);
    (await prepare(4)).retain();
    expect(readPlanningSource).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(43_200_000);
    await prepare(5, { order, selected: order });
    expect(readPlanningSource).toHaveBeenLastCalledWith(expect.objectContaining({ fseibans: order }));
  } finally {
    clock.mockRestore();
  }
});

it('reads a narrow selection without retaining it and still resolves all registrations', async () => {
  const order = ['C', 'B', 'A'];
  const result = await prepare(1, { order, selected: ['A'] });
  result.retain();
  expect(readPlanningSource).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ fseibans: ['A'], registeredFseibans: order }));
  expect(result.source.plantRegisteredFseibans).toEqual(order);
  expect(result.names).toEqual({ C: 'machine-C', B: 'machine-B', A: 'machine-A' });
  await prepare(2, { order, selected: order });
  expect(readPlanningSource).toHaveBeenLastCalledWith(expect.objectContaining({ fseibans: order }));
});

it('shares an unadopted full read and adds only missing seibans', async () => {
  const order = ['B', 'C'];
  const [, second] = await Promise.all([prepare(1), prepare(2, { siteKey: 'B', order, selected: order })]);
  expect(vi.mocked(readPlanningSource).mock.calls.map(([p]) => p.fseibans)).toEqual([['B', 'A'], ['C']]);
  expect(second.source.rows.map(row => row.id)).toEqual(order);
});

it('performs one full read for two concurrent requests', async () => {
  const [first, second] = await Promise.all([prepare(1), prepare(2)]);
  expect(readPlanningSource).toHaveBeenCalledOnce();
  expect(second.source).toEqual(first.source);
});

it('reads independently when the concurrent full read fails', async () => {
  vi.mocked(readPlanningSource).mockRejectedValueOnce(new Error('failed'));
  const [first, second] = await Promise.allSettled([prepare(1), prepare(2)]);
  expect(first.status).toBe('rejected');
  expect(second.status).toBe('fulfilled');
  expect(readPlanningSource).toHaveBeenCalledTimes(2);
});

it('keeps the newer concurrent addition and recovers the other on demand', async () => {
  (await prepare(1)).retain();
  const add = (n: number, siteKey: string) => {
    const order = ['A', siteKey];
    return prepare(n, { siteKey, order, selected: order });
  };
  const [old, latest] = await Promise.all([add(2, 'C'), add(3, 'D')]);
  latest.retain();
  old.retain();
  await add(4, 'D');
  expect(readPlanningSource).toHaveBeenCalledTimes(3);
  const recovered = await add(5, 'C');
  expect(readPlanningSource).toHaveBeenLastCalledWith(expect.objectContaining({ fseibans: ['C'] }));
  expect(recovered.source.progressRows.map(row => row.rowId)).toEqual(['A', 'C']);
});

it('requires the record for each changed table, including each exact fingerprint sum', () => {
  const before = { ...generation, rowEditFingerprint: '[9007199254740992, 0, null, null]' };
  const after = { ...generation, rowEditFingerprint: '[9007199254740993, 1, null, null]' };
  const tables = new Set(['ProductionScheduleRowNote']);
  expect(canReuseRows(before, after, tables)).toBe(false);
  tables.add('ProductionScheduleProgress');
  expect(canReuseRows(before, after, tables)).toBe(true);
});

it('uses the full result and warns when the twelve-hour audit finds stale rows', async () => {
  const { logger } = await import('../../../lib/logger.js');
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
  try {
    (await prepare(1)).retain();
    clock.mockReturnValue(43_200_000);
    const read = vi.mocked(readPlanningSource).getMockImplementation()!;
    vi.mocked(readPlanningSource).mockImplementationOnce(async p => ({ ...await read(p), rows: [] }));
    const full = await prepare(2);
    expect(full.source.rows).toEqual([]);
    expect(warn).toHaveBeenCalledWith({ tables: [], seibanCount: 2 }, expect.any(String));
  } finally {
    warn.mockRestore();
    clock.mockRestore();
  }
});

it('counts distinct targets after exclusions and rejects all markers and over 400', async () => {
  const { collectDelta } = await import('./planning-source-delta.js');
  const row = { source: 'ProductionScheduleRowSeen', previousSeenAt: new Date('2026-12-23T15:00Z'), fseiban: 'skip' };
  const rows = Array.from({ length: 400 }, (_, i) => ({ ...row, fseiban: String(i), previousSeenAt: null }));
  expect(collectDelta([...rows, row], '2026-12-24')?.changed.size).toBe(400);
  expect(collectDelta([...rows, row], '2026-12-25')).toBeUndefined();
  expect(collectDelta([{ ...row, fseiban: '' }], 'none')).toBeUndefined();
});

it('filters save sources in SQL and counts only explicitly requested ones in the delta', async () => {
  const { readSourceDelta } = await import('./planning-source-delta.js');
  const tables = [
    'ProductionScheduleGrindingPlanningBoardOverride', 'ProductionScheduleSessakuPieceSet',
    'ProductionScheduleSessakuPiece', 'ProductionScheduleSessakuPieceOpCompletion',
    'ProductionScheduleSessakuPieceOpSplit', 'ProductionScheduleOrderAssignment'
  ];
  const rows = tables.map((source, i) => ({ source, fseiban: String(i), previousSeenAt: null }));
  const query = vi.fn(async () => rows);
  const client = { $queryRaw: query } as unknown as Parameters<typeof readSourceDelta>[0];
  const read = (selected?: string[]) => readSourceDelta(client, '1:1:', 'none', { tables: selected });
  expect((await read())?.changed.size).toBe(0);
  expect(query.mock.calls[0]).toContainEqual(expect.objectContaining({
    sql: expect.stringContaining('source <> ALL'), values: [expect.arrayContaining(tables)]
  }));
  expect((await read(['CsvDashboardRow']))?.changed.size).toBe(0);
  expect((await read(tables))?.tables).toEqual(new Set(tables));
  expect(query.mock.calls[2]).toContainEqual(expect.objectContaining({
    sql: expect.stringContaining('source = ANY'), values: [tables]
  }));
  rows.push({ source: tables[0]!, fseiban: '', previousSeenAt: null });
  expect((await read())?.changed.size).toBe(0);
  expect(await read([tables[0]!])).toBeUndefined();
  rows.push({ source: '', fseiban: '', previousSeenAt: null });
  expect(await read()).toBeUndefined();
  expect(await read([])).toBeUndefined();
});

it.each(['all', 'grinding'] as const)('shares only equal source objects with %s loaded first', async first => {
  const second = first === 'all' ? 'grinding' : 'all';
  const read = vi.mocked(readPlanningSource).getMockImplementation()!;
  vi.mocked(readPlanningSource).mockImplementation(async params => {
    const source = await read(params);
    for (const row of source.rows) {
      const changed = params.category === second && row.id === 'B';
      const updatedAt = new Date(changed ? 2 : 1);
      row.updatedAt = updatedAt;
      source.details.set(row.id, { updatedAt, rowNotes: [], orderSupplements: [],
        productionScheduleProgress: null, productionScheduleExternalCompletion: null });
      if (changed) source.progressRows.find(p => p.rowId === row.id)!.isCompleted = true;
    }
    return source;
  });
  const original = await prepare(1, { category: first });
  original.retain();
  const next = await prepare(2, { category: second });
  next.retain();
  const a = original.source;
  const b = next.source;
  expect(b.rows[0]).toBe(a.rows[0]);
  expect(b.details.get('A')).toBe(a.details.get('A'));
  expect(b.progressRows[0]).toBe(a.progressRows[0]);
  expect(b.rows[1]).not.toBe(a.rows[1]);
  expect(b.rows[1]?.updatedAt).toEqual(new Date(2));
  expect(b.details.get('B')?.updatedAt).toEqual(new Date(2));
  expect(b.progressRows[1]?.isCompleted).toBe(true);
  const client = { $queryRaw: async () => [{ source: 'CsvDashboardRow', fseiban: 'B', previousSeenAt: null }] } as unknown as Request['client'];
  const refreshed = await prepare(3, { category: second, client });
  expect(readPlanningSource).toHaveBeenCalledTimes(3);
  expect(readPlanningSource).toHaveBeenLastCalledWith(expect.objectContaining({ fseibans: ['B'] }));
  expect(refreshed.source.rows[0]).toBe(a.rows[0]);
  expect(refreshed.source.details.get('A')).toBe(a.details.get('A'));
  expect(refreshed.source.progressRows[0]).toBe(a.progressRows[0]);
  expect(refreshed.source.rows[1]).not.toBe(b.rows[1]);
});

it.each([
  ['2026-12-27', '2026-12-26'], ['none', '2026-12-27'], ['2026-12-27', 'none']
])('reads all board rows when presence goes from %s to %s', async (before, after) => {
  (await prepare(1, { generation: { ...generation, rowPresenceKey: before } })).retain();
  vi.mocked(readPlanningSource).mockClear();
  await prepare(2, { generation: { ...generation, rowPresenceKey: after } });
  expect(readPlanningSource).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ scopedWinners: false }));
});

it.each([
  ['2026-12-27', '2', true],
  ['2026-12-27', '3', false],
  ['2026-12-26', '2', false],
  ['2026-12-27', '2x', false]
] as const)('checks board reads on %s with unlogged revision %s', async (rowPresenceKey, rowsRevision, scoped) => {
  (await prepare(1, { generation: { ...generation, rowPresenceKey: '2026-12-26' } })).retain();
  const query = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{ fseiban: 'A' }]);
  const client = { $queryRaw: query } as unknown as Request['client'];
  vi.mocked(readPlanningSource).mockClear();
  await prepare(2, { client, generation: { ...generation, rowPresenceKey, leaderboardGeneration: JSON.stringify({ rowsRevision }) } });
  expect(readPlanningSource).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    scopedWinners: scoped, fseibans: scoped ? ['A'] : ['B', 'A']
  }));
});

it.each([400, 401])('counts %i registered seibans across logged and dropped rows', async count => {
  const order = Array.from({ length: 401 }, (_, i) => String(i));
  const logged = order.slice(0, count - 1).map(fseiban => ({ source: 'CsvDashboardRow', fseiban, previousSeenAt: null }));
  const query = vi.fn().mockResolvedValueOnce(logged).mockResolvedValueOnce([
    { fseiban: '0' }, { fseiban: '400' }, { fseiban: 'outside' }
  ]);
  const client = { $queryRaw: query } as unknown as Request['client'];
  const read = (readOrder: number, rowPresenceKey: string) =>
    prepare(readOrder, { order, selected: order, client, generation: { ...generation, rowPresenceKey } });
  (await read(1, '2026-12-26')).retain();
  vi.mocked(readPlanningSource).mockClear();
  await read(2, '2026-12-27');
  expect(readPlanningSource).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ scopedWinners: count === 400 }));
  expect(vi.mocked(readPlanningSource).mock.calls[0]![0].fseibans).toHaveLength(count);
});

it('keeps table evidence and full markers when filtering unregistered seibans', async () => {
  const { collectDelta } = await import('./planning-source-delta.js');
  const options = { registered: new Set(['A']) };
  const row = { source: 'CsvDashboardRow', fseiban: 'B', previousSeenAt: null };
  expect(collectDelta([row], 'none', options)).toEqual({ tables: new Set([row.source]), changed: new Set() });
  expect(collectDelta([{ ...row, fseiban: '' }], 'none', options)).toBeUndefined();
  expect(collectDelta([{ ...row, source: '', fseiban: '' }], 'none', options)).toBeUndefined();
});
