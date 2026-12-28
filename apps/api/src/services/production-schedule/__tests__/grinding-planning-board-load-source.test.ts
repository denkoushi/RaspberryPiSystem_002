import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { readWithLoadSource } from '../grinding-planning-board/load-source-cache.js';
import { buildLoadSource, type LoadReplacement, type LoadSource } from '../grinding-planning-board/load-source.js';

const tx = vi.hoisted(() => ({ commit: vi.fn(), delta: vi.fn(() => [] as unknown[]), findMany: vi.fn(async () => [] as { id: string; fseiban: string; version: number }[]) }));
vi.mock('../grinding-planning-board/read-as-of.js', () => ({
  readAsOf: async (read: (client: unknown) => Promise<unknown>) => {
    const result = await read({
      $queryRaw: (sql: TemplateStringsArray) => sql[0]!.includes('SELECT pg_current_snapshot()')
        ? [{ snapshot: '100:100:' }] : tx.delta(),
      productionScheduleSessakuPieceSet: { findMany: tx.findMany } });
    tx.commit();
    return result;
  }
}));

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}
function source(n: number): LoadSource {
  return { groups: new Map(), totals: new Map(), byChild: new Map(), byParent: new Map(), bySeiban: new Map([[String(n), new Map()]]) };
}
const summarize = async (data: LoadSource) => {
  const summary = { load: [], unknownRequiredMinutesCount: Number([...data.bySeiban.keys()][0]) };
  return { all: summary, grinding: summary, cutting: summary };
};
const keyFor = (rowPresenceKey: string, pieceSetFingerprint: string, changes = '0') =>
  ({ rowPresenceKey, pieceSetFingerprint, changes, rows: {} });
const run = (key: string, build: (client: Prisma.TransactionClient) => Promise<LoadSource>, summary = key) =>
  readWithLoadSource((client, access) => access.get(keyFor(key, key), summary, false, () => build(client), summarize));

describe('load source sharing', () => {
  it('does not publish a delayed older build over a newer one', async () => {
    const entered = gate();
    const blocked = gate();
    const old = run('old', async () => { entered.release(); await blocked.wait; return source(1); });
    await entered.wait;
    expect((await run('new', async () => source(2)))?.all.unknownRequiredMinutesCount).toBe(2);
    blocked.release();
    expect((await old)?.all.unknownRequiredMinutesCount).toBe(1);
    const unexpected = vi.fn();
    expect((await run('new', unexpected, 'other-site'))?.all.unknownRequiredMinutesCount).toBe(2);
    expect(unexpected).not.toHaveBeenCalled();
  });

  it('shares a build started by the later request when the earlier one reaches get second', async () => {
    const started = gate();
    const ready = gate();
    const building = gate();
    const finish = gate();
    const build = vi.fn(async () => {
      building.release();
      await finish.wait;
      return source(4);
    });
    const earlier = readWithLoadSource(async (_, access) => {
      started.release();
      await ready.wait;
      return access.get(keyFor('same', 'same'), 'same', false, build, summarize);
    });
    await started.wait;
    const later = run('same', build);
    await building.wait;
    ready.release();
    finish.release();
    const [first, second] = await Promise.all([earlier, later]);
    expect(first?.all.unknownRequiredMinutesCount).toBe(4);
    expect(first).toBe(second);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it.each(['read', 'commit'])('retries in the waiting transaction after a failed %s', async failure => {
    const entered = gate();
    const blocked = gate();
    let owner!: Prisma.TransactionClient;
    const first = run(failure, async client => {
      owner = client;
      entered.release();
      await blocked.wait;
      if (failure === 'read') throw new Error('failed');
      tx.commit.mockImplementationOnce(() => { throw new Error('failed'); });
      return source(5);
    });
    await entered.wait;
    const build = vi.fn(async (client: Prisma.TransactionClient) => {
      expect(client).not.toBe(owner);
      return source(6);
    });
    const waiter = run(failure, build);
    await new Promise(resolve => setImmediate(resolve));
    expect(build).not.toHaveBeenCalled();
    blocked.release();
    await expect(first).rejects.toThrow('failed');
    expect((await waiter)?.all.unknownRequiredMinutesCount).toBe(6);
    expect(build).toHaveBeenCalledTimes(1);
  });
});

const piece = (fseiban: string, version = 1) => ({ id: 'set', fseiban, version });
const read = (base: string, pieceSetFingerprint: string, build: (change?: LoadReplacement) => Promise<LoadSource>, probe = false) =>
  readWithLoadSource((_, access) => access.get(keyFor(base, pieceSetFingerprint), 'site', probe, build, summarize));

it.each([false, true])('waits for a different fingerprint before building (commit fails: %s)', async fail => {
  const entered = gate();
  const blocked = gate();
  const base = 'wait-' + fail;
  tx.findMany.mockResolvedValueOnce([piece(' A ')]).mockResolvedValueOnce([piece('　B ')]);
  const first = read(base, '1', async () => {
    entered.release();
    await blocked.wait;
    if (fail) tx.commit.mockImplementationOnce(() => { throw new Error('commit'); });
    return source(1);
  });
  await entered.wait;
  const build = vi.fn(async () => source(2));
  const second = read(base, '2', build);
  await new Promise(resolve => setImmediate(resolve));
  expect(build).not.toHaveBeenCalled();
  blocked.release();
  if (fail) await expect(first).rejects.toThrow('commit');
  else await first;
  expect((await second)?.all.unknownRequiredMinutesCount).toBe(2);
  expect(build).toHaveBeenCalledWith(fail ? undefined : { source: source(1), seibans: new Set(['A', '　B']) });
});

it('patches an older snapshot from the newer entry without replacing it', async () => {
  const blocked = gate();
  const build = vi.fn(async () => source(1));
  const older = readWithLoadSource(async (_, access) => {
    await blocked.wait;
    return access.get(keyFor('reverse', 'old'), 'site', false, build, summarize);
  });
  tx.findMany.mockResolvedValueOnce([piece('X')]);
  const newer = await read('reverse', 'new', async () => source(2));
  blocked.release();
  expect((await older)?.all.unknownRequiredMinutesCount).toBe(1);
  expect(build).toHaveBeenCalledWith({ source: source(2), seibans: new Set(['X']) });
  expect(await read('reverse', 'new', build, true)).toBe(newer);
});

it('discards a patch on commit failure and keeps cache-only probes read-only', async () => {
  const old = await read('rollback', '1', async () => source(1));
  tx.commit.mockImplementationOnce(() => { throw new Error('commit'); });
  await expect(read('rollback', '2', async () => source(2))).rejects.toThrow('commit');
  const unexpected = vi.fn();
  expect(await read('rollback', '2', unexpected, true)).toBeUndefined();
  expect(await read('rollback', '1', unexpected, true)).toBe(old);
  expect(unexpected).not.toHaveBeenCalled();
});

it('keeps the full read deadline across patches and rebuilds for 401 seibans or blank keys', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
  const build = vi.fn(async () => source(1));
  try {
    await read('limits', '1', build);
    clock.mockReturnValue(11 * 3600000);
    tx.findMany.mockResolvedValueOnce([piece('A')]);
    await read('limits', '2', build);
    expect(build).toHaveBeenLastCalledWith({ source: source(1), seibans: new Set(['A']) });
    clock.mockReturnValue(13 * 3600000);
    await read('limits', '3', build);
    expect(build).toHaveBeenLastCalledWith(undefined);
    tx.findMany.mockResolvedValueOnce(Array.from({ length: 401 }, (_, i) => ({ ...piece(String(i)), id: String(i) })));
    await read('limits', '4', build);
    expect(build).toHaveBeenLastCalledWith(undefined);
    await read('blank', '1', build);
    tx.findMany.mockResolvedValueOnce([piece('   ')]);
    await read('blank', '2', build);
    expect(build).toHaveBeenLastCalledWith(undefined);
  } finally {
    clock.mockRestore();
  }
});

it('preserves the original source and shares untouched items even under a mixed parent', () => {
  const parent = { fseiban: 'A', productNo: '', fhincd: '', processOrder: '', originalResourceCd: '',
    resourceSwapCd: null, plantCode: '', normalized: '', children: [] };
  const original = buildLoadSource(['A', 'B'].map(seiban => ({
    ...parent, seiban, children: [[seiban, 1, 2, true, null, null, null, null]]
  })));
  const saved = structuredClone(original);
  const next = buildLoadSource([], { source: original, seibans: new Set(['A']) });
  expect(original).toEqual(saved);
  expect(next.bySeiban.get('B')).toBe(original.bySeiban.get('B'));
  const kept = original.byChild.get('piece:B');
  expect([...next.byParent.values()]).toEqual([[kept]]);
  expect(next.byChild.get('piece:B')).toBe(kept);
  expect(next.byChild.has('piece:A')).toBe(false);
  expect(next.totals.get(kept!.group)).toBe(1);
});

const change = (source: string, fseiban: string, previousSeenAt: Date | null = null) =>
  ({ source, fseiban, previousSeenAt });
const rowRead = (presence: string, changes: string, build: (change?: LoadReplacement) => Promise<LoadSource>,
  pieceFingerprint = 'same') => readWithLoadSource((_, access) =>
    access.get(keyFor(presence, pieceFingerprint, changes), 'site', false, build, summarize));

it('waits for another row generation and patches rows and pieces together', async () => {
  const entered = gate();
  const blocked = gate();
  tx.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([piece('B')]);
  const first = rowRead('wait-rows', '1', async () => {
    entered.release();
    await blocked.wait;
    return source(1);
  });
  await entered.wait;
  tx.delta.mockReturnValueOnce([
    change('ProductionSchedulePartProcessingType', ''),
    ...Array.from({ length: 401 }, (_, i) => change('ProductionScheduleRowNote', String(i))),
    change('ProductionScheduleProgress', '　A　')
  ]);
  const build = vi.fn(async () => source(2));
  const second = rowRead('wait-rows', '2', build, 'new');
  await new Promise(resolve => setImmediate(resolve));
  expect(build).not.toHaveBeenCalled();
  blocked.release();
  await first;
  await second;
  expect(build).toHaveBeenCalledExactlyOnceWith({ source: source(1), seibans: new Set(['　A　', 'B', '']) });
});

it('waits for a running read of the new day instead of starting from the previous day', async () => {
  await rowRead('2026-12-26', '1', async () => source(1));
  const entered = gate();
  const blocked = gate();
  const first = rowRead('2026-12-27', '1', async () => {
    entered.release();
    await blocked.wait;
    return source(2);
  });
  await entered.wait;
  tx.delta.mockReturnValueOnce([change('ProductionScheduleProgress', 'A')]);
  const build = vi.fn(async () => source(3));
  const second = rowRead('2026-12-27', '2', build);
  await new Promise(resolve => setImmediate(resolve));
  expect(build).not.toHaveBeenCalled();
  blocked.release();
  await Promise.all([first, second]);
  expect(build).toHaveBeenCalledExactlyOnceWith({ source: source(2), seibans: new Set(['A', '']) });
});

it('reads all rows in an older transaction without publishing over the newer source', async () => {
  const blocked = gate();
  const build = vi.fn(async () => source(1));
  const older = readWithLoadSource(async (_, access) => {
    await blocked.wait;
    return access.get(keyFor('backwards', 'same', '1'), 'site', false, build, summarize);
  });
  const latest = await rowRead('backwards', '2', async () => source(2));
  tx.delta.mockReturnValueOnce([change('', '')]);
  blocked.release();
  expect((await older)?.all.unknownRequiredMinutesCount).toBe(1);
  expect(build).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(await rowRead('backwards', '2', build)).toBe(latest);
});

it('reuses the same source with fresh summaries when no seibans changed', async () => {
  const original = source(1);
  const presence = '2026-12-24';
  await rowRead(presence, '1', async () => original);
  tx.delta.mockReturnValueOnce([change('ProductionScheduleRowSeen', 'A', new Date('2026-12-25'))]);
  const build = vi.fn();
  const aggregate = vi.fn(summarize);
  await readWithLoadSource((_, access) =>
    access.get(keyFor(presence, 'same', '2'), 'site', false, build, aggregate));
  expect(build).not.toHaveBeenCalled();
  expect(aggregate.mock.calls[0]![0]).toBe(original);
});

it('limits the union of changed rows and pieces to 400 seibans', async () => {
  await rowRead('union', '1', async () => source(1));
  tx.findMany.mockResolvedValueOnce([piece('extra')]);
  tx.delta.mockReturnValueOnce(Array.from({ length: 400 }, (_, i) => change('CsvDashboardRow', String(i))));
  const build = vi.fn(async () => source(2));
  await rowRead('union', '2', build, 'new');
  expect(build).toHaveBeenCalledExactlyOnceWith(undefined);
});

it('reads the full load on a backwards day or a transition to or from none', async () => {
  const build = vi.fn(async () => source(1));
  await rowRead('2026-12-27', '1', build);
  for (const day of ['2026-12-26', 'none', '2026-12-27']) {
    build.mockClear();
    await rowRead(day, '1', build);
    expect(build).toHaveBeenCalledExactlyOnceWith(undefined);
  }
});

it.each([[[{ fseiban: '' }]], [[]]])('refreshes the blank load bucket on a new day when the dropped rows are %j', async dropped => {
  await rowRead('2026-12-26', '1', async () => source(1));
  tx.delta.mockReturnValueOnce([]).mockReturnValueOnce(dropped);
  const build = vi.fn(async () => source(2));
  await rowRead('2026-12-27', '1', build);
  expect(build).toHaveBeenCalledExactlyOnceWith({ source: source(1), seibans: new Set(['']) });
});

it.each([
  ['2026-12-27', '2', true],
  ['2026-12-27', '3', false],
  ['2026-12-26', '2', false],
  ['2026-12-27', '2x', false]
] as const)('checks load reads on %s with unlogged revision %s', async (day, revision, scoped) => {
  const readRows = (presence: string, rowsRevision: string, build: (change?: LoadReplacement) => Promise<LoadSource>) =>
    readWithLoadSource((_, access) => access.get({ ...keyFor(presence, 'same'), rows: { rowsRevision } }, 'site', false, build, summarize));
  await readRows('2026-12-26', '1', async () => source(1));
  tx.delta.mockReturnValueOnce([]);
  if (day !== '2026-12-26') tx.delta.mockReturnValueOnce([{ fseiban: '1' }]);
  const build = vi.fn(async () => source(2));
  await readRows(day, revision, build);
  expect(build).toHaveBeenCalledExactlyOnceWith(scoped ? { source: source(1), seibans: new Set(['1', '']) } : undefined);
});

it.each([400, 401])('counts %i load seibans across logged and dropped rows', async count => {
  await rowRead('2026-12-26', '1', async () => source(1));
  const logged = Array.from({ length: count - 1 }, (_, i) => change('CsvDashboardRow', String(i)));
  tx.delta.mockReturnValueOnce(logged).mockReturnValueOnce([{ fseiban: '0' }, { fseiban: 'extra' }]);
  const build = vi.fn(async () => source(2));
  await rowRead('2026-12-27', '2', build);
  if (count === 401) expect(build).toHaveBeenCalledExactlyOnceWith(undefined);
  else expect(build).toHaveBeenCalledExactlyOnceWith({
    source: source(1), seibans: new Set([...logged.map(row => row.fseiban), 'extra', ''])
  });
});
