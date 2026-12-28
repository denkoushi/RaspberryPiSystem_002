import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { StaleBoardRead } from './planningBoardChanges';
import { changesFixture } from './planningBoardChangesFixture';
import { useOfflineBoard } from './planningBoardOfflineQueries';

const mocks = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn(), register: vi.fn(), reportRead: vi.fn(), local: true, identity: 'a', generation: 1 }));
vi.mock('../../../../api/client', () => ({ api: { post: mocks.post, get: mocks.get }, getResolvedClientKey: () => mocks.identity }));
vi.mock('../../../../api/hooks', () => ({}));
vi.mock('./planningBoardOfflineContext', async () => {
  const { createContext } = await vi.importActual<typeof import('react')>('react');
  const offline = {
    enabled: true, get localOperationEnabled() { return mocks.local; }, frozen: false, snapshot: { phase: 'online' }, gate: { generation: () => mocks.generation, canWrite: () => true },
    reportRead: mocks.reportRead, publishRead: vi.fn(), registerRead: mocks.register, subscribeFreeze: vi.fn()
  };
  return { PlanningBoardDeployConfirmed: createContext(true), usePlanningBoardOffline: () => offline, useFrozenValue: (value: unknown) => value };
});

const date = 'Wed, 02 Dec 2026 00:00:00 GMT';
const row = (itemId: string) => ({ itemId, fseiban: '', productNo: '', processOrder: '', fhincd: '' });
const reply = (itemId: string, complete = true) => ({
  status: 200, headers: { date },
  data: { ...changesFixture({ siteKey: 'site', sourceRevision: itemId, items: [row(itemId)] }), complete }
});
const params = { category: 'grinding', view: 'resource', completionFilter: 'incomplete', includePieces: true } as const;
const versions = () => mocks.post.mock.calls.map(([, body]) => body.chunkVersions?.[0]);
const first = reply('first').data.chunks[0]!.version;
async function start() {
  mocks.post.mockResolvedValueOnce(reply('first'));
  const { result } = renderHook(() => useOfflineBoard({ ...params, pageSize: 160, cursor: 0, snapshotId: 'old' }, { refetchIntervalMs: false }));
  await waitFor(() => expect(result.current.isComplete).toBe(true));
  expect(mocks.post).toHaveBeenCalledWith('/kiosk/production-schedule/grinding-planning-board/changes', { maxItems: 3840 },
    expect.objectContaining({ params: { ...params, includeLoad: false }, timeout: 60000 }));
  expect(mocks.post.mock.calls[0]![2].headers).not.toHaveProperty('X-Planning-Board-Conditional');
  mocks.post.mockClear();
  mocks.reportRead.mockClear();
  return { result, participant: mocks.register.mock.calls.at(-1)![1], refresh: () => act(async () => result.current.refetch()) };
}

beforeEach(() => {
  mocks.local = true;
  mocks.identity = 'a';
  mocks.generation = 1;
  mocks.get.mockReset();
  mocks.post.mockReset();
});

it.each([true, false])('reports the server date and reads only changes (local=%s)', async local => {
  mocks.local = local;
  const { result, refresh } = await start();
  const old = result.current.data!;
  const unchanged = reply('first');
  mocks.post.mockResolvedValueOnce({ ...unchanged, data: { ...unchanged.data, fields: {}, chunks: [] } });
  const { data } = await refresh();
  expect(data?.items).toBe(old.items);
  expect(data?.snapshotId).not.toBe(old.snapshotId);
  expect(mocks.reportRead).toHaveBeenCalledWith(1, date);
  expect(versions()).toEqual([first]);
  expect(mocks.post.mock.calls[0]![1]).toMatchObject({ maxItems: 3840, fieldVersions: unchanged.data.fieldVersions });
  expect(mocks.post.mock.calls[0]![2].headers).not.toHaveProperty('If-None-Match');
});

it.each([{ completionFilter: 'complete' as const }, { includeMountedSeibans: true }, { fseibans: ['S'] }])(
  'keeps GET and the first page fields for %o', async filter => {
    const page = { siteKey: 'site', sourceRevision: 'r', items: [{ itemId: 'a' }], nextCursor: '1', snapshotId: 's' };
    mocks.get.mockResolvedValueOnce({ status: 200, headers: {}, data: page })
      .mockResolvedValueOnce({ status: 200, headers: {}, data: { items: [{ itemId: 'b' }], snapshotId: 's', nextCursor: null } });
    const { result } = renderHook(() => useOfflineBoard({ ...params, ...filter }));
    await waitFor(() => expect(result.current.isComplete).toBe(true));
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.get.mock.calls[1]![1].params).toMatchObject({ cursor: 1, boardFields: 'first', snapshotId: 's', pageSize: 3840 });
    expect(result.current.data).toEqual({ ...page, nextCursor: null, items: [{ itemId: 'a' }, { itemId: 'b' }] });
  });

it('clears the cache on a terminal change, even when switching back', async () => {
  const { refresh } = await start();
  for (const identity of ['b', 'a']) {
    mocks.identity = identity;
    mocks.post.mockResolvedValueOnce(reply(identity));
    await refresh();
  }
  expect(versions()).toEqual([undefined, undefined]);
});

it.each([{ response: { status: 401 } }, { response: { status: 403 } }, new Error('offline'), { code: 'ECONNABORTED' }])(
  'does not retry or report failed reads (%o)', async (error) => {
    const { refresh } = await start();
    mocks.post.mockRejectedValueOnce(error);
    expect((await refresh()).isError).toBe(true);
    expect(versions()).toEqual([first]);
    expect(mocks.reportRead).not.toHaveBeenCalled();
  });

it.each(['abort', 'failure', 'offline', 'superseded'])('discards partial changes after %s', async reason => {
  const { result, participant, refresh } = await start();
  const old = result.current.data;
  const controller = new AbortController();
  const partial = reply('partial', false);
  let finish!: () => void;
  mocks.post.mockResolvedValueOnce(partial).mockImplementationOnce(() => new Promise((resolve, reject) => {
    finish = () => reason === 'failure' ? reject(new Error('lost')) : resolve(reply('late'));
  }));
  const pending = participant.read(controller.signal);
  await waitFor(() => expect(finish).toBeDefined());
  expect(result.current.data).toBe(old);
  if (reason === 'abort') controller.abort();
  if (reason === 'offline') mocks.generation++;
  if (reason === 'superseded') {
    mocks.post.mockRejectedValueOnce(new Error('failed newer read'));
    expect((await refresh()).isError).toBe(true);
  }
  finish();
  await expect(pending).rejects.toBeInstanceOf(reason === 'failure' ? Error : StaleBoardRead);
  expect(result.current.data).toBe(old);
  mocks.post.mockResolvedValueOnce(reply('next'));
  await refresh();
  expect(versions()).toEqual([first, partial.data.chunks[0]!.version, ...reason === 'superseded' ? [first] : [], first]);
});

it('keeps the latest display and versions when an older read completes last', async () => {
  const { result, participant, refresh } = await start();
  let finish!: () => void;
  mocks.post.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(reply('A')); }));
  mocks.post.mockResolvedValueOnce(reply('B'));
  await act(async () => {
    const pending = result.current.refetch();
    participant.commit(await participant.read(new AbortController().signal));
    finish();
    await pending;
  });
  expect(result.current.isError).toBe(false);
  expect(result.current.data?.items).toEqual([row('B')]);
  mocks.post.mockResolvedValueOnce(reply('B'));
  await refresh();
  expect(versions()).toEqual([first, first, reply('B').data.chunks[0]!.version]);
});

it('clears cached and pending chunks when the terminal changes during a read', async () => {
  const { refresh } = await start();
  mocks.post.mockImplementationOnce(async () => {
    mocks.identity = 'b';
    return reply('late');
  });
  expect((await refresh()).error).toBeInstanceOf(StaleBoardRead);
  mocks.identity = 'a';
  mocks.post.mockResolvedValueOnce(reply('new'));
  await refresh();
  expect(versions()).toEqual([first, undefined]);
});
