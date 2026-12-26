import { act, renderHook, waitFor } from '@testing-library/react';
import { openDB } from 'idb';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';

import { planningBoardLaneBars } from '../sortGrindingPlanningBoardItems';

import { PlanningBoardOutboxPreconditionError } from './planningBoardOutbox';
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
  })) }
} as unknown as Confirmed;
const move = (id: string, order: string[]): PlanningBoardOperationRequest => ({ operationType: 'resource-move',
  payload: { ...guard, items: order.map(ref), move: { ...ref(id), expectedMountedResourceCd: null, resourceCd: 'B' } } });
const undo: PlanningBoardOperationRequest = { operationType: 'overrides',
  payload: { ...guard, items: [{ ...ref('i'), expectedMountedResourceCd: null, resourceCd: 'A', alternateRank: 1 }] } };
const orderOf = (board: Confirmed['board']) => ['A', 'B'].map(cd =>
  planningBoardLaneBars(cd, board.items, undefined, board.registeredFseibans, board).map(i => i.itemId).join('')).join('|');

async function setup() {
  device.devicePartition = 'd';
  const writes: { resolve: () => void; reject: (error: unknown) => void }[] = [];
  let stored: OutboxData | undefined;
  let marker: string | undefined;
  vi.mocked(openDB).mockResolvedValue({
    close: vi.fn(),
    transaction(_name: string, mode: string) {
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
  const undone = vi.fn();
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
  return { view, current, write, finish, frames, onFailed, onError, onSaved, undone, stored: () => stored };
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

async function runPair(wait: boolean, restore: boolean) {
  const h = await setup();
  h.write(move('i', ['i']));
  expect(h.current().order).toBe('jk|i');
  // The page records undo history only in onSaved.
  expect(h.onSaved).not.toHaveBeenCalled();
  if (wait) {
    await h.finish();
    expect(h.onSaved).toHaveBeenCalledTimes(1);
    expect(h.current().order).toBe('jk|i');
  }
  h.frames.length = 0;
  if (restore) h.write(undo);
  else {
    const existing = h.current().projected!.items.filter(i => i.effectiveResourceCd === 'B').map(i => i.itemId);
    h.write(move('j', ['j', ...existing]), ['j', ...existing]);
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
  expect(ops.map(o => o.expected.laneRevisions)).toEqual([lanes, lanes]);
  h.view.unmount();
  return ops.map(op => ({
    ...op, operationId: op.sequence, createdAt: 0, updatedAt: 0, stamp: null, operatedAt: null,
    dependencyIds: op.dependencyIds.map(id => ops.find(o => o.operationId === id)?.sequence)
  }));
}

it.each([false, true])('matches sequential saves when the next request arrives early (restore=%s)', async restore => {
  expect(await runPair(false, restore)).toEqual(await runPair(true, restore));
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
