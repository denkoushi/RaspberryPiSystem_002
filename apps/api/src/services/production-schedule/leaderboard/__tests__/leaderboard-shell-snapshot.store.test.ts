import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createInMemoryLeaderboardShellSnapshotStore } from '../leaderboard-shell-snapshot.store.js';

describe('leaderboard-shell-snapshot.store', () => {
  it('partialOrdering の snapshot に続きを追記できる', () => {
    const store = createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 10_000 });
    const snapshotId = store.create({
      orderedRowIds: ['a', 'b'],
      partialOrdering: true,
      filterFingerprint: 'fp',
      generationToken: 'gen',
      locationKey: 'loc',
      siteKey: undefined
    });

    store.appendSnapshotOrderingChunk(snapshotId, ['c', 'd'], false);

    expect(store.get(snapshotId)).toMatchObject({
      orderedRowIds: ['a', 'b', 'c', 'd'],
      partialOrdering: true
    });
  });

  it('mergeFullyCompleted=true のとき partialOrdering を閉じる', () => {
    const store = createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 10_000 });
    const snapshotId = store.create({
      orderedRowIds: ['a'],
      partialOrdering: true,
      filterFingerprint: 'fp',
      generationToken: 'gen',
      locationKey: 'loc',
      siteKey: 'site'
    });

    store.appendSnapshotOrderingChunk(snapshotId, ['b'], true);

    expect(store.get(snapshotId)).toMatchObject({
      orderedRowIds: ['a', 'b'],
      partialOrdering: false
    });
  });

  describe('idleTtlMs', () => {
    const record = {
      orderedRowIds: ['a'], partialOrdering: false, filterFingerprint: 'fp',
      generationToken: 'gen', locationKey: 'loc', siteKey: 'site'
    };
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('drops an unread snapshot after the idle time and leaves the others at the default lifetime', () => {
      const store = createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 300_000 });
      const idle = store.create({ ...record, idleTtlMs: 60_000 });
      const regular = store.create(record);
      vi.advanceTimersByTime(60_001);
      expect(store.get(idle)).toBeUndefined();
      vi.advanceTimersByTime(239_999);
      expect(store.get(regular)).toBeDefined();
      vi.advanceTimersByTime(1);
      expect(store.get(regular)).toBeUndefined();
    });

    it('extends the idle time on every read but never past the default lifetime', () => {
      const store = createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 300_000 });
      const snapshotId = store.create({ ...record, idleTtlMs: 60_000 });
      for (let elapsed = 50_000; elapsed <= 300_000; elapsed += 50_000) {
        vi.advanceTimersByTime(50_000);
        expect(store.get(snapshotId)).toBeDefined();
      }
      vi.advanceTimersByTime(1);
      expect(store.get(snapshotId)).toBeUndefined();
    });
  });
});
