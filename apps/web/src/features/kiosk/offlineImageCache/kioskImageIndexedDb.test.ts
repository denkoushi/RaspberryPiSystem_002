import { webcrypto } from 'node:crypto';

import { deleteDB, openDB } from 'idb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { blobs, db, rows } from './imageDbTestDouble';
import { MAX_IMAGE_BYTES, MAX_IMAGE_ENTRIES, clearKioskImageLocalCache, resetKioskImageDbForTests, imageIdentity, readImage, updateImage } from './kioskImageIndexedDb';

import type { ImageMeta } from './kioskImageIndexedDb';

vi.mock('idb', () => ({ openDB: vi.fn(), deleteDB: vi.fn() }));

const current = () => true;
const image = { blob: new Blob(['ab'], { type: 'image/png' }), etag: null };
const device = 'secret-device-name';
async function save(path: string, maxEntries = 3, maxBytes = 8) {
  const id = (await imageIdentity(device, path))!;
  await updateImage(id, image, current, { maxEntries, maxBytes });
  return id;
}

beforeEach(() => {
  vi.clearAllMocks();
  rows.clear();
  blobs.clear();
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('indexedDB', {});
  vi.mocked(openDB).mockResolvedValue(db as never);
});
afterEach(async () => {
  await resetKioskImageDbForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('partitions by origin and SHA-256 without persisting the client key', async () => {
  const id = await save('/api/storage/a?w=1920');
  expect(openDB).toHaveBeenCalledWith('kiosk-image-local-cache', 1, expect.any(Object));
  expect(id.devicePartition).toMatch(/^[a-f0-9]{64}$/);
  expect([...rows.keys()]).toEqual([JSON.stringify([window.location.origin, id.devicePartition, 'storage/a?w=1920'])]);
  expect(JSON.stringify([...rows])).not.toContain(device);
  expect(await readImage(id, current)).toMatchObject({ ...id, schemaVersion: 1, blob: image.blob, byteLength: 2, contentType: 'image/png' });
  expect(await readImage((await imageIdentity('other', id.path))!, current)).toBeUndefined();
  expect(await readImage({ ...id, origin: 'https://other' }, current)).toBeUndefined();
});

it('removes corrupt records, then evicts by LRU regardless of width, and skips oversized images', async () => {
  expect([MAX_IMAGE_BYTES, MAX_IMAGE_ENTRIES]).toEqual([268435456, 512]);
  let time = 1;
  vi.spyOn(Date, 'now').mockImplementation(() => time++);
  rows.set('broken', {} as ImageMeta);
  blobs.set('orphan', image.blob);
  await save('b');
  expect(rows.size).toBe(1);
  expect([...blobs.keys()]).toEqual([...rows.keys()]);
  const old = await save('a?w=1920');
  await save('a?w=4096');
  await updateImage(old, 'touch', current);
  await save('c');
  expect([...rows.values()].map(row => row.path)).toEqual(['a?w=1920', 'a?w=4096', 'c']);
  await save('d', 10, 4);
  expect([...rows.values()].map(row => row.path)).toEqual(['c', 'd']);
  expect([...blobs.keys()]).toEqual([...rows.keys()]);
  await save('huge', 10, 1);
  expect(rows.size).toBe(2);
});

it('treats unavailable storage, failed opens and stale scopes as misses', async () => {
  const id = (await imageIdentity(device, 'a'))!;
  vi.mocked(openDB).mockRejectedValueOnce(new Error('blocked'));
  expect(await readImage(id, current)).toBeUndefined();
  await updateImage(id, image, () => false);
  expect(rows.size).toBe(0);
  vi.stubGlobal('crypto', {});
  expect(await imageIdentity(device, 'a')).toBeNull();
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('indexedDB', undefined);
  expect(await imageIdentity(device, 'a')).toBeNull();
});

it('touches only metadata and replaces the same key on write', async () => {
  const id = await save('a');
  expect([...rows.values()][0]).not.toHaveProperty('blob');
  await updateImage(id, 'touch', current);
  expect(db.transaction).toHaveBeenLastCalledWith('meta', 'readwrite');
  const blob = new Blob(['new']);
  await updateImage(id, { blob, etag: null }, current);
  expect([...blobs.values()]).toEqual([blob]);
  expect(rows.size).toBe(1);
  expect(openDB).toHaveBeenCalledTimes(1);
});

it('rejects missing or inconsistent blobs and cleans up missing pairs', async () => {
  const id = await save('a');
  const key = [...rows.keys()][0]!;
  blobs.set(key, new Blob(['x'], { type: 'image/png' }));
  expect(await readImage(id, current)).toBeUndefined();
  blobs.delete(key);
  expect(await readImage(id, current)).toBeUndefined();
  await save('b');
  expect(rows.has(key)).toBe(false);
});

it('closes before deletion, tolerates failure and reopens on demand', async () => {
  await save('a');
  vi.mocked(deleteDB).mockRejectedValueOnce(new Error('blocked'));
  await clearKioskImageLocalCache();
  expect(db.close).toHaveBeenCalledTimes(1);
  expect(deleteDB).toHaveBeenCalledWith('kiosk-image-local-cache');
  expect(db.close.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(deleteDB).mock.invocationCallOrder[0]!);
  await save('b');
  expect(openDB).toHaveBeenCalledTimes(2);
});
