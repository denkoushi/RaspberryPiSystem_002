import { describe, expect, it } from 'vitest';

import { createBuildLimiter, createPayloadBuildQueue, needsFullBoard } from './payload-build-queue.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

function harness(limit: number, limiter = createBuildLimiter(limit)) {
  const enqueue = createPayloadBuildQueue<string, string>(limiter);
  let arrivals = 0;
  const started: string[] = [];
  const settle = new Map<string, { resolve: (value: string) => void; reject: (error: Error) => void }>();
  const build = (context: string) => {
    started.push(context);
    return new Promise<string>((resolve, reject) => settle.set(context, { resolve, reject }));
  };
  const request = (key: string, token: string, order = ++arrivals) => enqueue(key, { order, token, context: `${key}:${token}` }, build);
  return { started, settle, request };
}

describe('createPayloadBuildQueue', () => {
  it('keeps one running and one waiting build per key while the generation advances', async () => {
    const { started, settle, request } = harness(2);
    const first = request('board', 'g1');
    await flush();
    const later = Array.from({ length: 50 }, (_, index) => request('board', `g${index + 2}`));
    await flush();
    expect(started).toEqual(['board:g1']);

    settle.get('board:g1')!.resolve('old');
    await expect(first.promise).resolves.toBe('old');
    await flush();
    // Every later request arrived before this build read its data, so they all share the newest generation.
    expect(started).toEqual(['board:g1', 'board:g51']);
    settle.get('board:g51')!.resolve('new');
    await expect(Promise.all(later.map(({ promise }) => promise))).resolves.toEqual(Array(50).fill('new'));
  });

  it('joins a running build only for the same token', async () => {
    const { started, request } = harness(2);
    const first = request('board', 'g1');
    await flush();
    expect(request('board', 'g1').promise).toBe(first.promise);
    expect(request('board', 'g2').promise).not.toBe(first.promise);
    await flush();
    expect(started).toEqual(['board:g1']);
  });

  it('limits running builds across keys and frees the slot of a failed build', async () => {
    const { started, settle, request } = harness(2);
    const builds = ['a', 'b', 'c', 'd'].map((key) => request(key, 'g1').promise.catch((error: Error) => error.message));
    await flush();
    expect(started).toEqual(['a:g1', 'b:g1']);
    settle.get('a:g1')!.reject(new Error('failed'));
    await flush();
    expect(started).toEqual(['a:g1', 'b:g1', 'c:g1']);
    for (const key of ['b', 'c']) settle.get(`${key}:g1`)!.resolve(key);
    await flush();
    settle.get('d:g1')!.resolve('d');
    await expect(Promise.all(builds)).resolves.toEqual(['failed', 'b', 'c', 'd']);
  });

  it('runs the waiting build after the running one failed', async () => {
    const { settle, request } = harness(1);
    const first = request('board', 'g1').promise.catch((error: Error) => error.message);
    await flush();
    const second = request('board', 'g2').promise;
    settle.get('board:g1')!.reject(new Error('failed'));
    await expect(first).resolves.toBe('failed');
    await flush();
    settle.get('board:g2')!.resolve('new');
    await expect(second).resolves.toBe('new');
  });

  it('keeps the context of the last arrival when an earlier request enqueues late', async () => {
    const { started, settle, request } = harness(1);
    void request('board', 'g1', 1);
    await flush();
    const latest = request('board', 'g3', 3);
    const late = request('board', 'g2', 2);
    expect(late.promise).toBe(latest.promise);
    settle.get('board:g1')!.resolve('old');
    await flush();
    expect(started).toEqual(['board:g1', 'board:g3']);
  });

  it('shares one limit between queues', async () => {
    const limiter = createBuildLimiter(1);
    const [kiosk, answers] = [harness(1, limiter), harness(1, limiter)];
    void kiosk.request('board', 'g1');
    void answers.request('board', 'g1');
    await flush();
    expect([kiosk.started, answers.started]).toEqual([['board:g1'], []]);
    kiosk.settle.get('board:g1')!.resolve('done');
    await flush();
    expect(answers.started).toEqual(['board:g1']);
  });
});

it('builds an unfiltered board even when empty and uses a strict quarter threshold', () => {
  expect(needsFullBoard(undefined, 0, 0)).toBe(true);
  expect(needsFullBoard(['a'], 1, 4)).toBe(false);
  expect(needsFullBoard(['a'], 1, 3)).toBe(true);
});
