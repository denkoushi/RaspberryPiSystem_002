import { describe, expect, it, vi } from 'vitest';

import { enqueueKeyedSave } from './partMeasurementSaveQueue';

describe('enqueueKeyedSave', () => {
  it('serializes one sheet while an independent sheet finishes and is removed', async () => {
    const queue = new Map<string, Promise<void>>();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const first = enqueueKeyedSave(queue, 'a', () => pending);
    const second = vi.fn(async () => 2);
    const next = enqueueKeyedSave(queue, 'a', second);
    const tail = queue.get('a');
    const other = enqueueKeyedSave(queue, 'b', async () => 3);
    await queue.get('b');
    expect(await other).toBe(3);
    expect(queue.has('b')).toBe(false);
    expect(second).not.toHaveBeenCalled();
    release();
    await first;
    expect(queue.get('a')).toBe(tail);
    expect(await next).toBe(2);
    await tail;
    expect(queue.size).toBe(0);
  });

  it.each(['throw', 'reject'])('reports %s to the caller without dropping queued retries', async failure => {
    const queue = new Map<string, Promise<void>>();
    const failed = enqueueKeyedSave(queue, 'a', () => {
      if (failure === 'throw') throw new Error('offline');
      return Promise.reject(new Error('offline'));
    });
    const events: number[] = [];
    const retry = enqueueKeyedSave(queue, 'a', async () => events.push(1));
    const last = enqueueKeyedSave(queue, 'a', async () => events.push(2));
    const tail = queue.get('a');
    await expect(failed).rejects.toThrow('offline');
    await Promise.all([retry, last, tail]);
    expect(events).toEqual([1, 2]);
    expect(queue.size).toBe(0);
  });
});
