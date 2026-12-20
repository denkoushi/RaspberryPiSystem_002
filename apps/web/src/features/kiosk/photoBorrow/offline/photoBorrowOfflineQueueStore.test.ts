import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  createPhotoBorrowOfflineQueueStore, PHOTO_BORROW_QUEUE_MAX_BYTES, resolvePhotoBorrowRecordId
} from './photoBorrowOfflineQueueStore';

import type { PhotoBorrowQueueRecord } from './photoBorrowOfflineQueueStore';

const records = new Map<string, PhotoBorrowQueueRecord>();
const put = vi.fn(async (_table: string, record: PhotoBorrowQueueRecord) => {
  records.set(record.clientRecordId, record);
});
vi.mock('idb', () => ({ openDB: async () => ({ put, getAll: async () => [...records.values()] }) }));
const input = {
  employeeTagUid: 'EMP', scannedAt: new Date().toISOString(), photoData: 'jpeg',
  status: 'pending' as const, clientRecordId: resolvePhotoBorrowRecordId(), clientKey: 'secret'
};

beforeEach(() => {
  vi.stubGlobal('indexedDB', {});
  records.clear();
});
afterEach(() => { vi.unstubAllGlobals(); });

it('persists only permitted fields across store instances and counts encoded bytes', async () => {
  await createPhotoBorrowOfflineQueueStore().put({ ...input, photoData: 'あ' });
  const [record] = await createPhotoBorrowOfflineQueueStore().list();
  expect(record).toMatchObject({ employeeTagUid: 'EMP', photoData: 'あ', photoBytes: 3 });
  expect(record).not.toHaveProperty('clientKey');
});

it('rejects failed writes without a memory fallback', async () => {
  const store = createPhotoBorrowOfflineQueueStore();
  put.mockRejectedValueOnce(new Error('quota'));
  await expect(store.put(input)).rejects.toThrow('quota');
  expect(await store.list()).toEqual([]);
  vi.stubGlobal('indexedDB', undefined);
  await expect(createPhotoBorrowOfflineQueueStore().put(input)).rejects.toThrow('indexedDB unavailable');
});

it('counts both states, allowing replacement at 50 records', async () => {
  const store = createPhotoBorrowOfflineQueueStore();
  for (let i = 0; i < 50; i++) await store.put({ ...input, clientRecordId: String(i) });
  await store.put({ ...input, clientRecordId: '0', status: 'needs_check' });
  await expect(store.put(input)).rejects.toThrow('未送信の上限');
  expect(records.size).toBe(50);
});

it('applies the 10 MiB limit after replacement', async () => {
  const store = createPhotoBorrowOfflineQueueStore();
  const photoData = 'a'.repeat(PHOTO_BORROW_QUEUE_MAX_BYTES);
  await store.put({ ...input, photoData, status: 'needs_check' });
  await expect(store.put({ ...input, clientRecordId: 'other' })).rejects.toThrow('未送信の上限');
  await expect(store.put({ ...input, photoData: photoData + 'a' })).rejects.toThrow('未送信の上限');
  await store.put(input);
  expect(records.get(input.clientRecordId)?.photoBytes).toBe(4);
});

it('keeps an existing UUID and replaces other event keys with UUID v4', () => {
  expect(resolvePhotoBorrowRecordId(input.clientRecordId)).toBe(input.clientRecordId);
  expect(resolvePhotoBorrowRecordId('nfc:123')).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
  const spy = vi.spyOn(crypto, 'randomUUID').mockImplementation(() => { throw new Error('unavailable'); });
  try {
    expect(resolvePhotoBorrowRecordId('nfc:456')).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
  } finally {
    spy.mockRestore();
  }
});
