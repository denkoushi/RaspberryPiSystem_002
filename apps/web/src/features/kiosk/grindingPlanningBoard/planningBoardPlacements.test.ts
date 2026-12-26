import { act, renderHook } from '@testing-library/react';
import fc from 'fast-check';
import { expect, it, vi } from 'vitest';

import { api } from '../../../api/http';

import { sendPlanningBoardOperation } from './offline/planningBoardOutboxSender';
import { planningBoardDisplayRanks } from './planningBoardDisplayRanks';
import { buildPlacement, placementGroups, projectPlacements, rankMove, reanchor, restoreGroups } from './planningBoardPlacements';
import { placementWrites } from './planningBoardPlacementWrites';
import { planningBoardStaleWriteMessage, planningBoardWriteErrorMessage } from './planningBoardWriteConflict';
import { planningBoardLaneBars } from './sortGrindingPlanningBoardItems';
import { usePlanningBoardWriteQueue } from './usePlanningBoardWriteQueue';

import type { ResourceOrderSnapshot } from './planningBoardPageModel';
import type { PlanningBoardWrite } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardItem as Item, GrindingPlanningBoardPlacementsRequest as Request,
  GrindingPlanningBoardBar, GrindingPlanningBoardTestBar, PlanningBoardOperation, PlanningBoardOperationRequest } from '@raspi-system/shared-types';

vi.mock('./planningBoardPlacementSwitch', () => ({ USE_PLACEMENTS: true }));
vi.mock('./offline/usePlanningBoardOfflineConfig', () => ({ supportsBoardPlacements: () => undefined }));
const ref = (itemId: string) => ({ itemId, itemRevision: 'r' + itemId, overrideVersion: 1 });
const bar = (itemId: string, alternateRank: number | null, effectiveResourceCd = 'A') => ({
  ...ref(itemId), effectiveResourceCd, originalResourceCd: effectiveResourceCd, alternateRank, version: 1,
  kind: 'row', fseiban: 'S', productNo: itemId, processOrder: '1', fhincd: 'P'
} as Item);
const lane = (items: Item[], cd = 'A') => planningBoardLaneBars(cd, items, undefined, []).map(i => i.itemId);
const bulk = (ids: string[], movedIds: string[], resourceCd = 'A'): PlanningBoardOperationRequest => ({
  operationType: 'resource-order/bulk', payload: { sourceRevision: 's', scheduleSource: 'general', resourceCd, movedIds, items: ids.map(ref) }
});

// Remove all departures before resolving the slots, as on the server.
function placed(ids: string[], request: Request) {
  const moved = new Set(request.placements.flatMap(p => p.items.map(i => i.itemId)));
  const staying = ids.filter(id => !moved.has(id));
  const groups = Array.from({ length: staying.length + 1 }, () => [] as string[]);
  for (const p of request.placements) {
    const a = staying.indexOf(p.after ?? ''), b = staying.indexOf(p.before ?? '');
    if (!request.restore && a >= 0 && b >= 0 && a >= b) throw Error('reversed');
    const slot = a >= 0 && (b < 0 || a < b) ? a + 1 : b >= 0 ? b : staying.length;
    groups[slot]!.push(...p.items.map(i => i.itemId));
  }
  return groups.flatMap((group, i) => group.concat(staying.slice(i, i + 1)));
}

it('matches full orders or visible slots and preserves all other bars across drops, transfers and undo', () => {
  fc.assert(fc.property(fc.array(fc.record({ rank: fc.option(fc.constantFrom(1, 2, 1_000_000)), hidden: fc.boolean(),
    selected: fc.boolean(), test: fc.boolean() }), { minLength: 3, maxLength: 40 }), fc.nat(), fc.boolean(), (rows, n, transfer) => {
    const all = rows.map((row, i) => bar(String(i), row.rank));
    const original = lane(all);
    const visible = original.filter(id => !rows[Number(id)]!.hidden || id === '0');
    const selected = visible.filter(id => rows[Number(id)]!.selected || id === '0');
    const moved = new Set(transfer ? selected.slice(0, 1) : selected);
    const target = visible.filter(id => !moved.has(id));
    target.splice(n % (target.length + 1), 0, ...moved);
    const items = all.map(i => transfer && moved.has(i.itemId) ? { ...i, effectiveResourceCd: 'B' } : i);
    const screen = items.filter(i => visible.includes(i.itemId));
    const request: PlanningBoardOperationRequest = transfer ? { operationType: 'resource-move', payload: {
      sourceRevision: 's', move: { ...ref(selected[0]!), resourceCd: 'A', expectedMountedResourceCd: null }, items: target.map(ref)
    } } : bulk(target, selected);
    const built = buildPlacement(request, screen, [])!;
    const payload = { placements: built.placements };
    const actual = placed(lane(items), payload);
    let pos = 0;
    const legacy = original.map(id => visible.includes(id) ? target[pos++]! : id);
    const shown = (id: string) => visible.includes(id);
    expect(actual.filter(shown)).toEqual(legacy.filter(shown));
    expect(actual.filter(id => !moved.has(id))).toEqual(original.filter(id => !moved.has(id)));
    if (visible.length === all.length) expect(actual).toEqual(legacy);
    const projected = projectPlacements(items, [], payload);
    expect(lane(projected)).toEqual(actual);
    const origin = transfer ? 'B' : 'A';
    const undo = { restore: true as const, placements: placementGroups(origin, lane(items, origin), built.moving, true) };
    expect(lane(projectPlacements(projected, [], undo), origin)).toEqual(lane(items, origin));
    expect(placed(lane(projected, origin), undo)).toEqual(lane(items, origin));
    if (rows[0]!.test) expect(buildPlacement(bulk(['test:x', ...target], selected), screen, [])).toBeUndefined();
  }), { numRuns: 200 });
});

it('groups runs separately, takes server sequence and drops restore ranks only for confirmed positions', () => {
  const items = ['a','b','c','d','e'].map(id => bar(id, null));
  const groups = buildPlacement(bulk(['a','e','c','b','d'], ['e','b','d']), items, [])!.placements;
  expect(groups).toMatchObject([{ after: 'a', before: 'c', items: [ref('e')] }, { after: 'c', before: null, items: [ref('b'), ref('d')] }]);
  const restore = placementGroups('A', ['b','d','c','e'], new Map(items.filter(i => i.itemId !== 'c').map(i => [i.itemId, i])), true);
  const positions = { after: 'z', before: 'y' };
  const confirmed = restoreGroups(restore, { b: { ...positions, sequence: 1 }, d: { ...positions, sequence: 0 } });
  expect(confirmed[0]!.items.map(i => i.itemId)).toEqual(['d','b']);
  expect(confirmed[0]!.items[0]).not.toHaveProperty('restoreRank');
  expect(confirmed[1]!.items[0]!.restoreRank).toBeNull();
});

const items = [bar('a', 2_000_000), bar('b', 4_000_000), bar('c', null)];
const rank = (alternateRank: number | null): PlanningBoardOperationRequest => ({
  operationType: 'rank', payload: { ...ref('c'), sourceRevision: 'v', alternateRank }
});
it('chooses the nth ranked bar or follows the last ranked bar', () => {
  expect(buildPlacement(rank(1), items, [])!.placements[0]).toMatchObject({ after: null, before: 'a' });
  expect(buildPlacement(rank(2), items, [])!.placements[0]).toMatchObject({ after: 'a', before: 'b' });
  expect(buildPlacement(rank(8), items, [])!.placements[0]).toMatchObject({ after: 'b', before: null });
  expect(buildPlacement(rank(null), items, [])).toBeUndefined();
});

it('counts missing-hours rows at their displayed rank when choosing anchors', () => {
  const rows = [...items, { ...bar('missing', 3_000_000), standardHoursMissing: true }];
  const ranks = planningBoardDisplayRanks(rows);
  expect(buildPlacement(rank(ranks.get('missing')!), rows, [])!.placements[0]).toMatchObject({ after: 'a', before: 'missing' });
  expect(buildPlacement(rank(ranks.get('b')!), rows, [])!.placements[0]).toMatchObject({ after: 'missing', before: 'b' });
});

it.each([['a', 3], ['a', 2], ['b', 1], ['d', 2], ['b', 4], ['c', 9]])('moves ranked bar %s to position %i', (id, position) => {
  const ranked = ['a', 'b', 'c', 'd'].map((name, i) => bar(name, (i + 1) * 1_000_000));
  const built = buildPlacement({ operationType: 'rank', payload: { ...ref(id), sourceRevision: 'v', alternateRank: position } }, ranked, [])!;
  expect(lane(projectPlacements(ranked, [], { placements: built.placements })).indexOf(id) + 1).toBe(Math.min(position, 4));
});

it('sends nothing when the bar already has the chosen position', () => {
  const ranked = ['a', 'b'].map((name, i) => bar(name, (i + 1) * 1_000_000));
  const enqueue = vi.fn(() => true);
  const { place } = placementWrites(enqueue, { current: ranked }, [], [], false, undefined);
  place({ localRequest: { operationType: 'rank', payload: { ...ref('b'), sourceRevision: 'v', alternateRank: 2 } }, itemIds: ['b'], laneResources: ['A'],
    label: 'rank', seibans: [], save: async () => ({}), apply: d => d });
  expect(enqueue).not.toHaveBeenCalled();
});

function writer(local: boolean, supported?: string[], tests: GrindingPlanningBoardTestBar[] = [], source = items) {
  let saved!: PlanningBoardWrite;
  const submit = placementWrites(write => { saved = write; return true; }, { current: source }, [], tests, local, supported,
    { category: 'grinding', view: 'resource', dueSource: 'excel', scheduleSource: 'general' });
  const legacy = vi.fn(async () => ({ sourceRevision: 'v' }));
  const origin: ResourceOrderSnapshot = { resourceCd: 'A', itemIds: lane(source) };
  const ids = origin.itemIds.filter(id => id !== 'c');
  submit.place({ localRequest: bulk(['c', ...ids], ['c']), itemIds: origin.itemIds, laneResources: ['A'], label: 'order',
    seibans: [], save: legacy, apply: d => d }, origin);
  return { submit, origin, legacy, write: () => saved };
}
const context = { sourceRevision: 'v', item: (i: Item) => i, order: [], laneGuard: () => ({}) };

it('requires local support and retains legacy writes on mixed, pinned, full and oversized orders', () => {
  expect(writer(true).write().localRequest!.operationType).toBe('resource-order/bulk');
  expect(writer(false, []).write().localRequest!.operationType).toBe('resource-order/bulk');
  expect(writer(true, ['placements'], [{ resourceCd: 'A' } as GrindingPlanningBoardTestBar]).write().localRequest!.operationType).toBe('resource-order/bulk');
  const pins = bulk(['c','a','b'], ['c']);
  if (pins.operationType === 'resource-order/bulk') pins.payload.items[1]!.orderPinned = true;
  expect(buildPlacement(pins, items, [])).toBeUndefined();
  expect(buildPlacement(bulk(lane(items), []), items, [])).toBeUndefined();
  const large = Array.from({ length: 2001 }, (_, i) => bar(String(i), i + 1));
  expect(buildPlacement(bulk(lane(large), lane(large)), large, [])).toBeUndefined();
});

it('sends one bar and anchors for 6400 rows, preserving operation headers and no schedule source', async () => {
  const put = vi.spyOn(api, 'put').mockResolvedValue({ data: { items: [], sourceRevision: 's' } });
  try {
    const source = [...items, ...Array.from({ length: 6397 }, (_, i) => bar(String(i), 5_000_000 + i))];
    const { write } = writer(true, ['placements'], [], source);
    const op = { ...write().localRequest, operationId: 'id', operatedAt: 456 } as PlanningBoardOperation;
    await sendPlanningBoardOperation(op, {} as never);
    expect(put.mock.calls[0]![0]).toMatch(/\/placements$/);
    expect(put.mock.calls[0]![1]).toEqual({ dueSource: 'excel', laneCategory: 'grinding', placements: [
      { after: null, before: 'a', resourceCd: 'A', items: [{ ...ref('c'), expectedMountedResourceCd: null }] }
    ] });
    expect(Object.values(put.mock.calls[0]![2]!.headers!)).toEqual(['id','456']);
  } finally { put.mockRestore(); }
});

it.each([404, 503])('only falls back after a missing route (%s)', async status => {
  const put = vi.spyOn(api, 'put').mockRejectedValue({ response: { status } });
  try {
    const h = writer(false);
    const saving = h.write().save(context);
    if (status === 404) await saving; else await expect(saving).rejects.toBeDefined();
    expect(h.legacy).toHaveBeenCalledTimes(Number(status === 404));
    expect(put).toHaveBeenCalledTimes(1);
  } finally { put.mockRestore(); }
});

it.each(['unchanged', 'order', 'itemRevision', 'version'])('guards a queued order after placements when the lane changes (%s)', async change => {
  const saved = { ...bar('c', 1_000_000), version: 2, itemRevision: 'saved-c' };
  const rows = [items[0]!, items[1]!, saved];
  if (change === 'order') rows[1] = { ...rows[1]!, alternateRank: 1_500_000 };
  if (change === 'itemRevision') rows[1] = { ...rows[1]!, itemRevision: 'external' };
  if (change === 'version') rows[1] = { ...rows[1]!, version: 2 };
  const refresh = vi.fn().mockResolvedValue({ isError: false, data: { items: rows, sourceRevision: 'v2', laneRevisions: { A: 'fresh' } } });
  const onError = vi.fn(), onFailed = vi.fn(), onSaved = vi.fn();
  const options = { scope: 'test', items, order: [], sourceRevision: 'v',
    laneRevisions: { A: 'old' }, refresh, onStart: vi.fn(), onSuccess: vi.fn(), onError };
  const hook = renderHook(() => usePlanningBoardWriteQueue(options));
  const conflict = { isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_LANE' } } };
  const sent = vi.fn((revision?: string) => {
    if (revision !== 'fresh') throw conflict;
    return { laneRevisions: { A: 'final' } };
  });
  await act(async () => {
    hook.result.current.enqueue({ ...writer(false).write(), save: async () => ({ items: [saved], sourceRevision: 'v2' }) });
    hook.result.current.enqueue({ label: 'order', itemIds: ['a', 'b', 'c'], seibans: ['S'], laneResources: ['A'],
      apply: display => ({ ...display, items: display.items.map(i => i.itemId === 'b' ? { ...i, alternateRank: 1 } : i) }),
      save: async ctx => sent(ctx.laneGuard('grinding', ['A']).laneRevisions?.A), onFailed, onSaved });
  });
  expect(hook.result.current.pending).toBe(false);
  if (change === 'unchanged') {
    expect(sent).toHaveBeenCalledExactlyOnceWith('fresh');
    expect(onSaved).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  } else {
    expect(sent).toHaveBeenCalledExactlyOnceWith('old');
    expect(onSaved).not.toHaveBeenCalled();
    expect(onFailed).toHaveBeenCalledWith(conflict);
    expect(planningBoardWriteErrorMessage(onError.mock.calls[0]![0], '')).toBe(planningBoardStaleWriteMessage);
    expect(lane(hook.result.current.items)).toEqual(lane(rows));
  }
  hook.unmount();
});

it('undo without an answer keeps the old null rank and resolves reversed anchors before the successor', () => {
  const h = writer(true, ['placements']);
  h.write().onSaved!({}, new Map());
  h.submit.undo(h.origin, vi.fn(), vi.fn(), () => false);
  expect(h.write().localRequest!.payload).toMatchObject({ restore: true, placements: [
    { after: 'b', before: null, items: [{ ...ref('c'), restoreRank: null }] }
  ] });
  const request = { restore: true as const, placements: [{ resourceCd: 'A', after: 'b', before: 'a', items: [{ ...ref('c'), expectedMountedResourceCd: null }] }] };
  expect(lane(projectPlacements(items, [], request))).toEqual(['c','a','b']);
  reanchor(request, () => ['a','b','c']);
  expect(request.placements[0]).toMatchObject({ after: null, before: 'a' });
});

it.each([true, false])('reuses the in-flight read for a legacy move just after placement acknowledgement (destination only=%s)', async partial => {
  const moved = { ...items[0]!, effectiveResourceCd: 'B', alternateRank: 1_000_000, version: 2, itemRevision: 'saved-a' };
  const revisions = { A: 'fresh-a', B: 'fresh-b' };
  let finish!: () => void;
  const read = new Promise<void>(resolve => { finish = resolve; });
  const refresh = vi.fn(async () => {
    await read;
    return { isError: false, data: { items: [moved, ...items.slice(1)], sourceRevision: 'v2', laneRevisions: revisions } };
  });
  const options = { scope: 'test', items, order: [], sourceRevision: 'v', laneRevisions: { A: 'old-a', B: 'old-b' },
    refresh, onStart: vi.fn(), onSuccess: vi.fn(), onError: vi.fn() };
  const hook = renderHook(() => usePlanningBoardWriteQueue(options));
  const common = { itemIds: ['a'], seibans: ['S'], laneResources: ['A', 'B'], apply: (d: Parameters<PlanningBoardWrite['apply']>[0]) => d };
  await act(async () => {
    hook.result.current.enqueue({ ...common, label: 'place',
      localRequest: { operationType: 'placements', payload: { placements: [{ resourceCd: 'B', after: null, before: null,
        items: [{ ...ref('a'), expectedMountedResourceCd: null }] }] } },
      save: async () => ({ items: [moved], sourceRevision: 'v2', laneRevisions: partial ? { B: 'fresh-b' } : undefined }) });
  });
  expect(refresh).toHaveBeenCalledOnce();
  const sent = vi.fn();
  await act(async () => {
    hook.result.current.enqueue({ ...common, label: 'move', skipBoardRefresh: true, affectsLoad: false,
      save: async ctx => {
        const lanes = ctx.laneGuard('grinding', common.laneResources).laneRevisions;
        sent(lanes);
        if (lanes?.A !== revisions.A || lanes.B !== revisions.B) throw { response: { status: 409 } };
        return { laneRevisions: { A: 'done-a', B: 'done-b' } };
      } });
    expect(sent).not.toHaveBeenCalled();
    finish();
  });
  expect(sent).toHaveBeenCalledExactlyOnceWith(revisions);
  expect(refresh).toHaveBeenCalledOnce();
  expect(options.onError).not.toHaveBeenCalled();
  expect(hook.result.current.pending).toBe(false);
  hook.unmount();
});

// Stored ranks are sparse and tied; the test bar is counted in the table like any other bar.
const sparse = ['a', 'b', 'c', 'd', 'e'].map((id, i) => bar(id, [65_536, 65_536, 131_072, 196_608, 262_144][i]!));
const testBar = { kind: 'test', itemId: 'test:t', itemRevision: 'rt', version: 1, resourceCd: 'A', alternateRank: 150_000, isCompleted: false, deletedAt: null } as GrindingPlanningBoardTestBar;
// a b c t d e: the table shows 1..6.
const move = (id: string, rank: number) => rankMove(sparse.find(i => i.itemId === id)!, rank, sparse, [testBar], [])!;
// What the table shows once the bar sits beside the target and the lane is numbered 1, 2, 3...
function shown(id: string, rank: number) {
  const { target, placement } = move(id, rank);
  const order = ['a', 'b', 'c', 'test:t', 'd', 'e'].filter(i => i !== id);
  order.splice(order.indexOf(target.itemId) + Number(placement === 'after'), 0, id);
  const rows = [...sparse, testBar].map(i => ({ ...i, alternateRank: order.indexOf(i.itemId) + 1 }));
  return planningBoardDisplayRanks(rows as GrindingPlanningBoardBar[]).get(id);
}

it.each([['a', 3], ['b', 5], ['a', 6], ['e', 3], ['d', 1], ['c', 2], ['e', 5]])('moves bar %s to table position %i, tied ranks and a test bar included', (id, rank) => {
  expect(shown(id, rank)).toBe(rank);
});

it.each([false, true])('sends a rank choice as a move beside the bar holding it where placements cannot take it (local %s)', local => {
  for (const [id, rank, target, placement] of [['a', 3, 'c', 'after'], ['e', 3, 'c', 'before']] as const) {
    const enqueue = vi.fn(() => true);
    const { place } = placementWrites(enqueue, { current: sparse }, [], [testBar], local, ['placements']);
    const item = sparse.find(i => i.itemId === id)!;
    place({ localRequest: { operationType: 'rank', payload: { ...ref(id), sourceRevision: 'v', alternateRank: rank } },
      legacy: () => ({ localRequest: { operationType: 'resource-order', payload: { ...ref(id), sourceRevision: 'v', scheduleSource: 'general',
        placement: move(id, rank).placement, targetItemId: move(id, rank).target.itemId, targetItemRevision: 'x', targetOverrideVersion: 1 } },
      itemIds: [item.itemId], laneResources: ['A'], label: 'order', seibans: [], save: async () => ({}), apply: d => d }),
      itemIds: [id], laneResources: ['A'], label: 'rank', seibans: [], save: async () => ({}), apply: d => d });
    const sent = (enqueue.mock.calls[0] as unknown as [PlanningBoardWrite])[0].localRequest!;
    expect(sent).toMatchObject({ operationType: 'resource-order', payload: { itemId: id, targetItemId: target, placement } });
    expect(JSON.stringify(sent)).not.toContain('alternateRank');
  }
});

it('keeps a rank choice off the stored-number route when this terminal does not yet know the server supports placements', () => {
  const enqueue = vi.fn(() => true);
  const { place } = placementWrites(enqueue, { current: sparse }, [], [], true, undefined);
  const legacy = vi.fn(() => undefined);
  place({ localRequest: { operationType: 'rank', payload: { ...ref('a'), sourceRevision: 'v', alternateRank: 3 } }, legacy,
    itemIds: ['a'], laneResources: ['A'], label: 'rank', seibans: [], save: async () => ({}), apply: d => d });
  expect(legacy).toHaveBeenCalledOnce();
  expect(enqueue).not.toHaveBeenCalled();
});
