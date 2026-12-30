import { expect, it, vi } from 'vitest';

import { planPieces } from '../piece-sync-plan.js';

it('組を分けて読むとき、同じ製番の組は必ず一緒に読み、全部を1回ずつ読む', async () => {
  const counts = { A: 600, B: 300, C: 101, D: 1500, E: 1, F: 999 };
  const sets = Object.entries(counts).flatMap(([fseiban, count]) => Array.from({ length: count }, (_, i) => ({
    id: `${fseiban}-${i}`, fseiban, fhincd: `H${i}`, fsigencd: '10', fkojun: '10', productNo: '1',
  })));
  const reads: string[][] = [];
  const none = { findMany: vi.fn().mockResolvedValue([]) };
  const executor = {
    productionScheduleExternalCompletion: none, productionScheduleOrderSupplement: none, productionScheduleProgress: none,
    productionScheduleSessakuPieceSet: { findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => {
      reads.push(where.id.in);
      return [];
    }) },
  };
  await planPieces(executor as never, sets.toReversed(), new Map(), new Map());
  expect(reads.flat().sort()).toEqual(sets.map((set) => set.id).sort());
  expect(reads.map((ids) => [...new Set(ids.map((id) => id.split('-')[0]))])).toEqual([['F', 'E'], ['D'], ['C', 'B'], ['A']]);
});
