import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { setKioskOffline } from '../../connectivity/kioskConnectivityState';

import { createPhotoBorrowOfflineQueueStore } from './photoBorrowOfflineQueueStore';
import { hasStoredPhotoBorrowOutboxRecords } from './photoBorrowOutboxPresence';
import { createPhotoBorrowOutboxRunner } from './photoBorrowOutboxRunner';

import type { PhotoBorrowQueueRecord } from './photoBorrowOfflineQueueStore';

const api = vi.hoisted(() => ({ photoBorrow: vi.fn(), getResolvedClientKey: vi.fn() }));
vi.mock('../../../../api/client', () => api);
const records = new Map<string, PhotoBorrowQueueRecord>();
vi.mock('idb', () => ({ openDB: async () => ({
  getAll: async () => [...records.values()],
  put: async (_: string, record: PhotoBorrowQueueRecord) => records.set(record.clientRecordId, record),
  delete: async (_: string, id: string) => records.delete(id)
}) }));
const input = { employeeTagUid: 'EMP', photoData: 'jpeg', idempotencyKey: 'nfc' };
const failure = (status: number, message?: string) => ({ isAxiosError: true, response: { status, data: { message } } });
let online = true;
const store = createPhotoBorrowOfflineQueueStore();
let runner: ReturnType<typeof createPhotoBorrowOutboxRunner>;

beforeEach(() => {
  online = true;
  vi.stubGlobal('indexedDB', {});
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  records.clear();
  runner = createPhotoBorrowOutboxRunner(store);
  api.photoBorrow.mockReset().mockResolvedValue({ id: 'loan' });
  api.getResolvedClientKey.mockReturnValue('current');
});
afterEach(() => {
  setKioskOffline(false);
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('persists without sending during an upstream outage and tracks retained records through deletion', async () => {
  setKioskOffline(true);
  expect(navigator.onLine).toBe(true);
  expect((await runner.submit(input)).status).toBe('pending');
  await runner.flush();
  expect(api.photoBorrow).not.toHaveBeenCalled();
  expect(hasStoredPhotoBorrowOutboxRecords()).toBe(true);
  setKioskOffline(false);
  api.photoBorrow.mockRejectedValueOnce(failure(400));
  await runner.flush();
  const [record] = await store.list();
  expect(record.status).toBe('needs_check');
  expect(hasStoredPhotoBorrowOutboxRecords()).toBe(true);
  await runner.remove(record.clientRecordId);
  expect(hasStoredPhotoBorrowOutboxRecords()).toBe(false);
});

it('sends online without touching storage', async () => {
  const put = vi.spyOn(store, 'put');
  const sent = vi.fn();
  runner.onSent(sent);
  expect(await runner.submit(input)).toEqual({ status: 'sent', loan: { id: 'loan' } });
  expect(put).not.toHaveBeenCalled();
  expect(sent).toHaveBeenCalledOnce();
});

it.each([{ isAxiosError: true }, { isAxiosError: true, code: 'ECONNABORTED' }, failure(503), failure(429)])(
  'persists retryable failures and replays once with the original UUID and fresh client key %j', async error => {
    api.photoBorrow.mockRejectedValueOnce(error);
    const updated = vi.fn();
    runner.subscribe(updated);
    expect((await runner.submit(input)).status).toBe('pending');
    const [record] = await store.list();
    expect(record.clientRecordId).not.toBe('nfc');
    api.getResolvedClientKey.mockReturnValue('new');
    await Promise.all([runner.flush(), runner.flush()]);
    expect(api.photoBorrow).toHaveBeenCalledTimes(2);
    for (const [i, key] of ['current', 'new'].entries()) {
      expect(api.photoBorrow).toHaveBeenNthCalledWith(i + 1, { ...input, idempotencyKey: record.clientRecordId }, key, { timeout: 15000 });
    }
    expect(updated).toHaveBeenLastCalledWith([]);
    expect(records.size).toBe(0);
  });

it.each([failure(400), failure(409), { isAxiosError: true, code: 'ERR_CANCELED' }])(
  'rejects initial permanent errors without saving %j', async error => {
    api.photoBorrow.mockRejectedValueOnce(error);
    await expect(runner.submit(input)).rejects.toBe(error);
    expect(records.size).toBe(0);
  });

it('queues offline, stops on transient failure and retains permanent errors while continuing in scan order', async () => {
  online = false;
  for (const uid of ['3', '2', '1']) {
    await runner.submit({ ...input, employeeTagUid: uid }, '2026-12-0' + uid + 'T00:00:00Z');
  }
  await runner.flush();
  expect(api.photoBorrow).not.toHaveBeenCalled();
  expect(records.size).toBe(3);
  online = true;
  api.photoBorrow.mockRejectedValueOnce(failure(500));
  await runner.flush();
  expect(api.photoBorrow).toHaveBeenCalledOnce();
  api.photoBorrow.mockRejectedValueOnce(failure(404, '未登録')).mockRejectedValueOnce(failure(409, ' '));
  await runner.flush();
  const remaining = await store.list();
  expect(remaining).toMatchObject([
    { employeeTagUid: '1', status: 'needs_check', message: '未登録' },
    { employeeTagUid: '2', status: 'needs_check', message: '登録内容を確認してください' }
  ]);
  await runner.retry(remaining[0].clientRecordId);
  expect(api.photoBorrow.mock.calls.at(-1)?.[0].employeeTagUid).toBe('1');
  await runner.remove(remaining[1].clientRecordId);
  expect(records.size).toBe(0);
});

it('serializes competing submissions at capacity and recovers after rejection', async () => {
  online = false;
  const results = await Promise.allSettled(Array.from({ length: 51 }, () => runner.submit(input)));
  expect(results[50]).toMatchObject({ status: 'rejected', reason: new Error('未送信の上限に達しました') });
  expect(await runner.refresh()).toHaveLength(50);
});

it('saves a new capture without waiting for an in-flight backlog upload', async () => {
  online = false;
  await runner.submit({ ...input, employeeTagUid: 'FIRST' }, '2026-12-01T00:00:00Z');
  online = true;
  let finishFirst!: (loan: { id: string }) => void;
  api.photoBorrow
    .mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
    .mockRejectedValueOnce({ isAxiosError: true });
  const flushing = runner.flush();
  await vi.waitFor(() => expect(api.photoBorrow).toHaveBeenCalledTimes(1));
  const second = await runner.submit({ ...input, employeeTagUid: 'SECOND' }, '2026-12-02T00:00:00Z');
  expect(second.status).toBe('pending');
  expect(records.size).toBe(2);
  api.photoBorrow.mockResolvedValueOnce({ id: 'loan-2' });
  finishFirst({ id: 'loan-1' });
  await flushing;
  expect(records.size).toBe(0);
});
