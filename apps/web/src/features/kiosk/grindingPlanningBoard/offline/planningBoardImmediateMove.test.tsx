import { act, renderHook, waitFor } from '@testing-library/react';
import { openDB } from 'idb';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';

import { placementGroups } from '../planningBoardPlacements';
import { planningBoardLaneBars } from '../sortGrindingPlanningBoardItems';

import { PlanningBoardOutboxPreconditionError, project } from './planningBoardOutbox';
import { createPlanningBoardWriteGate } from './planningBoardWriteGate';
import { useAfterPlanningBoardSave } from './useAfterPlanningBoardSave';
import { enqueueLocalPlanningBoardWrite, usePlanningBoardOutbox, useProjectedBoard } from './usePlanningBoardOutbox';

import type { Confirmed, OutboxData } from './planningBoardOutbox';
import type { PlanningBoardOperationRequest } from '@raspi-system/shared-types';

vi.mock('idb', () => ({ openDB: vi.fn() }));
vi.mock('../../../../api/client', async original => ({
  ...await original<typeof import('../../../../api/client')>(), getResolvedClientKey: () => 'device'
}));
const device = vi.hoisted(() => ({ devicePartition: 'd' }));
vi.mock('./planningBoardSnapshotStore', () => ({ partition: async () => ({ ...device }) }));

const lanes = { A: 'a1', B: 'b1' };
const ref = (itemId: string) => ({ itemId, itemRevision: 'r' + itemId, overrideVersion: 0 });
const guard = { sourceRevision: 'v1', laneRevisions: lanes };
const base = { siteKey: 's', devicePartition: 'd', category: 'grinding', plant: 'sendai', scheduleSource: 'both',
  board: { ...guard, siteKey: 's', registeredFseibans: ['1'], items: ['i', 'j', 'k'].map((id, index) => ({
    ...ref(id), version: 0, fseiban: '1', fhincd: 'P', productNo: '1', processOrder: '1', originalResourceCd: 'A', effectiveResourceCd: 'A', alternateRank: index + 1
  })), testBars: [{ ...ref('test:t'), kind: 'test', version: 1, resourceCd: 'C', alternateRank: 1, isCompleted: false, deletedAt: null }] }
} as unknown as Confirmed;
const move = (id: string, order: string[]): PlanningBoardOperationRequest => ({ operationType: 'resource-move',
  payload: { ...guard, items: order.map(ref), move: { ...ref(id), expectedMountedResourceCd: null, resourceCd: 'B' } } });
const undo: PlanningBoardOperationRequest = { operationType: 'overrides',
  payload: { ...guard, items: [{ ...ref('i'), expectedMountedResourceCd: null, resourceCd: 'A', alternateRank: 1 }] } };
const lane = (board: Confirmed['board'], cd: string) =>
  planningBoardLaneBars(cd, board.items, undefined, board.registeredFseibans, board).map(i => i.itemId);
const orderOf = (board: Confirmed['board']) => ['A', 'B'].map(cd => lane(board, cd).join('')).join('|');

async function setup() {
  device.devicePartition = 'd';
  const writes: { resolve: () => void; reject: (error: unknown) => void }[] = [];
  let stored: OutboxData | undefined;
  let marker: string | undefined;
  let closed = false;
  vi.mocked(openDB).mockResolvedValue({
    close: () => { closed = true; },
    transaction(_name: string, mode: string) {
      if (closed) throw new DOMException('closing', 'InvalidStateError');
      const ready = mode === 'readwrite' ? new Promise<void>((resolve, reject) => writes.push({ resolve, reject })) : Promise.resolve();
      return { done: Promise.resolve(), abort: vi.fn(), store: {
        async get(key: string) {
          await ready;
          if (key === 'outbox-version:d') return marker;
          return key === 'd' ? structuredClone(stored) : undefined;
        },
        async put(value: string | OutboxData) {
          if (typeof value === 'string') marker = value;
          else stored = structuredClone(value);
        }
      } };
    }
  } as unknown as Awaited<ReturnType<typeof openDB>>);
  const gate = createPlanningBoardWriteGate(() => false, () => 1, vi.fn(), () => true);
  const frames: string[] = [];
  const refresh = vi.fn(async () => true);
  const undone = vi.fn((_id?: string) => {});
  const view = renderHook(({ enabled }) => {
    const outbox = usePlanningBoardOutbox(enabled, gate, false, 60_000);
    const { localBase, projected } = useProjectedBoard(outbox, base.board, true, base, refresh);
    const order = orderOf(projected!);
    frames.push(order);
    // The page adds a move to its undo history in onSaved.
    const [history, setHistory] = useState(['x']);
    const undo = useAfterPlanningBoardSave(outbox, 'scope', () => undone(history.at(-1)));
    return { outbox, localBase, order, projected, setHistory, undo };
  }, { initialProps: { enabled: true } });
  const current = () => view.result.current;
  await waitFor(() => expect(current().localBase).toBeDefined());
  frames.length = 0;
  const onFailed = vi.fn(), onError = vi.fn(), onSaved = vi.fn(() => current().setHistory(history => [...history, 'y']));
  function write(local: PlanningBoardOperationRequest, itemIds = ['i'], laneResources = ['A', 'B'], saved: () => void = onSaved) {
    const { outbox, localBase, projected } = current();
    act(() => {
      expect(enqueueLocalPlanningBoardWrite({
        outbox, base: localBase, local, dueSource: 'excel', laneResources,
        laneBaseline: projected?.laneRevisions, laneKey: cd => cd!, itemIds,
        staleError: () => new Error(), isCurrent: () => true, onFailed, onError, onSaved: saved
      })).toBe(true);
    });
  }
  async function finish(error?: Error) {
    await act(async () => {
      await vi.waitFor(() => expect(writes).not.toHaveLength(0));
      const tx = writes.shift()!;
      if (error) tx.reject(error);
      else tx.resolve();
    });
  }
  /** Lets every write that is waiting finish. */
  async function drain() {
    for (let idle = 0; idle < 3;) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      if (writes.length) { await finish(); idle = 0; } else idle++;
    }
  }
  return { view, current, writes, write, finish, drain, frames, onFailed, onError, onSaved, undone, stored: () => stored, closed: () => closed };
}

it('moves on the first saving render, rolls back a rejected save and accepts another move', async () => {
  const h = await setup();
  const before = h.current().projected;
  h.write(move('i', ['i']));
  expect(h.frames).toEqual(['jk|i']);
  expect(h.current().outbox).toMatchObject({ saving: true, pendingCount: 0, operations: [], issues: [], blocked: false });
  expect(h.stored()).toBeUndefined();
  const error = new PlanningBoardOutboxPreconditionError();
  await h.finish(error);
  expect(h.current().projected).toEqual(before);
  expect(h.current().outbox.saving).toBe(false);
  expect(h.onFailed.mock.calls).toEqual([[error]]);
  expect(h.onError.mock.calls).toEqual([[error]]);
  h.write(move('j', ['j']), ['j']);
  await h.finish();
  expect(h.current().order).toBe('ik|j');
  expect(h.stored()?.operations).toHaveLength(1);
  h.view.unmount();
});

it('cancels the moves made on top of a failed save', async () => {
  const h = await setup();
  const before = h.current().projected;
  h.write(move('i', ['i']));
  h.write(move('j', ['j', 'i']), ['j', 'i']);
  expect(h.current().order).toBe('k|ji');
  await h.finish(new PlanningBoardOutboxPreconditionError());
  expect(h.current().projected).toEqual(before);
  expect(h.current().outbox).toMatchObject({ saving: false, pendingCount: 0, previews: [] });
  expect(h.onError).toHaveBeenCalledTimes(2);
  expect(h.stored()).toBeUndefined();
  h.write(move('j', ['j']), ['j']);
  await h.finish();
  expect(h.current().order).toBe('ik|j');
  expect(h.stored()?.operations).toHaveLength(1);
  h.view.unmount();
});

it('shows a test completion at once and undoes it, not the entry before it, while it is still being saved', async () => {
  const h = await setup();
  const completed = () => h.current().projected?.testBars?.map(bar => bar.isCompleted);
  h.write({ operationType: 'test-bar/completion', payload: { sourceRevision: 'v1', id: 't', intent: 'complete', expectedVersion: 1 } }, ['test:t'], ['A']);
  expect(completed()).toEqual([true]);
  act(() => h.current().undo());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(h.undone).not.toHaveBeenCalled();
  await h.drain();
  expect(h.undone.mock.calls).toEqual([['y']]);
  expect(completed()).toEqual([true]);
  h.view.unmount();
});

it('undoes the shown move once its save adds the history, and nothing after a failed save', async () => {
  const h = await setup();
  h.write(move('i', ['i']));
  h.current().undo();
  expect(h.undone).not.toHaveBeenCalled();
  await h.finish();
  await waitFor(() => expect(h.undone.mock.calls).toEqual([['y']]));
  h.write(move('j', ['j', 'i']), ['j', 'i']);
  h.current().undo();
  await h.finish(new PlanningBoardOutboxPreconditionError());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(h.current().order).toBe('jk|i');
  expect(h.undone).toHaveBeenCalledTimes(1);
  act(() => h.current().undo());
  expect(h.undone).toHaveBeenCalledTimes(2);
  h.view.unmount();
});

it('undoes three moves with three presses, each landing after a save but before its render', async () => {
  const h = await setup();
  act(() => h.current().setHistory(['1', '2', '3']));
  h.undone.mockImplementation((id: string) => h.write(orderA(['j', 'i', 'k']), ['i', 'j', 'k'], ['A'],
    () => h.current().setHistory(history => history.filter(entry => entry !== id))));
  act(() => h.current().undo());
  for (let press = 0; press < 2; press++) {
    await act(async () => {
      await vi.waitFor(() => expect(h.writes).not.toHaveLength(0));
      h.writes.shift()!.resolve();
      await vi.waitFor(() => expect(h.current().outbox.movesSaved()).toBeUndefined());
      expect(h.current().outbox.saving).toBe(true);
      h.current().undo();
    });
  }
  await h.drain();
  expect(h.undone.mock.calls).toEqual([['3'], ['2'], ['1']]);
  h.view.unmount();
});

const orderB = (ids: string[]): PlanningBoardOperationRequest => ({ operationType: 'resource-order/bulk', payload: { ...guard, resourceCd: 'B', items: ids.map(ref) } });
const orderA = (ids: string[]): PlanningBoardOperationRequest => ({ operationType: 'resource-order/bulk', payload: { ...guard, resourceCd: 'A', items: ids.map(ref) } });

it('keeps the second save of a move when a later move fails', async () => {
  const h = await setup();
  h.write(move('i', ['i']), ['i'], ['A', 'B'], () => h.write(orderB(['i']), ['i'], ['B']));
  h.write(move('j', ['j', 'i']), ['j', 'i']);
  await h.finish();
  await h.finish();
  await h.finish(new PlanningBoardOutboxPreconditionError());
  expect(h.onError).toHaveBeenCalledTimes(1);
  expect(h.stored()?.operations.map(op => op.operationType)).toEqual(['resource-move', 'resource-order/bulk']);
  expect(h.current().order).toBe('jk|i');
  h.view.unmount();
});

it('keeps an order on another machine when an unrelated one fails', async () => {
  const h = await setup();
  h.write(orderA(['k', 'j', 'i']), ['i', 'j', 'k'], ['A']);
  h.write(orderB(['x']), ['x'], ['B']);
  await h.finish(new PlanningBoardOutboxPreconditionError());
  await h.finish();
  expect(h.onError).toHaveBeenCalledTimes(1);
  expect(h.stored()?.operations.map(op => op.targetIds)).toEqual([['x']]);
  h.view.unmount();
});

const pin = (id: string): PlanningBoardOperationRequest => ({ operationType: 'pins', payload: { sourceRevision: 'v1', pinned: true, items: [ref(id)] } });

it.each([false, true])('saves a pin after the shown moves it was set on (failed=%s)', async failed => {
  const h = await setup();
  h.write(move('i', ['i']));
  h.write(move('j', ['j', 'i']), ['j', 'i']);
  h.write(pin('j'), ['j']);
  await h.finish();
  await h.finish(failed ? new PlanningBoardOutboxPreconditionError() : undefined);
  if (!failed) await h.finish();
  expect(h.stored()?.operations.map(op => op.operationType)).toEqual(failed ? ['resource-move'] : ['resource-move', 'resource-move', 'pins']);
  expect(h.onError).toHaveBeenCalledTimes(failed ? 2 : 0);
  h.view.unmount();
});

it('drops a waiting undo when another bar is moved before it runs', async () => {
  const h = await setup();
  h.write(move('i', ['i']));
  h.current().undo();
  h.write(move('j', ['j', 'i']), ['j', 'i']);
  await h.finish();
  await h.finish();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(h.undone).not.toHaveBeenCalled();
  h.view.unmount();
});

function asPlacement(request: PlanningBoardOperationRequest, board: Confirmed['board']): PlanningBoardOperationRequest {
  const rows = new Map(board.items.map(i => [i.itemId, i]));
  if (request.operationType === 'overrides') {
    const patch = request.payload.items[0]!;
    const sorted = board.items.map(i => i.itemId === patch.itemId ? { ...i, alternateRank: patch.alternateRank!, effectiveResourceCd: 'A' } : i);
    return { operationType: 'placements', payload: { restore: true, placements: placementGroups('A', lane({ ...board, items: sorted }, 'A'),
      new Map([[patch.itemId, sorted.find(i => i.itemId === patch.itemId)!]]), true) } };
  }
  if (request.operationType !== 'resource-order/bulk' && request.operationType !== 'resource-move') return request;
  const p = request.payload;
  const ids = p.items.map(i => i.itemId);
  const selected = 'move' in p ? [p.move.itemId] : ids;
  return { operationType: 'placements', payload: { placements: placementGroups('move' in p ? p.move.resourceCd : p.resourceCd,
    ids, new Map(selected.map(id => [id, rows.get(id)!]))) } };
}

async function runPair(wait: boolean, restore: boolean, placements = false) {
  const h = await setup();
  const write = (op: PlanningBoardOperationRequest, targets?: string[]) => h.write(placements ? asPlacement(op, h.current().projected!) : op, targets);
  write(move('i', ['i']));
  expect(h.current().order).toBe('jk|i');
  // The page records undo history only in onSaved.
  expect(h.onSaved).not.toHaveBeenCalled();
  if (wait) {
    await h.finish();
    expect(h.onSaved).toHaveBeenCalledTimes(1);
    expect(h.current().order).toBe('jk|i');
  }
  h.frames.length = 0;
  if (restore) write(undo);
  else {
    const existing = h.current().projected!.items.filter(i => i.effectiveResourceCd === 'B').map(i => i.itemId);
    write(move('j', ['j', ...existing]), placements ? ['j'] : ['j', ...existing]);
  }
  const preview = h.current().projected;
  if (!wait) {
    await h.finish();
    expect(h.current().outbox).toMatchObject({ saving: true, pendingCount: 1 });
  }
  await h.finish();
  expect(new Set(h.frames)).toEqual(new Set([restore ? 'ijk|' : 'k|ji']));
  expect(h.current().projected).toEqual(preview);
  expect(h.current().outbox).toMatchObject({ saving: false, pendingCount: 2, previews: [] });
  const ops = h.stored()!.operations;
  expect(ops).toEqual(h.current().outbox.operations);
  expect(ops.map(o => o.expected.laneRevisions)).toEqual(placements ? [undefined, undefined] : [lanes, lanes]);
  expect(ops[1]!.dependencyIds).toContain(ops[0]!.operationId);
  h.view.unmount();
  return ops.map(op => ({
    ...op, operationId: op.sequence, createdAt: 0, updatedAt: 0, stamp: null, operatedAt: null,
    dependencyIds: op.dependencyIds.map(id => ops.find(o => o.operationId === id)?.sequence)
  }));
}

it.each([false, true])('matches sequential saves when the next request arrives early (restore=%s)', async restore => {
  expect(await runPair(false, restore)).toEqual(await runPair(true, restore));
  expect(await runPair(false, restore, true)).toEqual(await runPair(true, restore, true));
});

it('previews single and bulk orders on top of saved operations', async () => {
  const h = await setup();
  h.write({ operationType: 'resource-order', payload: { ...guard, ...ref('k'), targetItemId: 'i',
    targetItemRevision: 'ri', placement: 'before' } }, ['i', 'j', 'k']);
  expect(h.current().order).toBe('kij|');
  await h.finish();
  expect(h.current().order).toBe('kij|');
  h.write({ operationType: 'resource-order/bulk', payload: { ...guard, resourceCd: 'A',
    items: ['j', 'k', 'i'].map(ref) } }, ['i', 'j', 'k']);
  expect(h.current().order).toBe('jki|');
  await h.finish();
  expect(h.current().order).toBe('jki|');
  h.view.unmount();
});

it('drops a preview when the store is disposed and ignores its late publication', async () => {
  const h = await setup();
  h.write(move('i', ['i']));
  h.view.rerender({ enabled: false });
  expect(h.current().order).toBe('ijk|');
  device.devicePartition = 'second';
  h.view.rerender({ enabled: true });
  await waitFor(() => expect(h.current().outbox.devicePartition).toBe('second'));
  await h.finish();
  expect(h.current().order).toBe('ijk|');
  expect(h.current().outbox.operations).toEqual([]);
  h.view.unmount();
});

it('keeps an unmounted store from publishing its late save into a new view', async () => {
  const first = await setup();
  first.write(move('i', ['i']));
  first.view.unmount();
  const second = await setup();
  await first.finish();
  expect(first.stored()?.operations).toHaveLength(1);
  expect(second.current().order).toBe('ijk|');
  expect(second.current().outbox.previews).toEqual([]);
  second.view.unmount();
});

it('stores the accepted edits before an unmounted page closes the database', async () => {
  const h = await setup();
  h.write(move('i', ['i']));
  h.write(move('j', ['j', 'i']), ['j', 'i']);
  h.write(pin('j'), ['j']);
  h.view.unmount();
  await h.drain();
  expect(h.stored()?.operations.map(op => op.operationType)).toEqual(['resource-move', 'resource-move', 'pins']);
  expect(h.closed()).toBe(true);
});

// Every pair of edits on the same bar, with the second one made before the first one is saved.
type Edit = { shown: boolean; make: (board: Confirmed['board']) => PlanningBoardOperationRequest };
const piece = { ...guard, fhincd: 'P', parentItemId: 'j', expectedPieceSetVersion: 0, expectedItemRevisions: {}, itemRevision: 'rj' };
const edits: Record<string, Edit> = {
  '別の機械へ移動': { shown: true, make: board => move('j', ['j', ...lane(board, 'B').filter(id => id !== 'j')]) },
  '同じ機械の並べ替え': { shown: true, make: board => {
    const cd = lane(board, 'B').includes('j') ? 'B' : 'A';
    return { operationType: 'resource-order/bulk', payload: { ...guard, resourceCd: cd, items: lane(board, cd).reverse().map(ref) } };
  } },
  '戻す・棚へ戻す': { shown: true, make: () => ({ operationType: 'overrides',
    payload: { ...guard, items: [{ ...ref('j'), expectedMountedResourceCd: null, resourceCd: 'A', alternateRank: 3 }] } }) },
  '固定': { shown: false, make: () => pin('j') },
  '完了': { shown: false, make: () => ({ operationType: 'completion',
    payload: { ...ref('j'), rowId: 'j', intent: 'complete', expectedCompleted: false } }) },
  '分割': { shown: false, make: () => ({ operationType: 'piece/split', payload: { ...piece, quantities: [1, 1] } } as PlanningBoardOperationRequest) },
  '結合': { shown: false, make: () => ({ operationType: 'piece/merge', payload: { ...piece, pieceIds: ['p', 'q'], itemRevisions: { j: 'rj' } } } as PlanningBoardOperationRequest) }
};
const targets = (request: PlanningBoardOperationRequest) => request.operationType === 'resource-move' || request.operationType === 'resource-order/bulk'
  ? request.payload.items.map(i => i.itemId) : ['j'];

async function runEdits(first: Edit, second: Edit, wait: boolean, fails: boolean, placements = false) {
  const h = await setup();
  const initial = h.current().projected!;
  const requests: PlanningBoardOperationRequest[] = [];
  const make = (edit: Edit) => {
    const board = h.current().projected!, original = edit.make(board);
    const request = placements ? asPlacement(original, board) : original;
    requests.push(structuredClone(request));
    h.write(request, targets(request));
  };
  const error = fails ? new PlanningBoardOutboxPreconditionError() : undefined;
  make(first);
  if (wait) await h.finish(error);
  if (wait) await h.drain();
  make(second);
  const shown = h.current().projected;
  if (!wait) await h.finish(error);
  await h.drain();
  const { projected, localBase, outbox } = h.current();
  const operations = h.stored()?.operations ?? [];
  // The screen, the device record and what will be sent agree.
  expect(projected).toEqual(operations.length ? project(localBase!, operations) : initial);
  expect(outbox).toMatchObject({ saving: false, previews: [], pendingCount: operations.length });
  expect(operations.map(op => op.sequence)).toEqual(operations.map((_, i) => i + 1));
  const errors = h.onError.mock.calls.length;
  h.view.unmount();
  return { initial, shown, projected, requests, errors, saved: operations.map(op => ({ type: op.operationType, payload: op.payload, targets: op.targetIds })) };
}

const pairs = Object.keys(edits).flatMap(first => Object.keys(edits).flatMap(second => [false, true].map(fails => ({ first, second, fails }))));
it.each(pairs)('placements: $first → $second (前の保存の失敗=$fails)', async ({ first, second, fails }) => {
  const before = edits[first]!, after = edits[second]!;
  const old = await runEdits(before, after, false, fails);
  const placed = await runEdits(before, after, false, fails, true);
  expect(orderOf(placed.projected!)).toEqual(orderOf(old.projected!));
  expect(placed.errors).toBe(old.errors);
  expect(placed.saved).toHaveLength(old.saved.length);
  if (before.shown && !fails) {
    const waited = await runEdits(before, after, true, false, true);
    expect(placed.saved).toEqual(waited.saved);
    expect(placed.projected).toEqual(waited.projected);
  }
});

it.each(pairs)('$first の保存中に $second (前の保存の失敗=$fails)', async ({ first, second, fails }) => {
  const before = edits[first]!, after = edits[second]!;
  const early = await runEdits(before, after, false, fails);
  if (fails && before.shown) {
    expect(early.saved).toEqual([]);
    expect(early.projected).toEqual(early.initial);
    expect(early.errors).toBe(2);
    return;
  }
  const waited = await runEdits(before, after, true, fails);
  expect(early.saved.map(op => op.type)).toEqual(waited.saved.map(op => op.type));
  expect(early.errors).toBe(waited.errors);
  if (before.shown) {
    expect(early.saved).toEqual(waited.saved);
    expect(early.projected).toEqual(waited.projected);
    if (after.shown) expect(early.shown).toEqual(early.projected);
  }
});
