import { describe, expect, it, vi } from 'vitest';
import { Prisma, type ProductionScheduleGrindingPlanningBoardOverride as Override } from '@prisma/client';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import { createLaneWrites, flushSiteItems, replaceSiteItems, type LaneReplacementState } from '../piece-lane-writes.js';
import { sessakuPieceParentItemId } from '../piece-key.js';
import { mixedPlanningLane } from '../../grinding-planning-board/test-bars.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../constants.js';

const key = { fseiban: 'lot', fhincd: 'part', fsigencd: '10', fkojun: '100', productNo: '' };
const parent = sessakuPieceParentItemId(key);
const override = (itemKey: string, alternateRank: number | null, extra: Partial<Override> = {}): Override => ({
  id: itemKey, csvDashboardId: 'production-schedule', siteKey: 'site', itemKey, alternateRank,
  overrideResourceCd: null, overrideDueDate: null, overrideDueDateSetAt: null, dueDateCleared: null, orderPinned: false, entered: false,
  specialDueKind: null, specialDueExpiresAt: null, version: 7, createdAt: new Date(0), updatedAt: new Date(0), ...extra
});
const item = (itemId: string, resource: string | null = '10', isCompleted = false) =>
  ({ itemId, kind: 'row', effectiveResourceCd: resource, originalResourceCd: resource, isCompleted,
    fseiban: 'lot', productNo: '', processOrder: '100', fhincd: 'part', alternateRank: null, effectiveDueDate: null } as GrindingPlanningBoardItem);
const state = (pieces: GrindingPlanningBoardItem[], rows: Override[]): LaneReplacementState => {
  const overrides = new Map(rows.map((row) => [row.itemKey, row]));
  return { pieces, overrides, stateVersionIncrements: 0, laneWrites: createLaneWrites(overrides) };
};
const transaction = () => ({ $executeRaw: vi.fn().mockResolvedValue(1),
  productionScheduleGrindingPlanningBoardTestBar: { findMany: vi.fn().mockResolvedValue([]), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
  productionScheduleGrindingPlanningBoardOverride: { deleteMany: vi.fn() } });

describe('deferred lane writes', () => {
  it('keeps a test bar between the same lots without writing its rank', async () => {
    const next = state([{ ...item(parent), alternateRank: 1 }, { ...item('after'), alternateRank: 3 }], [override(parent, 1), override('after', 3)]);
    const tx = transaction();
    next.testBars = [{ kind: 'test', itemId: 'test:test-id', itemRevision: 'test:test-id:1', name: 'Test',
      sequence: 1, resourceCd: '10', minutes: 30, alternateRank: 2, version: 1, isCompleted: false, completedAt: null, deletedAt: null }];
    await replaceSiteItems(tx as unknown as Prisma.TransactionClient, key, next, 'site', [parent], ['piece:a', 'piece:b']);
    expect(mixedPlanningLane(next.pieces, next.testBars, [], '10').map((bar) => bar.itemId))
      .toEqual(['piece:a', 'piece:b', 'test:test-id', 'after']);
    await flushSiteItems(tx as unknown as Prisma.TransactionClient, new Map([['site', next]]));
    expect(tx.productionScheduleGrindingPlanningBoardTestBar.updateMany).not.toHaveBeenCalled();
    expect(next.testBars[0]).toMatchObject({ alternateRank: 2, version: 1, itemRevision: 'test:test-id:1' });
  });

  it('snapshots the original override across replacements in the same batch', async () => {
    const rows = [override(parent, 1, { overrideResourceCd: '10', overrideDueDate: new Date('2026-11-10'),
      dueDateCleared: false, orderPinned: true, specialDueKind: 'special', specialDueExpiresAt: new Date('2026-11-11T12:34:56.789Z') }),
    override('later-parent', 2), override('neighbour', 3), override('completed', 99), override('unaffected', 1)];
    const pieces = [item(parent), item('later-parent'), item('neighbour'), item('completed', '10', true), item('unaffected', 'other')];
    const next = state(pieces, rows);
    const tx = transaction();
    for (const [removed, replacements] of [[parent, ['piece:a', 'piece:b']], ['later-parent', ['piece:c', 'piece:d']], ['piece:a', ['piece:e', 'piece:f']]] as const) {
      await replaceSiteItems(tx as unknown as Prisma.TransactionClient, key, next, 'site', [removed], [...replacements]);
    }
    expect(next.overrides.get('later-parent')).toBe(rows[1]);
    expect(next.overrides.get('neighbour')).toBe(rows[2]);
    expect(next.overrides.get('completed')).toBe(rows[3]);
    expect(next.overrides.get('piece:e')).toMatchObject({ alternateRank: 1, orderPinned: true, dueDateCleared: false, specialDueKind: 'special', version: 1 });
    expect(next.stateVersionIncrements).toBe(3);
    const writer = transaction();
    await flushSiteItems(writer as unknown as Prisma.TransactionClient, new Map([['site', next]]));
    expect(writer.$executeRaw).toHaveBeenCalledTimes(1);
    const upsert = writer.$executeRaw.mock.calls[0][0] as Prisma.Sql;
    expect(upsert.sql).toContain('FROM unnest(');
    expect(upsert.values.length).toBe(14);
    expect(upsert.values[4]).toHaveLength(5);
    expect(upsert.values[4]).toEqual(expect.arrayContaining(['piece:b', 'piece:c', 'piece:d', 'piece:e', 'piece:f']));
  });
  it.each([null, 2])('writes only replacements in a lane with source rank %s', async (rank) => {
    const rows = [override('before', rank === null ? null : 1), override(parent, rank), override('completed', 3),
      override('after', rank === null ? null : 8), override('unaffected', 11)];
    const next = state([item('before', null), item(parent, null), item('completed', null, true), item('after', null),
      item('missing', null), item('unaffected', 'other')], rows);
    const tx = transaction();
    await replaceSiteItems(tx as unknown as Prisma.TransactionClient, key, next, 'site', [parent], ['piece:a', 'piece:b']);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    await flushSiteItems(tx as unknown as Prisma.TransactionClient, new Map([['site', next]]));
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const upsert = tx.$executeRaw.mock.calls[0][0] as Prisma.Sql;
    expect(upsert.values[4]).toEqual(['piece:a', 'piece:b']);
    expect(upsert.values[13]).toEqual([rank, rank]);
    expect(next.overrides.has('missing')).toBe(false);
    for (const row of rows) expect(next.overrides.get(row.itemKey)).toBe(row);
  });

  it('keeps existing versions and emits no SQL when a split is reversed within a batch', async () => {
    const rows = [override(parent, 1), override('after', 2)];
    const next = state([item(parent), item('after')], rows);
    const tx = transaction();
    await replaceSiteItems(tx as unknown as Prisma.TransactionClient, key, next, 'site', [parent], ['piece:a', 'piece:b']);
    await replaceSiteItems(tx as unknown as Prisma.TransactionClient, key, next, 'site', ['piece:a', 'piece:b'], [parent]);
    await flushSiteItems(tx as unknown as Prisma.TransactionClient, new Map([['site', next]]));
    expect(next.overrides.get(parent)).toBe(rows[0]);
    expect(next.overrides.get('after')).toBe(rows[1]);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it.each([false, true])('copies entered on mergeInto and preserves its placement (completed=%s)', async (completed) => {
    const head = { ...item('piece:op', '10', completed), kind: 'piece' as const, parentItemId: parent, alternateRank: 9 };
    const tail = { ...item('pieceops:op:20'), entered: true };
    const rows = [override(head.itemId, 9, { orderPinned: true }), override(tail.itemId, 4, { entered: true }), override('after', 15)];
    const next = state([head, tail, item('after')], rows);
    const tx = transaction();
    await replaceSiteItems(tx as unknown as Prisma.TransactionClient, key, next, 'site', [tail.itemId], [], undefined, head.itemId);
    expect(next.overrides.get(head.itemId)).toMatchObject({ alternateRank: 9, orderPinned: true, entered: true, version: 8 });
    expect(next.overrides.get('after')).toBe(rows[2]);
    await flushSiteItems(tx as unknown as Prisma.TransactionClient, new Map([['site', next]]));
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
    expect((tx.$executeRaw.mock.calls[0][0] as Prisma.Sql).values[4]).toEqual([head.itemId]);
    expect((tx.$executeRaw.mock.calls[1][0] as Prisma.Sql).values[1]).toEqual([tail.itemId]);
  });
});

describe('production lane write cardinality', () => {
  it.each(['head', 'tail'] as const)('writes only the 35 replacements for %s placement', async (placement) => {
    const resources = ['021', '10', '587', '10', 'MSZ', '584', '10'];
    const targets = resources.map((resource, i) => item(`parent:${i}`, resource));
    const fillers = ([['10', 2700], ['MSZ', 1360], ['587', 170], ['584', 100], ['021', 75], ['586', 89], ['26M', 82]] as const)
      .flatMap(([resource, count]) => Array.from({ length: count }, (_, i) => item(`${resource}:${i}`, resource)));
    const pieces = placement === 'head' ? [...targets, ...fillers] : [...fillers, ...targets];
    const ranks = new Map<string | null, number>();
    const rows = pieces.map((piece) => {
      const rank = (ranks.get(piece.effectiveResourceCd) ?? 0) + 1;
      ranks.set(piece.effectiveResourceCd, rank);
      return override(piece.itemId, rank);
    });
    const next = state(pieces, rows);
    const tx = transaction();
    for (const [i, target] of targets.entries()) {
      const replacements = Array.from({ length: 5 }, (_, position) => `piece:${i}:${position}`);
      await replaceSiteItems(tx as unknown as Prisma.TransactionClient, key, next, 'site', [target.itemId], replacements);
    }
    expect(next.laneWrites.pending.size).toBe(35);
    for (const row of rows) expect(next.overrides.get(row.itemKey)).toBe(row);
    const writer = transaction();
    await flushSiteItems(writer as unknown as Prisma.TransactionClient, new Map([['site', next]]));
    expect(writer.$executeRaw).toHaveBeenCalledTimes(1);
    const upsert = writer.$executeRaw.mock.calls.at(-1)![0] as Prisma.Sql;
    expect(upsert.values[4]).toHaveLength(35);
  });
});


it('inherits due input timestamps and flushes a timestamp-only change', async () => {
  const timestamp = new Date('2026-11-09T01:02:03.456Z');
  const next = state([item(parent), item('neighbour')], [override(parent, 1, { overrideDueDateSetAt: timestamp }), override('neighbour', 3)]);
  const tx = transaction();
  await replaceSiteItems(tx as unknown as Prisma.TransactionClient, key, next, 'site', [parent], ['piece:a', 'piece:b']);
  expect(next.overrides.get('piece:a')?.overrideDueDateSetAt).toEqual(timestamp);
  expect(next.overrides.get('piece:b')?.overrideDueDateSetAt).toEqual(timestamp);
  next.laneWrites.pending.add('neighbour');
  next.overrides.set('neighbour', { ...next.overrides.get('neighbour')!, overrideDueDateSetAt: timestamp });
  await flushSiteItems(tx as unknown as Prisma.TransactionClient, new Map([['site', next]]));
  const sql = tx.$executeRaw.mock.calls[0][0] as Prisma.Sql;
  expect(sql.sql).toContain('"overrideDueDateSetAt" = EXCLUDED."overrideDueDateSetAt"');
  expect(sql.values[7]).toEqual([timestamp.toISOString(), timestamp.toISOString(), timestamp.toISOString()]);
});
