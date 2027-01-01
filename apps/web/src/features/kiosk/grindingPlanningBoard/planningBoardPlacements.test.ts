import { act, renderHook } from '@testing-library/react';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

import { api } from '../../../api/http';

import { sendPlanningBoardOperation } from './offline/planningBoardOutboxSender';
import { project, type Confirmed } from './offline/planningBoardProjection';
import { planningBoardDisplayRanks } from './planningBoardDisplayRanks';
import { buildPlacement, placementGroups, projectPlacements, rankMove, reanchor, restoreGroups } from './planningBoardPlacements';
import { placementWrites } from './planningBoardPlacementWrites';
import { planningBoardStaleWriteMessage, planningBoardWriteErrorMessage } from './planningBoardWriteConflict';
import { advancePlacedLanes } from './planningBoardWriteProjection';
import { planningBoardLaneBars } from './sortGrindingPlanningBoardItems';
import { usePlanningBoardWriteQueue } from './usePlanningBoardWriteQueue';

import type { ResourceOrderSnapshot } from './planningBoardPageModel';
import type { PlanningBoardWrite } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardItem as Item, GrindingPlanningBoardPlacementsRequest as Request,
 GrindingPlanningBoardTestBar, PlanningBoardOperation, PlanningBoardOperationRequest } from '@raspi-system/shared-types';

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
    const projected = projectPlacements(items, [], payload).items;
    expect(lane(projected)).toEqual(actual);
    const origin = transfer ? 'B' : 'A';
    const undo = { restore: true as const, placements: placementGroups(origin, lane(items, origin), built.moving, true) };
    expect(lane(projectPlacements(projected, [], undo).items, origin)).toEqual(lane(items, origin));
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

it.each([['a', 3], ['a', 2], ['b', 1], ['d', 2], ['b', 4], ['c', 9]])('moves ranked bar %s to position %i', (id, position) => {
  const ranked = ['a', 'b', 'c', 'd'].map((name, i) => bar(name, (i + 1) * 1_000_000));
  const built = buildPlacement({ operationType: 'rank', payload: { ...ref(id), sourceRevision: 'v', alternateRank: position } }, ranked, [])!;
  expect(lane(projectPlacements(ranked, [], { placements: built.placements }).items).indexOf(id) + 1).toBe(Math.min(position, 4));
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

it('requires local support and retains legacy writes on incomplete orders, unrelated pins, full and oversized orders', () => {
  expect(writer(true).write().localRequest!.operationType).toBe('resource-order/bulk');
  expect(writer(false, []).write().localRequest!.operationType).toBe('resource-order/bulk');
  expect(writer(true, ['placements'], [testBar('missing', 3)]).write().localRequest!.operationType).toBe('resource-order/bulk');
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

it('retries after the previous bar when completion removes the anchor during a move', async () => {
  const rows = { current: items };
  let write!: PlanningBoardWrite;
  const submit = placementWrites(w => { write = w; return true; }, rows, [], [], false, undefined,
    { category: 'grinding', view: 'resource', dueSource: 'excel', scheduleSource: 'general' });
  submit.drop(items[0]!, { resourceCd: 'A', itemIds: ['b', 'c', 'a'] },
    { resourceCd: 'A', itemIds: lane(items) }, vi.fn(), vi.fn());
  const put = vi.spyOn(api, 'put').mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_ANCHOR' } } })
    .mockResolvedValueOnce({ data: {} });
  const get = vi.spyOn(api, 'get').mockResolvedValueOnce({ data: {
    category: 'grinding', registeredFseibans: [], items: [items[0], items[1], bar('d', 6_000_000)]
  } });
  try {
    const saving = write.save(context);
    rows.current = items.filter(item => item.itemId !== 'c');
    await saving;
    expect(put.mock.calls[1]![1]).toMatchObject({ placements: [{ after: 'b', before: 'd' }] });
  } finally { put.mockRestore(); get.mockRestore(); }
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

it.each([null, 50, 1_000_000])('numbers an arriving bar that already sorts there only where the server does (behind %s)', rank => {
  const rows = [bar('a', rank), bar('b', null, 'B')];
  const move = { placements: [{ resourceCd: 'A', after: 'a', before: null, items: [{ ...ref('b'), expectedMountedResourceCd: null }] }] };
  expect(projectPlacements(rows, [], move as Request).items.map(i => i.alternateRank)).toEqual([rank, rank === 1_000_000 ? expect.any(Number) : null]);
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

it('uses the acknowledged bulk order before a pinned placement and a guarded successor', async () => {
  const swapped = [{ ...items[0]!, alternateRank: 4_000_000, version: 2, itemRevision: 'a2' },
    { ...items[1]!, alternateRank: 2_000_000, version: 2, itemRevision: 'b2' }, items[2]!];
  const saved = { ...items[2]!, alternateRank: 1_000_000, orderPinned: true, version: 2, itemRevision: 'c2' };
  const refresh = vi.fn().mockResolvedValue({ isError: false, data: { items: [...swapped.slice(0, 2), saved],
    sourceRevision: 'v2', laneRevisions: { A: 'fresh' } } });
  const options = { scope: 'test', items, order: [], sourceRevision: 'v', laneRevisions: { A: 'old' },
    refresh, onStart: vi.fn(), onSuccess: vi.fn(), onError: vi.fn() };
  const hook = renderHook(() => usePlanningBoardWriteQueue(options));
  const sent = vi.fn();
  const common = { label: 'order', laneResources: ['A'], order: true, seibans: ['S'], itemIds: ['a','b','c'],
    apply: (d: Parameters<PlanningBoardWrite['apply']>[0]) => d };
  await act(async () => {
    hook.result.current.enqueue({ ...common, localRequest: bulk(['b','a','c'], ['b']), save: async ctx => {
      ctx.laneGuard('grinding', ['A']);
      return { items: swapped, laneRevisions: { A: 'bulk' } };
    } });
    const submit = placementWrites(write => hook.result.current.enqueue({ ...write, save: async () => ({
      items: [saved], sourceRevision: 'v2'
    }) }), { current: swapped }, [], [], false);
    submit.drop(items[2]!, { resourceCd: 'A', itemIds: ['c','b','a'], pin: { itemId: 'c', pinned: true } },
      { resourceCd: 'A', itemIds: ['b','a','c'] }, vi.fn(), vi.fn());
    hook.result.current.enqueue({ ...common, save: async ctx => {
      sent(ctx.laneGuard('grinding', ['A']).laneRevisions?.A);
      return { laneRevisions: { A: 'done' } };
    } });
  });
  expect(sent).toHaveBeenCalledExactlyOnceWith('fresh');
  expect(options.onError).not.toHaveBeenCalled();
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
  expect(lane(projectPlacements(items, [], request).items)).toEqual(['c','a','b']);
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

// Every way a table rank choice can be saved must end at the position rankMove promised.
const testBar = (itemId: string, alternateRank: number) => ({ kind: 'test', itemId: 'test:' + itemId, itemRevision: 'rt', version: 1, sequence: 1,
  resourceCd: 'A', alternateRank, isCompleted: false, deletedAt: null }) as GrindingPlanningBoardTestBar;
describe.each([false, true])('test neighbours (local=%s)', local => {
  const rows = [bar('a', 1), bar('b', 3), bar('c', 4), bar('x', 5), bar('y', 1, 'B')];
  const tests: GrindingPlanningBoardTestBar[] = [testBar('t', 2), { ...testBar('u', 2), resourceCd: 'B' }];
  const snapshot = (resourceCd: string, source = rows, bars = tests) => ({
    resourceCd, itemIds: planningBoardLaneBars(resourceCd, source, bars, []).map(i => i.itemId)
  });
  it.each([
    ['before', 'x', 'A', ['a','x','test:t','b','c']],
    ['after', 'x', 'A', ['a','test:t','x','b','c']],
    ['away', 'x', 'A', ['a','test:t','b','x','c']],
    ['transfer', 'b', 'B', ['y','b','test:u']]
  ] as const)('projects %s and undo including the test bar', (_, id, resourceCd, wanted) => {
    let write!: PlanningBoardWrite;
    const accept = vi.fn();
    const current = { current: rows };
    const submit = placementWrites(w => { write = w; return true; }, current, [], tests, local, ['placements'], undefined, undefined, accept);
    const origin = snapshot('A');
    const moved = rows.find(i => i.itemId === id)!;
    const target: ResourceOrderSnapshot = { resourceCd, itemIds: [...wanted] };
    submit.drop(moved, target, origin, vi.fn(), vi.fn());
    const projectWrite = (items: Item[], testBars: GrindingPlanningBoardTestBar[]) => {
      const request = write.localRequest!;
      expect(request.operationType).toBe('placements');
      if (!local) return write.apply({ items, testBars, order: [], uncheckedFseibans: [] });
      const scope = { siteKey: 's', devicePartition: 'd', category: 'grinding', plant: 'p', scheduleSource: 'both' };
      return project({ ...scope, board: { items, testBars, registeredFseibans: [] } } as unknown as Confirmed,
        [{ ...scope, ...request, operationId: 'o', targetIds: [id] } as unknown as PlanningBoardOperation]);
    };
    const shown = projectWrite(rows, tests);
    expect(snapshot(resourceCd, shown.items, shown.testBars).itemIds).toEqual(wanted);
    expect(write.localRequest!.payload).toMatchObject({ placements: [{ after: target.itemIds[target.itemIds.indexOf(id) - 1] ?? null,
      before: target.itemIds[target.itemIds.indexOf(id) + 1] ?? null, items: [ref(id)] }] });
    const saved = { testBars: shown.testBars };
    write.onSaved!(saved, new Map());
    expect(accept).toHaveBeenCalledWith(saved);
    current.current = shown.items;
    submit.undo(origin, vi.fn(), vi.fn(), () => false);
    const restored = projectWrite(shown.items, shown.testBars!);
    expect(snapshot('A', restored.items, restored.testBars)).toEqual(snapshot('A'));
    expect(snapshot('B', restored.items, restored.testBars)).toEqual(snapshot('B'));
  });

  it('skips a pending test anchor in both directions', () => {
    const pending = testBar('pending:1', 2);
    const placed = buildPlacement(bulk(['a',pending.itemId,'x','b','c'], ['x']), rows, [], [pending])!;
    expect(placed.placements[0]).toMatchObject({ after: 'a', before: 'b' });
    const restore = placementGroups('A', ['a','x',pending.itemId,'b','c'], placed.moving, true);
    expect(restore[0]).toMatchObject({ after: 'a', before: 'b' });
  });
});

type Choice = { rows: Item[]; tests: GrindingPlanningBoardTestBar[]; id: string; rank: number };
function choose({ rows, tests, id, rank }: Choice) {
  const item = rows.find(row => row.itemId === id)!;
  const shown = (items: readonly Item[], bars = tests) => planningBoardDisplayRanks([...items, ...bars]).get(id);
  const move = rankMove(item, rank, rows, tests, []);
  if (!move) return { move, shown: [] };
  if (!move.moved) return { move, shown: [shown(rows)] };
  // As the page sends it: one bar beside another, or the whole lane with test bars or for a bar without a rank.
  const whole = tests.length > 0 || item.alternateRank == null;
  const order = planningBoardLaneBars('A', rows, tests, []).map(b => b.itemId).filter(i => i !== id);
  order.splice(order.indexOf(move.target.itemId) + Number(move.placement === 'after'), 0, id);
  const request = whole ? bulk(order, [id]) : { operationType: 'resource-order', payload: { ...ref(id), sourceRevision: 'v', scheduleSource: 'general',
    placement: move.placement, targetItemId: move.target.itemId, targetItemRevision: 'r', targetOverrideVersion: 1 } } as PlanningBoardOperationRequest;
  const scope = { siteKey: 's', devicePartition: 'd', category: 'grinding', plant: 'p', scheduleSource: 'both' };
  const previous = project({ ...scope, board: { ...scope, items: rows, testBars: tests, registeredFseibans: [] } } as unknown as Confirmed,
    [{ ...scope, ...request, operationId: 'o', targetIds: order, createdAt: 0 } as unknown as PlanningBoardOperation]);
  const result = [shown(previous.items, previous.testBars)];
  const built = buildPlacement(request, rows, [], tests);
  if (built) {
    const projected = projectPlacements(rows, [], { placements: built.placements }, undefined, undefined, tests);
    result.push(shown(projected.items, projected.testBars));
  }
  return { move, shown: result };
}

it('puts a chosen rank where the table then shows it, on every route', () => {
  const row = fc.record({ rank: fc.option(fc.constantFrom(1, 2, 65_536, 131_072, 1_000_000, 2_000_000)), special: fc.boolean(), missing: fc.nat(5) });
  fc.assert(fc.property(fc.array(row, { minLength: 1, maxLength: 12 }), fc.array(fc.constantFrom(1, 100_000, 1_500_000), { maxLength: 2 }), fc.integer({ min: 1, max: 10 }),
    (cells, slots, rank) => {
      const rows = cells.map((cell, i) => ({ ...bar(String(i), cell.rank), standardHoursMissing: i > 0 && cell.missing === 0,
        specialDue: cell.special ? { kind: 'today', expiresAt: '2026-12-27' } : null }) as Item);
      // Saving a whole lane also numbers bars that had no rank; ahead of the chosen place they shift the count.
      fc.pre(!rows.some(other => other.alternateRank == null && other.itemId !== '0' && other.specialDue && !rows[0]!.specialDue));
      const { move, shown } = choose({ rows, tests: slots.map((slot, i) => testBar(String(i), slot)), id: '0', rank });
      if (move) expect(shown).toEqual(shown.map(() => move.rank));
      if (move?.exact) expect(move.rank).toBeLessThanOrEqual(rank);
    }), { numRuns: 3000 });
});

const ranked = ['a', 'b', 'c', 'd'].map((id, i) => bar(id, (i + 1) * 65_536));
const special = (item: Item) => ({ ...item, specialDue: { kind: 'today', expiresAt: '2026-12-27' } }) as Item;
it.each<[string, Choice, number, boolean]>([
  ['down past a test bar', { rows: ranked, tests: [testBar('t', 150_000)], id: 'a', rank: 3 }, 3, true],
  ['up past a test bar', { rows: ranked, tests: [testBar('t', 150_000)], id: 'd', rank: 3 }, 3, true],
  ['no rank yet, between', { rows: [bar('x', null), ...ranked], tests: [], id: 'x', rank: 2 }, 2, true],
  ['no rank yet, right after the ranked bars', { rows: [bar('x', null), ...ranked], tests: [], id: 'x', rank: 5 }, 5, true],
  ['beyond the last', { rows: ranked, tests: [], id: 'a', rank: 9 }, 4, true],
  ['a row without hours is not counted', { rows: [...ranked, { ...bar('m', 100_000), standardHoursMissing: true } as Item], tests: [], id: 'd', rank: 2 }, 2, true],
  ['alone in its band', { rows: [special(ranked[0]!), special(ranked[1]!), ranked[2]!], tests: [], id: 'c', rank: 1 }, 3, false],
  ['blocked by the special due band', { rows: [special(ranked[0]!), special(ranked[1]!), ranked[2]!, ranked[3]!], tests: [], id: 'd', rank: 1 }, 3, false]
])('reaches the chosen rank: %s', (_name, choice, reached, exact) => {
  const { move, shown } = choose(choice);
  expect(move).toMatchObject({ rank: reached, exact });
  expect(shown).toEqual(shown.map(() => reached));
});

it.each([false, true])('advances the mixed lane only for its own test rank change (external=%s)', external => {
  const tests = [testBar('t', 1)];
  const rows = [bar('x', 2)];
  let write!: PlanningBoardWrite;
  const submit = placementWrites(w => { write = w; return true; }, { current: rows }, [], tests, false);
  submit.drop(rows[0]!, { resourceCd: 'A', itemIds: ['x','test:t'] }, { resourceCd: 'A', itemIds: ['test:t','x'] }, vi.fn(), vi.fn());
  const op = write.localRequest!;
  if (op.operationType !== 'placements') throw new Error();
  write.laneBaseline = { A: 'old' };
  const pending = { ...write, laneBaseline: { A: 'old' } };
  const result = { items: [{ ...rows[0]!, alternateRank: 100_000, version: 2, itemRevision: 'x2' }],
    testBars: [{ ...testBar('t', 200_000), version: 2, itemRevision: 't2' }], previousItemRevisions: { 'test:t': 'rt' } };
  advancePlacedLanes([{ op, items: rows, order: [], write, result }], [pending], new Set(['A']), {
    ...result, sourceRevision: 's', laneRevisions: { A: 'fresh' },
    testBars: external ? [{ ...result.testBars[0]!, version: 3, itemRevision: 't3' }] : result.testBars
  });
  expect(pending.laneBaseline.A).toBe(external ? 'old' : 'fresh');
});

it.each(['own', 'other', 'mismatch', 'legacy'])('guards a queued test edit after a single rank revision (%s)', async change => {
  const previousItemRevisions: Record<string, string> = {};
  if (change === 'own' || change === 'mismatch') previousItemRevisions['test:t'] = change === 'own' ? 'rt' : 'other';
  const rows = [bar('x', 2)];
  const tests = [testBar('t', 1), testBar('u', 9)];
  const result = { sourceRevision: 'v2', items: [{ ...rows[0]!, alternateRank: 1, version: 2, itemRevision: 'x2' }],
    testBars: [{ ...testBar('t', 2), version: 2, itemRevision: 't2' }, tests[1]!],
    previousItemRevisions: change === 'legacy' ? undefined : previousItemRevisions };
  const refresh = vi.fn().mockResolvedValue({ isError: false, data: { ...result, laneRevisions: { A: 'fresh' } } });
  const options = { scope: 'test', items: rows, order: [], sourceRevision: 'v', laneRevisions: { A: 'old' },
    refresh, onStart: vi.fn(), onSuccess: vi.fn(), onError: vi.fn() };
  const hook = renderHook(() => usePlanningBoardWriteQueue(options));
  let finish!: () => void;
  const saving = new Promise<void>(resolve => { finish = resolve; });
  const submit = placementWrites(write => hook.result.current.enqueue({ ...write, save: async () => { await saving; return result; } }),
    { current: rows }, [], tests, false);
  const onFailed = vi.fn(), onSaved = vi.fn();
  const conflict = { isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_LANE' } } };
  act(() => {
    submit.drop(rows[0]!, { resourceCd: 'A', itemIds: ['x','test:t','test:u'] },
      { resourceCd: 'A', itemIds: ['test:t','x','test:u'] }, vi.fn(), vi.fn());
    hook.result.current.enqueue({ label: 'minutes', itemIds: ['test:t'], seibans: [], laneResources: ['A'],
      localRequest: { operationType: 'test-bar/minutes', payload: { sourceRevision: 'v', id: 't', expectedVersion: 1, minutes: 45 } },
      apply: display => display, onFailed, onSaved, save: async ctx => {
        if (ctx.laneGuard('grinding', ['A']).laneRevisions?.A !== 'fresh') throw conflict;
        return { laneRevisions: { A: 'final' } };
      } });
  });
  const newer = testBar('u', 12);
  expect(hook.result.current.testBarTiming.project([tests[0]!, newer])).toEqual([testBar('t', 2), newer]);
  await act(async () => { finish(); });
  if (change === 'own') expect(onSaved).toHaveBeenCalledOnce();
  else expect(onFailed).toHaveBeenCalledWith(conflict);
  hook.unmount();
});

it('anchors a drop in the order of its own process on the combined board', () => {
  const board = { category: 'all', resourceCategories: { A: 'cutting' }, processStates: { cutting: { registeredFseibans: ['T', 'S'], uncheckedFseibans: [] } } } as unknown as Parameters<typeof buildPlacement>[4];
  const merged = ['S', 'T'];
  const rows = [bar('s', null), { ...bar('t', null), fseiban: 'T' }, bar('x', 1_000_000)] as Item[];
  const shown = (items: Item[]) => planningBoardLaneBars('A', items, undefined, merged, board).map(i => i.itemId);
  expect(shown(rows)).toEqual(['x', 't', 's']);
  const { placements } = buildPlacement(bulk(['t', 'x', 's'], ['x']), rows, merged, [], board)!;
  expect(placements).toMatchObject([{ after: 't', before: 's' }]);
  expect(shown(projectPlacements(rows, merged, { placements }, undefined, board).items)).toEqual(['t', 'x', 's']);
});

it.each([[['T', 'S'], 'new'], [['S', 'T'], 'old']])('advances a waiting lane guard only while its process order is unchanged (%j)', (order, revision) => {
  const processes = (registeredFseibans: string[]) => ({ category: 'all' as const, resourceCategories: { A: 'cutting' as const },
    processStates: { cutting: { registeredFseibans, uncheckedFseibans: [] } } }) as unknown as Parameters<typeof buildPlacement>[4];
  const rows = [bar('s', null), { ...bar('t', null), fseiban: 'T' }, bar('x', 1_000_000)] as Item[];
  const write = { label: '', itemIds: [], seibans: [], laneResources: ['A'], laneBaseline: { A: 'old' }, apply: d => d, save: async () => ({}) } as PlanningBoardWrite;
  const waiting = { ...write };
  const op = { operationType: 'placements' as const, payload: { placements: [{ resourceCd: 'A', items: [ref('x')], after: null, before: 't' }] } };
  advancePlacedLanes([{ op, items: rows, order: ['S', 'T'], write: { ...write, viewedProcesses: processes(['T', 'S']) }, result: {} }], [waiting], new Set(['A']),
    { sourceRevision: 'v2', items: rows, registeredFseibans: ['S', 'T'], laneRevisions: { A: 'new' }, ...processes(order) } as Parameters<typeof advancePlacedLanes>[3]);
  expect(waiting.laneBaseline).toEqual({ A: revision });
});
