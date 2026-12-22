import { openDB } from 'idb';
import { vi } from 'vitest';

import { resetPlanningBoardSnapshotDbForTests } from './planningBoardSnapshotStore';

import type { BoardSnapshot } from './planningBoardSnapshotStore';

export function mockSnapshotDb() {
  void resetPlanningBoardSnapshotDbForTests();
  const snapshots = new Map<string, BoardSnapshot & { devicePartition: string; origin: string; siteKey: string }>();
  const lastDisplayed = new Map<string, { current: string; previous?: string; siteKey: string }>();
  let serial = 0;
  const randomUUID = () => String(++serial);
  const devices = new Map<string, number>();
  const digest = vi.fn(async (_algorithm: string, bytes: Uint8Array) => {
    const input = bytes.toString();
    if (!devices.has(input)) devices.set(input, devices.size + 1);
    return new Uint8Array(32).fill(devices.get(input)!).buffer;
  });
  vi.stubGlobal('crypto', { ...crypto, randomUUID, subtle: { digest } });
  const beforePut = vi.fn();
  const transaction = vi.fn((_stores, mode) => {
    const staged = { snapshots: new Map(snapshots), lastDisplayed: new Map(lastDisplayed) };
    let aborted = false;
    return {
      objectStore(name: keyof typeof staged) {
        const map: Map<string, unknown> = staged[name];
        return {
          get: async (id: string) => {
            if (lost.has(id)) { aborted = true; throw new DOMException('Failed to read large IndexedDB value', 'UnknownError'); }
            return structuredClone(map.get(id));
          },
          getAllKeys: async () => Array.from(map.keys()),
          getKey: async (id: string) => map.has(id) ? id : undefined,
          put: async (value: unknown, id: string) => { beforePut(name); map.set(id, structuredClone(value)); },
          delete: async (id: string) => map.delete(id)
        };
      },
      abort() { aborted = true; },
      get done() {
        if (!aborted && mode === 'readwrite') {
          snapshots.clear(); lastDisplayed.clear();
          staged.snapshots.forEach((v, k) => snapshots.set(k, v));
          staged.lastDisplayed.forEach((v, k) => lastDisplayed.set(k, v));
        }
        return Promise.resolve();
      }
    };
  });
  const outboxDevices = new Map<string, unknown>();
  const outboxDb = {
    get: async (_store: string, id: string) => structuredClone(outboxDevices.get(id)),
    transaction: (_store: string, mode?: string) => {
      const staged = new Map(outboxDevices);
      let aborted = false;
      return {
        store: {
          get: async (id: string) => structuredClone(staged.get(id)),
          put: async (value: unknown, id: string) => { staged.set(id, structuredClone(value)); }
        },
        abort() { aborted = true; },
        get done() {
          if (!aborted && mode === 'readwrite') {
            outboxDevices.clear();
            staged.forEach((v, k) => outboxDevices.set(k, v));
          }
          return Promise.resolve();
        }
      };
    },
    close: vi.fn()
  };
  // Chromium fails the whole transaction which reads a damaged value.
  const lost = new Set<string>();
  const stores: Record<string, Map<string, unknown>> = { snapshots, lastDisplayed };
  const snapshotDb = {
    transaction, close: vi.fn(),
    get: async (name: string, id: string) => {
      if (lost.has(id)) throw new DOMException('Failed to read large IndexedDB value', 'UnknownError');
      return structuredClone(stores[name].get(id));
    },
    getAllKeys: async (name: string) => Array.from(stores[name].keys())
  };
  vi.mocked(openDB).mockImplementation(async (name) =>
    (name === 'kiosk-planning-board-outbox' ? outboxDb : snapshotDb) as unknown as Awaited<ReturnType<typeof openDB>>);
  const current = () => snapshots.get([...lastDisplayed.values()][0]!.current)!;
  return { snapshots, lastDisplayed, lost, transaction, beforePut, current, digest };
}
