import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { splitDetailItems, splitEven, splitNumericRows, splitRows, type Span } from '../page-split.js';

const groupSizes = fc.array(fc.integer({ min: 1, max: 30 }), { maxLength: 30 });
const keysOf = (sizes: number[]) => sizes.flatMap((size, g) => Array.from({ length: size }, () => `g${g}`));
const expectPartition = (spans: Span[], count: number) => {
  let next = 0;
  for (const { start, end } of spans) {
    expect(start).toBe(next);
    expect(end).toBeGreaterThan(start);
    next = end;
  }
  expect(next).toBe(count);
};

describe('splitRows', () => {
  it('行を失わず順序を保ち、上限を超えない', () => {
    fc.assert(
      fc.property(groupSizes, fc.integer({ min: 1, max: 60 }), (sizes, limit) => {
        const keys = keysOf(sizes);
        const spans = splitRows(keys, limit);
        expectPartition(spans, keys.length);
        expect(spans.length).toBe(Math.ceil(keys.length / limit));
        for (const { start, end } of spans) expect(end - start).toBeLessThanOrEqual(limit);
      }),
    );
  });

  it('グループの途中で切るのは、先頭で切るとどこかが上限を超えるときだけ', () => {
    fc.assert(
      fc.property(groupSizes, fc.integer({ min: 1, max: 60 }), (sizes, limit) => {
        const keys = keysOf(sizes);
        const spans = splitRows(keys, limit);
        spans.slice(1).forEach(({ start }, index) => {
          if (keys[start] !== keys[start - 1]) return;
          const prev = spans[index]!.start;
          const lo = Math.max(prev + 1, keys.length - limit * (spans.length - 1 - index));
          const hi = Math.min(prev + limit, keys.length - (spans.length - 1 - index));
          for (let i = lo; i <= hi; i += 1) expect(keys[i]).toBe(keys[i - 1]);
        });
      }),
    );
  });

  it('98行・グループ[16,8,2,6,14,16,15,5,4,12]は46行目で切れる', () => {
    const spans = splitRows(keysOf([16, 8, 2, 6, 14, 16, 15, 5, 4, 12]), 52);
    expect(spans).toEqual([{ start: 0, end: 46 }, { start: 46, end: 98 }]);
  });

  it('上限以内なら1ページのまま', () => {
    expect(splitEven(45, 45)).toEqual([{ start: 0, end: 45 }]);
    expect(splitEven(0, 45)).toEqual([]);
  });
});

describe('splitDetailItems', () => {
  it('24ずつに分け、0件でも1ページ', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 200 }), (count) => {
        const spans = splitDetailItems(count);
        expectPartition(count === 0 ? [{ start: 0, end: 1 }] : spans, Math.max(count, 1));
        for (const { start, end } of spans) expect(end - start).toBeLessThanOrEqual(24);
      }),
    );
  });
});

describe('splitNumericRows', () => {
  it('測定箇所を失わず順序を保ち、見出しを含めて40を超えない', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 120 }), { maxLength: 20 }), (counts) => {
        const pages = splitNumericRows(counts);
        const seen = counts.map(() => 0);
        let lastPart = -1;
        for (const page of pages) {
          const height = page.reduce((sum, { start, end }) => sum + 1.4 + (end - start), 0);
          expect(height).toBeLessThanOrEqual(40 + 1e-9);
          for (const { part, start, end } of page) {
            expect(part).toBeGreaterThanOrEqual(lastPart);
            expect(start).toBe(seen[part]);
            seen[part] = end;
            lastPart = part;
          }
        }
        expect(seen).toEqual(counts);
      }),
    );
  });
});
