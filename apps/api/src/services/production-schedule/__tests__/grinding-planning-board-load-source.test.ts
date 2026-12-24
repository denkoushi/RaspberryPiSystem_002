import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { readWithLoadSource } from '../grinding-planning-board/load-source-cache.js';
import type { LoadSource } from '../grinding-planning-board/load-source.js';

const tx = vi.hoisted(() => ({ commit: vi.fn() }));
vi.mock('../grinding-planning-board/read-as-of.js', () => ({
  readAsOf: async (read: (client: unknown) => Promise<unknown>) => {
    const result = await read({});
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
  return { totals: new Map(), byChild: new Map(), byParent: new Map(), bySeiban: new Map([[String(n), new Map()]]) };
}
const summarize = async (data: LoadSource) => {
  const summary = { load: [], unknownRequiredMinutesCount: Number([...data.bySeiban.keys()][0]) };
  return { all: summary, grinding: summary, cutting: summary };
};
const run = (key: string, build: (client: Prisma.TransactionClient) => Promise<LoadSource>, summary = key) =>
  readWithLoadSource((client, access) => access.get(key, summary, false, () => build(client), summarize));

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
      return access.get('same', 'same', false, build, summarize);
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
