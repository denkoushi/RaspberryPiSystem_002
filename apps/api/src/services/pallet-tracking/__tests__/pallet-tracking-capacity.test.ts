import { describe, expect, it, vi } from 'vitest';

import { PalletTrackingCapacity } from '../pallet-tracking-capacity.js';

describe('PalletTrackingCapacity', () => {
  it('deletes the oldest frames down to 90% instead of refusing, and warns at most hourly', async () => {
    let now = 0;
    const warn = vi.fn();
    const pruneOldest = vi.fn(async (bytes: number) => bytes + 10);
    const capacity = new PalletTrackingCapacity({ now: () => now, maxBytes: 1000, aggregate: async () => 990, warn, pruneOldest });
    expect(await capacity.reserve(50)).toBe(true);
    // 990 + 50 - 900 = 140 を空ける
    expect(pruneOldest).toHaveBeenCalledWith(140);
    expect(warn).toHaveBeenCalledTimes(1);
    now = 30_000;
    expect(await capacity.reserve(50)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });
  it('refuses only when nothing could be freed', async () => {
    const capacity = new PalletTrackingCapacity({ now: () => 0, maxBytes: 1000, aggregate: async () => 1000, warn: vi.fn(), pruneOldest: async () => 0 });
    expect(await capacity.reserve(10)).toBe(false);
  });
});
