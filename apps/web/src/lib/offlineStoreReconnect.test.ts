import { openDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createInventoryOfflineQueueStore } from '../features/kiosk/inventory/offline/inventoryOfflineQueueStore';
import { createLoanOfflineQueueStore } from '../features/kiosk/loan/offline/loanOfflineQueueStore';
import { createPalletOfflineQueueStore } from '../features/kiosk/pallet-visualization/offline/palletOfflineQueueStore';
import { createHaizenOfflineQueueStore, createOfflineQueueStore } from '../features/mobile-placement/haizen/offline/haizenOfflineQueueStore';
import { createMobileLocalDataStore } from '../features/mobile-placement/local-data/mobileLocalDataStore';
import { createPlacementDeleteQueueStore } from '../features/mobile-placement/part-search/offline/placementDeleteQueueStore';
import { createScanFrameStore } from '../features/mobile-placement/scan-frames/scanFrameStore';
import { createShelfOfflineQueueStore } from '../features/mobile-placement/shelfMaster/offline/shelfOfflineQueueStore';
import { createVerifyRecordStore } from '../features/mobile-placement/verify-records/verifyRecordStore';
import { createFakeIdb } from '../test/fakeIdb';

vi.mock('idb', () => ({ openDB: vi.fn() }));

let fake: ReturnType<typeof createFakeIdb>;
beforeEach(() => {
  fake = createFakeIdb();
  vi.stubGlobal('indexedDB', {});
  vi.mocked(openDB).mockReset().mockImplementation(fake.openDB as unknown as typeof openDB);
});
afterEach(() => { vi.unstubAllGlobals(); });

type Subject = {
  write(id: string): Promise<unknown>;
  read(): Promise<number>;
};
const listed = (list: () => Promise<unknown[]>) => async () => (await list()).length;
const at = '2027-01-01T00:00:00Z';

// `keeps`: a write that fails is kept in memory and stored by a later operation.
const subjects: [name: string, db: string, store: string, keeps: boolean, create: () => Subject][] = [
  ['loan', 'kiosk-loan-offline-queue', 'requests', false, () => {
    const queue = createLoanOfflineQueueStore();
    return { write: (id) => queue.add({ body: { eventKey: id, readAt: at } } as never), read: listed(queue.list) };
  }],
  ['pallet', 'kiosk-pallet-offline-queue', 'requests', false, () => {
    const queue = createPalletOfflineQueueStore();
    return { write: (id) => queue.add({ body: { eventKey: id, readAt: at } } as never), read: listed(queue.list) };
  }],
  ['inventory', 'kiosk-inventory-offline-queue', 'requests', false, () => {
    const queue = createInventoryOfflineQueueStore();
    return { write: (id) => queue.add({ body: { idempotencyKey: id }, createdAt: at } as never), read: listed(queue.list) };
  }],
  ['scan frame', 'mobile-scan-frames-v1', 'frames', false, () => {
    const frames = createScanFrameStore();
    return { write: (id) => frames.put({ id, kind: 'scan-frame', fullJpeg: { size: 1 }, createdAt: at } as never), read: listed(frames.list) };
  }],
  ['haizen', 'haizen-offline-queue', 'records', true, () => {
    const queue = createHaizenOfflineQueueStore();
    return { write: (id) => queue.put({ clientRecordId: id, scannedAt: at } as never), read: listed(queue.list) };
  }],
  ['durable queue', 'durable-queue', 'records', false, () => {
    const queue = createOfflineQueueStore('durable-queue', true);
    return { write: (id) => queue.put({ clientRecordId: id, scannedAt: at }), read: listed(queue.list) };
  }],
  ['shelf', 'shelf-offline-queue', 'records', true, () => {
    const queue = createShelfOfflineQueueStore();
    return { write: (id) => queue.put({ id, createdAt: at } as never), read: listed(queue.list) };
  }],
  ['placement delete', 'placement-delete-queue', 'records', true, () => {
    const queue = createPlacementDeleteQueueStore();
    return { write: (id) => queue.put({ id, queuedAt: at } as never), read: listed(queue.list) };
  }],
  ['verify', 'mobile-verify-records-v1', 'records', true, () => {
    const records = createVerifyRecordStore();
    return { write: (id) => records.put({ clientVerifyId: id, verifiedAt: at } as never), read: listed(records.list) };
  }],
  ['local data', 'mobile-local-data-v1', 'metadata', false, () => {
    const data = createMobileLocalDataStore();
    return { write: (id) => data.writeFeatureData(id, { id }), read: listed(() => data.listFeatureDataKeys('')) };
  }]
];

describe.each(subjects)('%s store', (_, db, store, keeps, create) => {
  describe.each([['reported', true], ['not reported yet', false]])('after the connection is dropped (%s)', (__, notify) => {
    it('writes through a new connection', async () => {
      const subject = create();
      await subject.write('a');
      fake.cut(notify);
      await subject.write('b');
      expect(fake.rows(db, store)).toHaveLength(2);
      expect(openDB).toHaveBeenCalledTimes(2);
    });

    it('reads through a new connection', async () => {
      const subject = create();
      await subject.write('a');
      fake.cut(notify);
      // The local data reader takes its key range from the browser.
      vi.stubGlobal('IDBKeyRange', { bound: () => undefined });
      expect(await subject.read()).toBe(1);
      expect(openDB).toHaveBeenCalledTimes(2);
    });

    it('does not apply a write again that was cut in the middle', async () => {
      const subject = create();
      await subject.write('a');
      let writes = 0;
      fake.onWrite = () => { writes++; fake.onWrite = () => { writes++; }; fake.cut(notify); };
      if (keeps) await subject.write('b');
      else await expect(subject.write('b')).rejects.toMatchObject({ name: 'AbortError' });
      expect(writes).toBe(1);
      expect(fake.rows(db, store)).toHaveLength(1);
      await subject.write('c');
      expect(fake.rows(db, store)).toHaveLength(keeps ? 3 : 2);
    });
  });

  it('opens again after a failed open', async () => {
    vi.mocked(openDB).mockRejectedValueOnce(new DOMException('cannot open', 'UnknownError'));
    const subject = create();
    await subject.write('a').catch(() => undefined);
    await subject.write('b');
    expect(fake.rows(db, store)).toHaveLength(keeps ? 2 : 1);
  });
});

it('fails a placement edit instead of making it in memory when the local data cannot be opened again', async () => {
  const row = { id: 'p1' };
  fake.seed('mobile-local-data-v1', 'placements', row.id, row);
  const data = createMobileLocalDataStore();
  expect(await data.listPlacements()).toEqual([row]);
  fake.cut(true);
  vi.mocked(openDB).mockRejectedValueOnce(new DOMException('cannot open', 'UnknownError'));
  await expect(data.removePlacement(row.id)).rejects.toMatchObject({ name: 'UnknownError' });
  expect(await data.listPlacements()).toEqual([row]);
  await data.removePlacement(row.id);
  expect(await data.listPlacements()).toEqual([]);
});
