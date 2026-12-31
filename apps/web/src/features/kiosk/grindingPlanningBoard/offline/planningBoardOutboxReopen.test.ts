import { openDB } from 'idb';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createPlanningBoardOutbox } from './planningBoardOutbox';

import type { Confirmed, OutboxData } from './planningBoardOutbox';

vi.mock('idb', () => ({ openDB: vi.fn() }));
vi.mock('../../../../api/http', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../errorTelemetry', () => ({ reportKioskException: vi.fn() }));

const base = { devicePartition: 'd', siteKey: 's', plant: 'sendai', scheduleSource: 'both', category: 'grinding',
  board: { siteKey: 's', sourceRevision: 'v1', items: [{ itemId: 'a', itemRevision: 'r1' }] } } as unknown as Confirmed;
const rank = { ...base, targetIds: ['a'], operationType: 'rank' as const,
  payload: { sourceRevision: 'v1', itemId: 'a', itemRevision: 'r1', laneRevisions: { x: 'l1' }, alternateRank: 3 } };
const result = { sourceRevision: 'v2', laneRevisions: { x: 'l2' }, items: [{ itemId: 'a', itemRevision: 'r2', version: 2 }] };
const send = vi.fn();
const create = () => createPlanningBoardOutbox('d', { send, changed: vi.fn(), canSend: async () => true, current: () => true });

let stored: Map<string, unknown>;
let connections: { cut(notify: boolean): void; close: ReturnType<typeof vi.fn> }[];
/** Called on every put. Lets a test drop the connection in the middle of a write. */
let onPut: () => void;
let onGet: (key: string) => void;

// Like a browser: a dropped connection aborts what is running and refuses every new transaction.
function connect(terminated?: () => void) {
  let open = true;
  const aborts = new Set<() => void>();
  const connection = {
    close: vi.fn(() => { open = false; }),
    cut(notify: boolean) {
      open = false;
      aborts.forEach(abort => abort());
      if (notify) terminated?.();
    }
  };
  connections.push(connection);
  return {
    close: connection.close,
    transaction() {
      if (!open) throw new DOMException('The database connection is closing.', 'InvalidStateError');
      const next = new Map(stored);
      let aborted = false, wrote = false;
      const abort = () => { aborted = true; };
      aborts.add(abort);
      const check = () => { if (aborted) throw new DOMException('The transaction was aborted.', 'AbortError'); };
      return {
        abort,
        get done() {
          return Promise.resolve().then(() => {
            check();
            aborts.delete(abort);
            if (wrote) stored = next;
          });
        },
        store: {
          get: async (key: string) => { onGet(key); check(); return structuredClone(next.get(key)); },
          getKey: async (key: string) => { check(); return next.has(key) ? key : undefined; },
          delete: async (key: string) => { check(); wrote = true; next.delete(key); },
          put: async (value: unknown, key: string) => { onPut(); check(); wrote = true; next.set(key, structuredClone(value)); }
        }
      };
    }
  };
}
const cut = (notify: boolean) => connections.at(-1)!.cut(notify);
const queue = () => (stored.get('d') as OutboxData).operations;

beforeEach(() => {
  stored = new Map();
  connections = [];
  onPut = () => undefined;
  onGet = () => undefined;
  send.mockReset().mockResolvedValue(result);
  vi.mocked(openDB).mockReset().mockImplementation((async (_: string, __: number, options: { terminated?: () => void }) =>
    connect(options.terminated)) as unknown as typeof openDB);
});

describe.each([['reported', true], ['not reported yet', false]])('after the connection is dropped (%s)', (_, notify) => {
  it.each<[string, (box: ReturnType<typeof create>) => Promise<unknown>]>([
    ['read', box => box.read()],
    ['commit', box => box.savePairs('s', [])],
    ['enqueue', box => box.enqueue(rank)],
    ['replay', box => box.replay()],
    ['savePairParts', box => box.savePairParts('s', 'sendai', [])],
    ['readPairParts', box => box.readPairParts('s', 'sendai')]
  ])('%s opens it again', async (__, run) => {
    const box = create();
    await box.read();
    cut(notify);
    await run(box);
    await box.read();
    expect(openDB).toHaveBeenCalledTimes(2);
  });

  it('keeps an edit stored before and sends it once', async () => {
    const box = create();
    await box.enqueue(rank);
    const [{ operationId }] = queue();
    cut(notify);
    expect((await box.read()).operations.map(op => op.operationId)).toEqual([operationId]);
    await box.replay();
    await box.replay();
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toMatchObject({ operationId });
    expect(queue()).toEqual([]);
  });

  it('stores the reply when the connection drops while sending', async () => {
    const box = create();
    await box.enqueue(rank);
    send.mockImplementation(async () => { cut(notify); return result; });
    await box.replay();
    await box.replay();
    expect(send).toHaveBeenCalledOnce();
    expect(queue()).toEqual([]);
  });
});

it.each([true, false])('opens again when dropped while waiting to read a damaged value again (reported=%s)', async notify => {
  const box = create();
  await box.enqueue(rank);
  const late = create();
  onGet = key => {
    if (key !== 'd') return;
    onGet = () => undefined;
    throw new DOMException('cut short', 'UnknownError');
  };
  vi.useFakeTimers();
  try {
    const read = late.read();
    void read.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    cut(notify);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await read).operations).toHaveLength(1);
    expect(openDB).toHaveBeenCalledTimes(3);
  } finally { vi.useRealTimers(); }
});

it('opens again after a failed open', async () => {
  vi.mocked(openDB).mockRejectedValueOnce(new DOMException('cannot open', 'UnknownError'));
  const box = create();
  await expect(box.read()).rejects.toMatchObject({ name: 'UnknownError' });
  await box.enqueue(rank);
  expect(queue()).toHaveLength(1);
});

it('stays closed for a late read or write', async () => {
  const box = create();
  await box.read();
  await box.close();
  expect(connections[0].close).toHaveBeenCalledOnce();
  await expect(box.read()).rejects.toMatchObject({ name: 'InvalidStateError' });
  await expect(box.enqueue(rank)).rejects.toMatchObject({ name: 'InvalidStateError' });
  await expect(box.readPairParts('s', 'sendai')).rejects.toMatchObject({ name: 'InvalidStateError' });
  expect(openDB).toHaveBeenCalledOnce();
});

it('closes a connection that was still opening', async () => {
  const box = create();
  const late = box.read().catch(() => undefined);
  await box.close();
  await late;
  expect(connections[0].close).toHaveBeenCalledOnce();
});

it.each([true, false])('fails a write cut in the middle without applying it again (reported=%s)', async notify => {
  const box = create();
  await box.read();
  onPut = () => { onPut = () => undefined; cut(notify); };
  await expect(box.enqueue(rank)).rejects.toMatchObject({ name: 'AbortError' });
  expect(stored.has('d')).toBe(false);
  expect(openDB).toHaveBeenCalledOnce();
  await box.enqueue(rank);
  expect(queue()).toHaveLength(1);
});
