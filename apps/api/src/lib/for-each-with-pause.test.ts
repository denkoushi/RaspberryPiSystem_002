import { describe, expect, it } from 'vitest';

import { forEachWithPause } from './for-each-with-pause.js';

describe('forEachWithPause', () => {
  it('全件を順に渡し、長い繰り返しの途中でほかの処理に譲る', async () => {
    const items = Array.from({ length: 1000 }, (_, i) => i);
    const seen: number[] = [];
    let seenWhenOtherRan = -1;
    setImmediate(() => { seenWhenOtherRan = seen.length; });

    await forEachWithPause(new Set(items), (item) => {
      const until = performance.now() + 0.05;
      while (performance.now() < until);
      seen.push(item);
    });

    expect(seen).toEqual(items);
    expect(seenWhenOtherRan).toBeGreaterThan(0);
    expect(seenWhenOtherRan).toBeLessThan(items.length);
  });
});
