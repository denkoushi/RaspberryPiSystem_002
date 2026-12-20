import { vi } from 'vitest';

import type { ImageMeta } from './kioskImageIndexedDb';

function store<T>(rows: Map<string, T>) {
  return {
    get: async (key: string) => rows.get(key),
    put: async (value: T, key: string) => rows.set(key, value),
    delete: async (key: string) => rows.delete(key),
    getAll: async () => [...rows.values()],
    getAllKeys: async () => [...rows.keys()]
  };
}

export const rows = new Map<string, ImageMeta>();
export const blobs = new Map<string, Blob>();
const stores = { meta: store(rows), blobs: store(blobs) };
export const db = {
  close: vi.fn(),
  transaction: vi.fn((names: string | string[]) => ({
    store: names === 'meta' ? stores.meta : undefined,
    objectStore: (name: keyof typeof stores) => {
      if (!names.includes(name)) throw new Error('Store outside transaction');
      return stores[name];
    },
    done: Promise.resolve()
  }))
};
