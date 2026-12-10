import { describe, expect, it } from 'vitest';
import { createSerialQueue } from '../serial-queue.js';

describe('createSerialQueue', () => {
  it('runs tasks one at a time and keeps going after a failure', async () => {
    const enqueue = createSerialQueue();
    const order: string[] = [];
    let release!: () => void;
    const first = enqueue(() => new Promise<string>(resolve => { release = () => { order.push('first'); resolve('a'); }; }));
    const failed = enqueue(async () => { order.push('failed'); throw new Error('boom'); });
    const third = enqueue(async () => { order.push('third'); return 'c'; });
    await Promise.resolve();
    expect(order).toEqual([]);
    release();
    await expect(first).resolves.toBe('a');
    await expect(failed).rejects.toThrow('boom');
    await expect(third).resolves.toBe('c');
    expect(order).toEqual(['first', 'failed', 'third']);
  });
});
