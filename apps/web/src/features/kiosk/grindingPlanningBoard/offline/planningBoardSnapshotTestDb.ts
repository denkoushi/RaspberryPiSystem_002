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
          get: async (id: string) => structuredClone(map.get(id)),
          getAllKeys: async () => Array.from(map.keys()),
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
  vi.mocked(openDB).mockResolvedValue({ transaction, close: vi.fn() } as unknown as Awaited<ReturnType<typeof openDB>>);
  const current = () => snapshots.get([...lastDisplayed.values()][0]!.current)!;
  return { snapshots, lastDisplayed, transaction, beforePut, current, digest };
}
