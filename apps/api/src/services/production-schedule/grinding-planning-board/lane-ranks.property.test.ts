import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { MAX_ALTERNATE_RANK as max } from '@raspi-system/shared-types';
import { gappedOrderRanks, placementRanks } from './lane-ranks.js';

const bar = (alternateRank: number | null, index: number) => ({ itemId: String(index), alternateRank });
const id = (item: ReturnType<typeof bar>) => item.itemId;

it('preserves splice order, ties and the unranked tail through successive moves', () => {
  const initial = fc.oneof(
    fc.integer({ min: 1, max: 200 }).map(n => Array.from({ length: n }, (_, i) => i + 1)),
    fc.array(fc.oneof(fc.constant(null), fc.integer({ min: 1, max: 20 }), fc.integer({ min: 1, max })),
      { minLength: 1, maxLength: 200 }));
  const moves = fc.array(fc.tuple(fc.nat(), fc.nat(), fc.nat(24)), { minLength: 1, maxLength: 30 });
  fc.assert(fc.property(initial, moves, (values, operations) => {
    let lane = [...values].sort((a, b) => (a ?? Infinity) - (b ?? Infinity)).map(bar);
    for (const [source, target, extra] of operations) {
      const expected = [...lane];
      const group = expected.splice(source % lane.length, extra + 1);
      const at = target % (expected.length + 1);
      expected.splice(at, 0, ...group);
      const moved = new Set(group.map(id));
      const ranks = gappedOrderRanks(expected, moved, source);
      let rewritten = 0;
      const updated = new Map(expected.map((item, i) => {
        const rank = ranks[i]!;
        if (rank !== item.alternateRank) {
          if (item.alternateRank !== null && !moved.has(id(item))) rewritten++;
          expect(rank).toBeGreaterThanOrEqual(11);
          expect(rank).toBeLessThanOrEqual(max);
        }
        if (i >= at + group.length && item.alternateRank === null) expect(rank).toBeNull();
        return [item.itemId, rank] as const;
      }));
      if (rewritten > 100) {
        const numbered = ranks.filter((n): n is number => n !== null);
        expect(numbered[0]).toBeGreaterThanOrEqual(1 << 20);
        expect(numbered.every((n, i) => n === numbered[0]! + i * 65536)).toBe(true);
      }
      lane = lane.map(item => ({ ...item, alternateRank: updated.get(id(item))! }))
        .sort((a, b) => (a.alternateRank ?? Infinity) - (b.alternateRank ?? Infinity) || Number(id(a)) - Number(id(b)));
      expect(lane.map(id)).toEqual(expected.map(id));
    }
  }));
});

it('shrinks the gap to fit a long band below the rank limit', () => {
  const lane = Array.from({ length: 40000 }, (_, i) => bar(i + 1, i));
  const ranks = gappedOrderRanks(lane, new Set(['1']), 7);
  const gap = ranks[1]! - ranks[0]!;
  expect(gap).toBeLessThan(65536);
  expect(gap).toBeGreaterThanOrEqual(64);
  expect(ranks[0]).toBe((1 << 20) + (7 * 7919) % gap);
  expect(ranks.at(-1)).toBeLessThanOrEqual(max);
});

it('spreads once and keeps 50 more insertions after the same bar local', () => {
  const lane = Array.from({ length: 260 }, (_, i) => bar(i + 1, i));
  for (let i = 0; i <= 50; i++) {
    const direct = placementRanks(lane[2]!.alternateRank, lane[3]!.alternateRank, 1);
    const inserted = bar(direct?.[0] ?? null, 260 + i);
    lane.splice(3, 0, inserted);
    if (direct) continue;
    const ranks = gappedOrderRanks(lane, new Set([id(inserted)]), i + 1);
    if (!i) expect(ranks[0]).toBe((1 << 20) + 7919);
    else expect(lane.filter((item, j) => item.alternateRank !== ranks[j]).length).toBeLessThanOrEqual(16);
    lane.forEach((item, j) => { item.alternateRank = ranks[j]!; });
  }
});

it('moves the fewer tied siblings aside instead of spreading', () => {
  const lane = Array.from({ length: 40 }, (_, i) => bar(i < 30 ? 1 << 20 : (1 << 20) + (i - 29) * 65536, i));
  lane.splice(12, 0, bar(null, 40));
  const ranks = gappedOrderRanks(lane, new Set(['40']), 1);
  expect(lane.filter((item, i) => item.alternateRank !== ranks[i])).toHaveLength(13);
  expect(ranks[12]).toBeGreaterThan(ranks[11]!);
  expect(ranks[13]).toBeGreaterThan(ranks[12]!);
});

it.each([
  ['places a long group in one gap', 25, 0],
  ['widens past 16 bars before renumbering the lane', 1, 36]
] as const)('%s', (_, count, dense) => {
  // A lane of 400 spaced bars, optionally with a run of consecutive ranks in the middle.
  const lane = Array.from({ length: 400 }, (_, i) => bar((1 << 20) + (i - Math.min(Math.max(i - 200, 0), dense)) * 65536 + Math.min(Math.max(i - 200, 0), dense), i));
  const at = 201 + dense / 2;
  const group = Array.from({ length: count }, (_, i) => bar(null, 400 + i));
  lane.splice(at, 0, ...group);
  const ranks = gappedOrderRanks(lane, new Set(group.map(id)), 1);
  const rewritten = lane.filter((item, i) => item.alternateRank !== null && item.alternateRank !== ranks[i]).length;
  expect(rewritten).toBeLessThanOrEqual(dense);
  expect(ranks.every((rank, i) => !i || rank > ranks[i - 1]!)).toBe(true);
});

it('takes the head numbered by older saves out of the crowded ranks', () => {
  const lane = Array.from({ length: 30 }, (_, i) => bar(i < 10 ? i + 1 : (1 << 20) + i * 65536, i));
  lane.splice(3, 0, bar(null, 30));
  const ranks = gappedOrderRanks(lane, new Set(['30']), 1);
  expect(ranks.slice(0, 11).every(rank => rank > 1 << 16)).toBe(true);
  expect(ranks.slice(11)).toEqual(lane.slice(11).map(item => item.alternateRank));
});
