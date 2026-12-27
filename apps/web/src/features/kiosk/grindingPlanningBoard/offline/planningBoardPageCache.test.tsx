import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { useOfflineBoard } from './planningBoardOfflineQueries';
import { PlanningBoardPageCache, StaleBoardRead } from './planningBoardPageCache';

const mocks = vi.hoisted(() => ({ get: vi.fn(), register: vi.fn(), reportRead: vi.fn(), local: true, identity: 'a', generation: 1 }));
vi.mock('../../../../api/client', () => ({ api: { get: mocks.get }, getResolvedClientKey: () => mocks.identity }));
vi.mock('../../../../api/hooks', () => ({}));
vi.mock('./planningBoardOfflineContext', () => {
  const offline = {
    enabled: true, get localOperationEnabled() { return mocks.local; }, frozen: false, gate: { generation: () => mocks.generation, canWrite: () => true },
    reportRead: mocks.reportRead, publishRead: vi.fn(), registerRead: mocks.register, subscribeFreeze: vi.fn()
  };
  return { usePlanningBoardOffline: () => offline, useFrozenValue: (value: unknown) => value };
});

const date = 'Wed, 02 Dec 2026 00:00:00 GMT';
const page = (itemId: string, nextCursor: number | null = null, snapshotId = 'old', sourceRevision = 'r') => ({
  status: 200, headers: { etag: `W/"${itemId}"`, date },
  data: { siteKey: 'site', sourceRevision, items: [{ itemId }], nextCursor, snapshotId }
});
const unchanged = (snapshotId?: string) => ({
  status: 304, headers: { date, 'x-planning-board-snapshot-id': snapshotId }, data: ''
});
const config = (index: number) => mocks.get.mock.calls[index]![1];
const validators = () => mocks.get.mock.calls.map(([, options]) => options.headers['If-None-Match']);
async function start(multiple = false) {
  mocks.get.mockResolvedValueOnce(page('first', multiple ? 1 : null));
  if (multiple) mocks.get.mockResolvedValueOnce(page('second'));
  const { result } = renderHook(() => useOfflineBoard({ category: 'grinding', view: 'resource' }, { refetchIntervalMs: false }));
  await waitFor(() => expect(result.current.isComplete).toBe(true));
  expect(config(0).headers['X-Planning-Board-Conditional']).toBe('1');
  mocks.get.mockClear();
  mocks.reportRead.mockClear();
  return () => act(async () => result.current.refetch());
}
beforeEach(() => {
  mocks.local = true;
  mocks.identity = 'a';
  mocks.generation = 1;
  mocks.get.mockReset();
});

it('shares unchanged rows across 200 pages and keeps both category versions on 304', async () => {
  const cache = new PlanningBoardPageCache();
  const read = (category: 'cutting' | 'all', status = 200) => cache.read(
    { category, view: 'resource' },
    async (_, options) => {
      const headers = { etag: '"v1"' };
      const data = status === 304 ? options.onNotModified!(headers) : {
        ...page('common').data,
        items: [{ itemId: 'common' }, { itemId: 'variant', fhinmei: category }]
      } as unknown as import('@raspi-system/shared-types').GrindingPlanningBoardResponse;
      options.onResponse(headers, data, status);
      return data;
    },
    fetch => fetch(0, 160)
  );
  const cutting = await read('cutting');
  const all = await read('all');
  expect(cutting.items[0]).toBe(all.items[0]);
  expect(cutting.items[1]).not.toBe(all.items[1]);
  expect(cutting.items[1]?.fhinmei).toBe('cutting');
  expect(all.items[1]?.fhinmei).toBe('all');
  for (const status of [200, 200, 304]) {
    for (const [category, original] of [['cutting', cutting], ['all', all]] as const) {
      const next = await read(category, status);
      expect(next.items[0]).toBe(original.items[0]);
      expect(next.items[1]).toBe(original.items[1]);
    }
  }
});

it('reads full pages without conditional headers on display-only terminals', async () => {
  mocks.local = false;
  mocks.get.mockResolvedValue(page('first'));
  const { result } = renderHook(() => useOfflineBoard({ category: 'grinding', view: 'resource' }, { refetchIntervalMs: false }));
  await waitFor(() => expect(result.current.isComplete).toBe(true));
  await act(async () => { await result.current.refetch(); });
  expect(mocks.get).toHaveBeenCalledTimes(2);
  for (const [, options] of mocks.get.mock.calls) {
    expect(options.headers).not.toHaveProperty('X-Planning-Board-Conditional');
    expect(options.headers).not.toHaveProperty('If-None-Match');
  }
});

it('reuses a validated page and reports the 304 server date', async () => {
  const refresh = await start();
  mocks.get.mockResolvedValueOnce(unchanged());
  const result = await refresh();
  expect(result.data?.items).toEqual([{ itemId: 'first' }]);
  expect(config(0).headers).toMatchObject({ 'X-Planning-Board-Conditional': '1', 'If-None-Match': 'W/"first"', 'Cache-Control': 'no-cache, no-store', Pragma: 'no-cache' });
  expect(config(0).validateStatus(304)).toBe(true);
  expect(config(0).validateStatus(401)).toBe(false);
  expect(mocks.reportRead).toHaveBeenCalledExactlyOnceWith(1, date);
});

it('uses the fresh snapshot for continuation and combines reused and changed pages', async () => {
  const refresh = await start(true);
  mocks.get.mockResolvedValueOnce(unchanged('new')).mockResolvedValueOnce(page('changed', null, 'new'));
  const result = await refresh();
  expect(validators()).toEqual(['W/"first"', 'W/"second"']);
  expect(config(1).params).toMatchObject({ snapshotId: 'new', cursor: 1, pageSize: 3840 });
  expect(result.data).toMatchObject({ snapshotId: 'new', items: [{ itemId: 'first' }, { itemId: 'changed' }] });
  mocks.get.mockResolvedValueOnce(unchanged('newer')).mockResolvedValueOnce(unchanged());
  expect((await refresh()).data?.snapshotId).toBe('newer');
  expect(validators().slice(2)).toEqual(['W/"first"', 'W/"changed"']);
});

const stale = { isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_SNAPSHOT' } } };
it.each(['missing', 'mismatch', '409', 'duplicate', 'cursor', 'snapshot'])('restarts unconditionally for %s', async (reason) => {
  const refresh = await start(true);
  mocks.get.mockResolvedValueOnce(unchanged(reason === 'missing' ? undefined : 'new'));
  if (reason === '409') mocks.get.mockRejectedValueOnce(stale);
  if (reason === 'mismatch') mocks.get.mockResolvedValueOnce(unchanged('other'));
  if (reason === 'duplicate') mocks.get.mockResolvedValueOnce(page('first', null, 'new'));
  if (reason === 'cursor') mocks.get.mockResolvedValueOnce(page('second', 1, 'new'));
  if (reason === 'snapshot') mocks.get.mockResolvedValueOnce(page('second'));
  mocks.get.mockResolvedValueOnce(page('full', 1)).mockResolvedValueOnce(page('last'));
  expect((await refresh()).data?.items).toEqual([{ itemId: 'full' }, { itemId: 'last' }]);
  expect(validators()).toEqual(['W/"first"', ...(reason === 'missing' ? [] : ['W/"second"']), undefined, undefined]);
  expect(config(validators().length - 2).params.cursor).toBe(0);
});

it('stops after one full retry and discards the failed scope', async () => {
  const refresh = await start(true);
  mocks.get.mockResolvedValueOnce(unchanged()).mockRejectedValueOnce(stale);
  expect((await refresh()).isError).toBe(true);
  mocks.get.mockResolvedValueOnce(page('full'));
  await refresh();
  expect(validators()).toEqual(['W/"first"', undefined, undefined]);
});

it('clears the cache on a terminal change, even when switching back', async () => {
  const refresh = await start();
  for (const identity of ['b', 'a']) {
    mocks.identity = identity;
    mocks.get.mockResolvedValueOnce(page(identity));
    await refresh();
  }
  expect(validators()).toEqual([undefined, undefined]);
});

it.each([{ response: { status: 401 } }, { response: { status: 403 } }, new Error('offline'), { code: 'ECONNABORTED' }])(
  'does not retry or report failed reads (%o)', async (error) => {
    const refresh = await start();
    mocks.get.mockRejectedValueOnce(error);
    expect((await refresh()).isError).toBe(true);
    expect(validators()).toEqual(['W/"first"']);
    expect(mocks.reportRead).not.toHaveBeenCalled();
  });

it('keeps the last complete set when a later page goes offline', async () => {
  const refresh = await start(true);
  mocks.get.mockResolvedValueOnce(page('partial', 1)).mockRejectedValueOnce(new Error('offline'));
  expect((await refresh()).isError).toBe(true);
  mocks.get.mockResolvedValueOnce(unchanged('new')).mockResolvedValueOnce(unchanged('new'));
  expect((await refresh()).data?.items).toEqual([{ itemId: 'first' }, { itemId: 'second' }]);
  expect(validators().slice(2)).toEqual(['W/"first"', 'W/"second"']);
});

it('keeps the latest display and validator when an older read completes last', async () => {
  let finish!: (response: ReturnType<typeof page>) => void;
  mocks.get.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const { result } = renderHook(() => useOfflineBoard({ category: 'grinding', view: 'resource' }, { refetchIntervalMs: false }));
  const participant = mocks.register.mock.calls.at(-1)![1];
  mocks.get.mockResolvedValueOnce(page('B'));
  await act(async () => {
    participant.commit(await participant.read(new AbortController().signal));
  });
  expect(result.current.data?.items).toEqual([{ itemId: 'B' }]);
  await act(async () => { finish(page('A')); });
  expect(result.current.isError).toBe(false);
  expect(result.current.data?.items).toEqual([{ itemId: 'B' }]);
  mocks.get.mockResolvedValueOnce(unchanged());
  await act(async () => { await result.current.refetch(); });
  expect(validators()).toEqual([undefined, undefined, 'W/"B"']);
  expect(result.current.data?.items).toEqual([{ itemId: 'B' }]);
});

it('clears cached and pending pages when the terminal changes during a read', async () => {
  const refresh = await start();
  mocks.get.mockImplementationOnce(async () => {
    mocks.identity = 'b';
    return page('late');
  });
  expect((await refresh()).error).toBeInstanceOf(StaleBoardRead);
  mocks.identity = 'a';
  mocks.get.mockResolvedValueOnce(page('new'));
  await refresh();
  expect(validators()).toEqual(['W/"first"', undefined]);
});

it('drops the obsolete cursor when a board shrinks and then expands', async () => {
  const refresh = await start(true);
  mocks.get.mockResolvedValueOnce(page('short'));
  await refresh();
  mocks.get.mockResolvedValueOnce(page('long', 1)).mockResolvedValueOnce(page('tail'));
  await refresh();
  expect(validators()).toEqual(['W/"first"', 'W/"short"', undefined]);
});

const trimmed = (itemId: string, nextCursor: number | null = null, snapshotId = 'old') => ({
  status: 200, headers: { etag: `W/"${itemId}"`, date }, data: { snapshotId, items: [{ itemId }], nextCursor }
});

it.each([true, false])('joins trimmed continuation pages and keeps the first page board fields (conditional %s)', async (local) => {
  mocks.local = local;
  mocks.get.mockResolvedValueOnce(page('first', 1, 'old', 'r1')).mockResolvedValueOnce(trimmed('second'));
  const { result } = renderHook(() => useOfflineBoard({ category: 'grinding', view: 'resource' }, { refetchIntervalMs: false }));
  await waitFor(() => expect(result.current.isComplete).toBe(true));
  expect(result.current.data).toMatchObject({ siteKey: 'site', sourceRevision: 'r1', snapshotId: 'old', items: [{ itemId: 'first' }, { itemId: 'second' }], nextCursor: null });
  expect(config(0).params).not.toHaveProperty('boardFields');
  expect(config(1).params).toMatchObject({ cursor: 1, snapshotId: 'old', boardFields: 'first' });
});

it('reuses a trimmed page on 304 while the first page carries the new board fields', async () => {
  mocks.get.mockResolvedValueOnce(page('first', 1, 'old', 'r1')).mockResolvedValueOnce(trimmed('second'));
  const { result } = renderHook(() => useOfflineBoard({ category: 'grinding', view: 'resource' }, { refetchIntervalMs: false }));
  await waitFor(() => expect(result.current.isComplete).toBe(true));
  mocks.get.mockClear();
  mocks.get.mockResolvedValueOnce(page('first2', 1, 'new', 'r2')).mockResolvedValueOnce(unchanged('new'));
  await act(async () => { await result.current.refetch(); });
  expect(validators()).toEqual(['W/"first"', 'W/"second"']);
  expect(result.current.data).toMatchObject({ sourceRevision: 'r2', snapshotId: 'new', items: [{ itemId: 'first2' }, { itemId: 'second' }] });
});

it('restarts when a continuation page belongs to another snapshot', async () => {
  const refresh = await start(true);
  mocks.get.mockResolvedValueOnce(unchanged('new')).mockResolvedValueOnce(trimmed('changed', null, 'other'));
  mocks.get.mockResolvedValueOnce(page('full', 1, 's2', 'r2')).mockResolvedValueOnce(trimmed('last', null, 's2'));
  expect((await refresh()).data?.items).toEqual([{ itemId: 'full' }, { itemId: 'last' }]);
  expect(validators()).toEqual(['W/"first"', 'W/"second"', undefined, undefined]);
});

it('accepts pages without ETag headers and skips conditional validation for them next time', async () => {
  const refresh = await start(true);
  for (const item of [page('full', 1), page('last')]) {
    mocks.get.mockResolvedValueOnce({ ...item, headers: { date } });
  }
  expect((await refresh()).data?.items).toEqual([{ itemId: 'full' }, { itemId: 'last' }]);
  for (const item of [page('full2', 1), page('last2')]) {
    mocks.get.mockResolvedValueOnce({ ...item, headers: { date } });
  }
  expect((await refresh()).data?.items).toEqual([{ itemId: 'full2' }, { itemId: 'last2' }]);
  expect(validators()).toEqual(['W/"first"', 'W/"second"', undefined, undefined]);
});

it.each(['*', '"a", "b"', 'unquoted'])('ignores malformed ETag (%s) instead of caching it', async (etag) => {
  const refresh = await start();
  mocks.get.mockResolvedValueOnce({ ...page('next'), headers: { date, etag } });
  await refresh();
  mocks.get.mockResolvedValueOnce(page('after'));
  await refresh();
  expect(validators()).toEqual(['W/"first"', undefined]);
});

it.each(['W/"other"', '*'])('restarts unconditionally when a 304 response carries a mismatched or malformed ETag (%s)', async (etag) => {
  const refresh = await start();
  mocks.get.mockResolvedValueOnce({ status: 304, headers: { date, etag }, data: '' });
  mocks.get.mockResolvedValueOnce(page('fresh'));
  expect((await refresh()).data?.items).toEqual([{ itemId: 'fresh' }]);
  expect(validators()).toEqual(['W/"first"', undefined]);
});

it('isolates scopes and evicts the oldest page beyond 64 entries', async () => {
  const cache = new PlanningBoardPageCache();
  const read = (fseibans: string) => cache.read(
    { category: 'grinding', view: 'resource', fseibans: [fseibans] },
    async (pageParams, pageOptions) => {
      const response = await mocks.get('/board', { params: pageParams, headers: pageOptions.headers });
      const data = response.status === 304 && pageOptions.onNotModified
        ? pageOptions.onNotModified(response.headers) : response.data;
      pageOptions.onResponse(response.headers, data, response.status);
      return data;
    },
    (readPage) => readPage(0, 160)
  );
  for (let index = 0; index < 65; index++) {
    mocks.get.mockResolvedValueOnce(page(String(index)));
    await read(String(index));
  }
  expect(validators()).toEqual(Array(65).fill(undefined));
  mocks.get.mockResolvedValueOnce(unchanged()).mockResolvedValueOnce(page('new'));
  await read('1');
  await read('0');
  expect(validators().slice(-2)).toEqual(['W/"1"', undefined]);
});
