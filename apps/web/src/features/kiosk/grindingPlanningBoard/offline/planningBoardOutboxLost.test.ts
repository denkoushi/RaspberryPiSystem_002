import { openDB } from 'idb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { reportKioskException } from '../../errorTelemetry';

import { createPlanningBoardOutbox } from './planningBoardOutbox';

vi.mock('idb', () => ({ openDB: vi.fn() }));
vi.mock('../../../../api/http', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../errorTelemetry', () => ({ reportKioskException: vi.fn() }));

const get = vi.fn();
const marker = vi.fn();
const put = vi.fn();
const remove = vi.fn();
const lost = (name = 'UnknownError') => new DOMException('Failed to read large IndexedDB value', name);
const empty = { sequence: 0, operations: [], bases: {} };
// Like idb, `done` rejects whenever a read fails. Vitest fails the run when nobody handles it.
const transaction = () => {
  let fail!: (error: unknown) => void, finish!: () => void;
  const done = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
  return {
    done,
    store: {
      get: async (key: string) => {
        if (key === 'outbox-version:d') { try { return await marker(); } catch (error) { fail(error); throw error; } }
        try { const value = await get(key); finish(); return value; } catch (error) { fail(error); throw error; }
      },
      getAllKeys: async () => ['outbox-board:d:old', 'outbox-board:another:keep', 'd'],
      delete: remove,
      getKey: async (key: string) => { setTimeout(finish); return key; },
      put: async (...args: unknown[]) => {
        try { await put(...args); } catch (error) { fail(error); throw error; }
      }
    }
  };
};
const read = async () => {
  const result = createPlanningBoardOutbox('d', { send: vi.fn(), changed: vi.fn(), canSend: vi.fn(), current: vi.fn() }).read();
  result.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(16_000);
  return result;
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.mocked(openDB).mockResolvedValue({ transaction } as unknown as Awaited<ReturnType<typeof openDB>>);
});
afterEach(() => { vi.useRealTimers(); });

it.each(['UnknownError', 'NotReadableError'])('starts over when the record stays damaged (%s)', async name => {
  get.mockRejectedValue(lost(name));
  await expect(read()).resolves.toEqual(empty);
  expect(get).toHaveBeenCalledTimes(5);
  expect(remove).toHaveBeenCalledExactlyOnceWith('outbox-board:d:old');
  expect(put).toHaveBeenCalledTimes(2);
  expect(put).toHaveBeenCalledWith(expect.any(String), 'outbox-version:d');
  expect(put).toHaveBeenCalledWith(empty, 'd');
  expect(reportKioskException).toHaveBeenCalledExactlyOnceWith('window_error', new Error('Planning board outbox lost'));
});
it.each([1, 4])('keeps the record when it becomes readable after %i failures', async failures => {
  const data = { sequence: 4, operations: [], bases: {} };
  for (let i = 0; i < failures; i += 1) get.mockRejectedValueOnce(lost());
  get.mockResolvedValue(data);
  await expect(read()).resolves.toEqual(data);
  expect(put).not.toHaveBeenCalled();
  expect(reportKioskException).not.toHaveBeenCalled();
});
it('reads the record when only its marker is damaged', async () => {
  const data = { sequence: 4, operations: [], bases: {} };
  marker.mockRejectedValue(lost());
  get.mockResolvedValue(data);
  const box = createPlanningBoardOutbox('d', { send: vi.fn(), changed: vi.fn(), canSend: vi.fn(), current: vi.fn() });
  await expect(box.read()).resolves.toEqual(data);
  expect(put.mock.calls).toEqual([[expect.any(String), 'outbox-version:d'], [{ ...data, format: 2 }, 'd']]);
  // Until the marker can be written, nothing tells whether the record changed, so every poll reads it.
  put.mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
  get.mockResolvedValue({ ...data, sequence: 5 });
  await expect(box.read()).resolves.toMatchObject({ sequence: 5 });
});
it('keeps the record when the database itself is unavailable', async () => {
  get.mockRejectedValue(new DOMException('closing', 'InvalidStateError'));
  await expect(read()).rejects.toMatchObject({ name: 'InvalidStateError' });
  expect(put).not.toHaveBeenCalled();
});
it('passes on a failure to start over', async () => {
  get.mockRejectedValue(lost());
  put.mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
  await expect(read()).rejects.toMatchObject({ name: 'QuotaExceededError' });
  expect(reportKioskException).not.toHaveBeenCalled();
});
