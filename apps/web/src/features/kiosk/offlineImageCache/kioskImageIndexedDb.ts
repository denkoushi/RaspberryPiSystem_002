import { deleteDB, openDB } from 'idb';

import { normalizeImagePath, parseImageEtag } from './kioskImageCachePolicy';

import type { DBSchema, IDBPDatabase } from 'idb';

export const MAX_IMAGE_BYTES = 256 * 1024 * 1024;
export const MAX_IMAGE_ENTRIES = 512;

type Identity = { origin: string; devicePartition: string; path: string };
export type ImageMeta = Identity & {
  schemaVersion: 1;
  etag: string | null;
  byteLength: number;
  contentType: string;
  updatedAt: number;
  lastAccessedAt: number;
};

interface ImageDb extends DBSchema {
  meta: { key: string; value: ImageMeta };
  blobs: { key: string; value: Blob };
}

function keyOf({ origin, devicePartition, path }: Identity) {
  return JSON.stringify([origin, devicePartition, path]);
}

function valid(record: ImageMeta | undefined, key: string): record is ImageMeta {
  return record?.schemaVersion === 1 && typeof record.origin === 'string' &&
    typeof record.devicePartition === 'string' && /^[a-f0-9]{64}$/.test(record.devicePartition) &&
    typeof record.path === 'string' && !!record.path && normalizeImagePath(record.path) === record.path &&
    keyOf(record) === key &&
    (record.etag === null || !!parseImageEtag(record.etag)) &&
    Number.isSafeInteger(record.byteLength) && record.byteLength > 0 && !('blob' in record) &&
    typeof record.contentType === 'string' && Number.isFinite(record.updatedAt) && Number.isFinite(record.lastAccessedAt);
}

export async function imageIdentity(clientKey: string, path: string): Promise<Identity | null> {
  try {
    if (!clientKey || !globalThis.crypto?.subtle || !globalThis.indexedDB) return null;
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(clientKey));
    const devicePartition = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    return { origin: window.location.origin, devicePartition, path: normalizeImagePath(path) };
  } catch {
    return null;
  }
}

const DB_NAME = 'kiosk-image-local-cache';
let dbPromise: Promise<IDBPDatabase<ImageDb>> | undefined;

function openImages() {
  if (dbPromise) return dbPromise;
  const release = () => {
    if (dbPromise === opening) dbPromise = undefined;
  };
  const opening = openDB<ImageDb>(DB_NAME, 1, {
    upgrade(db) {
      db.createObjectStore('meta');
      db.createObjectStore('blobs');
    },
    blocking() {
      release();
      void opening.then(db => db.close());
    },
    terminated: release
  });
  dbPromise = opening;
  void opening.catch(release);
  return opening;
}

async function closeImages() {
  const pending = dbPromise;
  dbPromise = undefined;
  (await pending?.catch(() => undefined))?.close();
}

export { closeImages as resetKioskImageDbForTests };

export async function clearKioskImageLocalCache(): Promise<boolean> {
  try {
    await closeImages();
    // One browser profile serves one kiosk, so delete the entire database.
    await deleteDB(DB_NAME);
    return true;
  } catch {
    return false;
  }
}

export async function readImage(identity: Identity, current: () => boolean) {
  try {
    if (!current()) return;
    const db = await openImages();
    if (!current()) return;
    const key = keyOf(identity);
    const tx = db.transaction(['meta', 'blobs']);
    const [meta, blob] = await Promise.all([
      tx.objectStore('meta').get(key), tx.objectStore('blobs').get(key), tx.done
    ]);
    if (valid(meta, key) && blob instanceof Blob && blob.size === meta.byteLength && blob.type === meta.contentType) {
      return { ...meta, blob };
    }
  } catch {
    return undefined;
  }
}

function evictionKeys(
  records: ImageMeta[], keys: string[], blobKeys: string[], next: ImageMeta, maxBytes: number, maxEntries: number
) {
  const keep = keyOf(next);
  const orphaned = new Set(blobKeys);
  const remove: string[] = [];
  const candidates: ImageMeta[] = [];
  let bytes = next.byteLength;
  records.forEach((row, i) => {
    const key = keys[i]!;
    const hasBlob = orphaned.delete(key);
    if (key === keep) return;
    if (!hasBlob || !valid(row, key)) {
      remove.push(key);
      return;
    }
    candidates.push(row);
    bytes += row.byteLength;
  });
  orphaned.delete(keep);
  remove.push(...orphaned);
  candidates.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt || a.updatedAt - b.updatedAt);
  let count = candidates.length + 1;
  for (const row of candidates) {
    if (bytes <= maxBytes && count <= maxEntries) break;
    remove.push(keyOf(row));
    bytes -= row.byteLength;
    count--;
  }
  return remove;
}

type Update = 'delete' | 'touch' | { blob: Blob; etag: string | null };

export async function updateImage(
  identity: Identity, update: Update, current: () => boolean,
  { maxBytes = MAX_IMAGE_BYTES, maxEntries = MAX_IMAGE_ENTRIES } = {}
) {
  try {
    if (!current() || (typeof update === 'object' && update.blob.size > maxBytes)) return;
    const db = await openImages();
    if (!current()) return;
    const key = keyOf(identity);
    if (update === 'touch') {
      const tx = db.transaction('meta', 'readwrite');
      const touch = async () => {
        const row = await tx.store.get(key);
        if (current() && valid(row, key)) return tx.store.put({ ...row, lastAccessedAt: Date.now() }, key);
      };
      await Promise.all([touch(), tx.done]);
      return;
    }
    const tx = db.transaction(['meta', 'blobs'], 'readwrite');
    const meta = tx.objectStore('meta');
    const blobs = tx.objectStore('blobs');
    const remove = (k: string) => Promise.all([meta.delete(k), blobs.delete(k)]);
    const mutate = async () => {
      if (update === 'delete') return remove(key);
      const [records, keys, blobKeys] = await Promise.all([meta.getAll(), meta.getAllKeys(), blobs.getAllKeys()]);
      if (!current()) return;
      const now = Date.now();
      const { origin, devicePartition, path } = identity;
      const next: ImageMeta = {
        origin, devicePartition, path, schemaVersion: 1, etag: update.etag,
        byteLength: update.blob.size, contentType: update.blob.type, updatedAt: now, lastAccessedAt: now
      };
      if (!valid(next, key)) return;
      const expired = evictionKeys(records, keys, blobKeys, next, maxBytes, maxEntries);
      await Promise.all([...expired.map(remove), meta.put(next, key), blobs.put(update.blob, key)]);
    };
    await Promise.all([mutate(), tx.done]);
  } catch {
    // Storage is optional, including when quota or browser permissions change.
  }
}
