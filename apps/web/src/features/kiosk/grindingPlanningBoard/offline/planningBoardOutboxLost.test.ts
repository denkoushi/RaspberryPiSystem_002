import { openDB } from 'idb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { reportKioskException } from '../../errorTelemetry';

import { createPlanningBoardOutbox } from './planningBoardOutbox';

vi.mock('idb', () => ({ openDB: vi.fn() }));
vi.mock('../../../../api/http', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../errorTelemetry', () => ({ reportKioskException: vi.fn() }));

const get = vi.fn();
const put = vi.fn();
const lost = (name = 'UnknownError') => new DOMException('Failed to read large IndexedDB value', name);
const read = async () => {
  const result = createPlanningBoardOutbox('d', { send: vi.fn(), changed: vi.fn(), canSend: vi.fn(), current: vi.fn() }).read();
  result.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1000);
  return result;
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.mocked(openDB).mockResolvedValue({ get, put } as unknown as Awaited<ReturnType<typeof openDB>>);
});
afterEach(() => { vi.useRealTimers(); });

it.each(['UnknownError', 'NotReadableError'])('starts over when the record stays damaged (%s)', async name => {
  get.mockRejectedValue(lost(name));
  await expect(read()).resolves.toEqual({ sequence: 0, operations: [], bases: {} });
  expect(put).toHaveBeenCalledExactlyOnceWith('devices', { sequence: 0, operations: [], bases: {} }, 'd');
  expect(reportKioskException).toHaveBeenCalledExactlyOnceWith('window_error', new Error('Planning board outbox lost'));
});
it('keeps the record when the second read succeeds', async () => {
  const data = { sequence: 4, operations: [], bases: {} };
  get.mockRejectedValueOnce(lost()).mockResolvedValue(data);
  await expect(read()).resolves.toEqual(data);
  expect(put).not.toHaveBeenCalled();
});
it('keeps the record when the database itself is unavailable', async () => {
  get.mockRejectedValue(new DOMException('closing', 'InvalidStateError'));
  await expect(read()).rejects.toMatchObject({ name: 'InvalidStateError' });
  expect(put).not.toHaveBeenCalled();
});
