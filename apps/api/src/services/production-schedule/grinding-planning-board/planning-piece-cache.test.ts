import { beforeEach, expect, it, vi } from 'vitest';
import type { PieceIndex } from '../sessaku-pieces/piece-key.js';
import { clearPlanningPiecesForTests, preparePlanningPieces } from './planning-piece-cache.js';

beforeEach(clearPlanningPiecesForTests);

function read(version: number, productNo = '') {
  const sets = ['A', 'B', 'C', 'D'].map(id => ({
    id, version: id === 'A' ? version : 1, fseiban: id, fhincd: '', fsigencd: '', fkojun: '', productNo, pieces: []
  }));
  const index: PieceIndex = {
    sets: sets.map(s => [s.id, s.version, s.id, '', '', '', productNo]),
    links: [['B', 'A'], ['C', 'A']]
  };
  const findMany = vi.fn(async ({ where }) => sets.filter(s => !where.id || where.id.in.includes(s.id)).reverse());
  const client = { productionScheduleSessakuPieceSet: { findMany } };
  const result = preparePlanningPieces(client as never, sets.map(s => ({ rowData: { FSEIBAN: s.id, ProductNo: productNo } })), index);
  return { findMany, result };
}

it('reads only the changed set and its two dependents in one batch, preserving row order', async () => {
  (await read(1).result).retain();
  const { result, findMany } = read(2);
  const { pieceSets } = await result;
  expect(findMany).toHaveBeenCalledOnce();
  expect(findMany.mock.calls[0][0].where.id.in).toEqual(['A', 'B', 'C']);
  expect([...pieceSets.values()].map(s => s.id)).toEqual(['A', 'B', 'C', 'D']);
});

it('serves an earlier snapshot its own version without replacing the newer set', async () => {
  (await read(2).result).retain();
  const earlier = read(1);
  const { pieceSets, retain } = await earlier.result;
  expect([...pieceSets.values()].map(s => s.version)).toEqual([1, 1, 1, 1]);
  expect(earlier.findMany.mock.calls[0][0].where.id.in).toEqual(['A', 'B', 'C']);
  retain();
  const next = read(2);
  expect([...(await next.result).pieceSets.values()][0].version).toBe(2);
  expect(next.findMany).not.toHaveBeenCalled();
});

it('reads the sets again when a carry-over changes their keys but not their versions', async () => {
  (await read(1, 'old').result).retain();
  const { result, findMany } = read(1, 'new');
  expect([...(await result).pieceSets.values()].map(s => s.productNo)).toEqual(['new', 'new', 'new', 'new']);
  expect(findMany).toHaveBeenCalledOnce();
});
