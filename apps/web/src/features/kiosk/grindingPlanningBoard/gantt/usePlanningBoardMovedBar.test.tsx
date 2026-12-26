import { act, cleanup, render } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { productionFixture } from '../__perf__/fixture';
import * as offline from '../offline/planningBoardOfflineContext';
import { project } from '../offline/planningBoardOutbox';
import { usePlanningBoardWriteQueue } from '../usePlanningBoardWriteQueue';

import { buildPlanningBoardGanttLayout, planningBoardVisibleBars } from './planningBoardGanttLayout';
import { usePlanningBoardGantt } from './usePlanningBoardGantt';
import { snapshotMovedBar, usePlanningBoardMovedBar } from './usePlanningBoardMovedBar';

import type { Confirmed } from '../offline/planningBoardOutbox';
import type { PlanningBoardWrite } from '../usePlanningBoardWriteQueue';
import type { PlanningBoardOperation } from '@raspi-system/shared-types';

vi.mock('./planningBoardGanttLayout', { spy: true });
vi.mock('../../../../api/hooks', async original => ({
  ...await original<typeof import('../../../../api/hooks')>(),
  useKioskGrindingPlanningBoardResourceMinutes: () => ({}),
  useKioskGrindingPlanningBoardResourceCapacity: () => ({}),
  useUpdateKioskGrindingPlanningBoardResourceCapacity: () => ({}),
  useUpdateKioskGrindingPlanningBoardResourceMinutesSource: () => ({})
}));
vi.mock('../offline/planningBoardOfflineQueries', () => ({
  useOfflineSameModelGroups: () => ({}), useOfflineResourceMinutes: () => ({}), useOfflineResourceCapacity: () => ({})
}));

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function setup(local: boolean, scenario?: 'reorder' | 'saved') {
  localStorage.clear();
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++next, callback); return next; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  const frame = () => act(() => {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach(callback => callback(0));
  });
  const { options, items, resources, seibans } = productionFixture(2, 2);
  const reorder = scenario === 'reorder';
  if (reorder) items[1]!.originalResourceCd = '300';
  const lanes = { '300': 'a', '301': 'b' };
  const base = { devicePartition: 'd', siteKey: 's', plant: 'sendai', scheduleSource: 'both', category: 'grinding',
    board: { items, resources, registeredFseibans: seibans, sourceRevision: 'v1', laneRevisions: lanes } } as unknown as Confirmed;
  const registered: PlanningBoardWrite['localRequest'][] = [];
  const failures: ((error: Error) => void)[] = [];
  const onError = vi.fn();
  let preview!: ReturnType<typeof usePlanningBoardMovedBar>;
  let publish!: (op: PlanningBoardOperation, failed?: boolean) => void;
  const context = offline.usePlanningBoardOffline;
  const outbox = { operations: [], enqueue: vi.fn(input => {
    const op = { ...input, sequence: failures.length, operationId: String(failures.length) };
    publish(op);
    if (scenario === 'saved' && op.sequence === 0 && op.operationType === 'resource-move') return Promise.resolve();
    return new Promise((_, reject) => failures.push(error => { publish(op, true); reject(error); }));
  }) } as unknown as ReturnType<typeof context>['outbox'];
  vi.spyOn(offline, 'usePlanningBoardOffline').mockImplementation(() => ({
    ...context(), enabled: local, localOperationEnabled: local, outbox: local ? outbox : null
  }));
  let target!: ReturnType<typeof planningBoardVisibleBars>[number];
  let accept = true;
  const history = { current: 0 };
  function Board() {
    const [ops, setOps] = useState<PlanningBoardOperation[]>([]);
    publish = (op, failed) => setOps(list => failed ? list.filter(entry => entry !== op) : [...list, op]);
    const queue = usePlanningBoardWriteQueue({ scope: 'test', items: local ? project(base, ops).items : items,
      localBase: base, laneRevisions: lanes, order: seibans, sourceRevision: 'v1', refresh: vi.fn(async () => ({})),
      onStart: vi.fn(), onSuccess: vi.fn(), onError });
    preview = usePlanningBoardMovedBar(write => {
      registered.push(write.localRequest);
      return accept && queue.enqueue(write);
    }, history);
    const { layout } = usePlanningBoardGantt({ ...options, enabled: true, preferenceScope: 'test',
      items: queue.items, holdLayout: preview.holding });
    const bars = planningBoardVisibleBars(layout);
    target = bars.at(-1)!;
    return <section data-testid="planning-board-gantt">{resources.map(resource =>
      <div key={resource} data-gantt-lane="" data-resource-code={resource}><div data-gantt-track="">
        {bars.filter(bar => bar.resource === resource).map(({ item }) =>
          <button key={item.itemId} data-gantt-bar-item={item.itemId} style={{ left: reorder ? item.alternateRank! * 12 : 12 }}>{item.itemId}</button>)}
      </div></div>)}</section>;
  }
  const view = render(<Board />);
  const build = vi.mocked(buildPlanningBoardGanttLayout);
  build.mockClear();
  const source = (index: number) => view.container.querySelector<HTMLElement>(`[data-gantt-bar-item="${items[index]!.itemId}"]`)!;
  const positions = (index = 0) => Array.from(view.container.querySelectorAll('button'))
    .filter(node => node.textContent === items[index]!.itemId && node.style.visibility !== 'hidden')
    .map(node => [node.closest<HTMLElement>('[data-resource-code]')!.dataset.resourceCode, node.style.left]);
  function change(index = 0, undo = false) {
    const { itemId, itemRevision, version } = items[index]!;
    const resourceCd = reorder ? '300' : resources[undo ? index : 1 - index]!;
    const ref = { itemId, itemRevision, overrideVersion: version };
    const register = () => {
      if (!undo) history.current++;
      preview.enqueueWrite({ label: 'move', itemIds: [itemId], seibans, laneResources: resources,
        localRequest: reorder ? { operationType: 'resource-order/bulk', payload: { sourceRevision: 'v1', resourceCd,
          items: [{ itemId: items[1]!.itemId, itemRevision: items[1]!.itemRevision, overrideVersion: 1 }, ref] } }
          : undo ? { operationType: 'overrides', payload: { sourceRevision: 'v1', items: [{ ...ref, expectedMountedResourceCd: null, resourceCd }] } }
          : { operationType: 'resource-move', payload: { sourceRevision: 'v1', items: [ref],
          move: { ...ref, expectedMountedResourceCd: null, resourceCd } } },
        apply: display => ({ ...display, items: display.items.map(item => reorder
          ? { ...item, alternateRank: item.itemId === itemId ? 2 : 1 } : item.itemId === itemId
          ? { ...item, effectiveResourceCd: resourceCd } : item) }),
        save: () => scenario === 'saved' && !undo
          ? Promise.resolve({ items: [{ ...items[index]!, effectiveResourceCd: resourceCd, version: 2, itemRevision: 'saved' }] })
          : new Promise((_, reject) => failures.push(reject)), recoverAfterFailure: () => false });
    };
    act(() => {
      if (undo) preview.undo(history.current, register);
      else preview.place(source(index), snapshotMovedBar(source(index)),
        { resource: resourceCd, left: 80, bar: target, placement: 'after' }, register);
    });
  }
  return { view, build, positions, frame, change, registered, failures, onError, refuse: () => { accept = false; } };
}

describe.each([false, true])('moved bar with localOperationEnabled=%s', local => {
  it('paints the drop and undo before layout and hands each off in one commit', () => {
    const h = setup(local);
    for (const undo of [false, true]) {
      h.build.mockClear();
      h.change(0, undo);
      const resource = undo ? '300' : '301';
      expect(h.registered).toHaveLength(undo ? 2 : 1);
      expect(h.positions()).toEqual([[resource, undo ? '12px' : '80px']]);
      h.frame();
      expect(h.build).not.toHaveBeenCalled();
      expect(h.positions()).toEqual([[resource, undo ? '12px' : '80px']]);
      h.frame();
      expect(h.build).toHaveBeenCalled();
      expect(h.positions()).toEqual([[resource, '12px']]);
      expect(h.view.container.querySelector('button[aria-hidden]')).toBeNull();
    }
  });

  it('shows a same-lane reorder until the computed rank replaces it', () => {
    const h = setup(local, 'reorder');
    h.change();
    h.frame();
    // The drop edge at 80px minus the 68px this bar leaves behind.
    expect(h.positions()).toEqual([['300', '12px']]);
    expect(h.build).not.toHaveBeenCalled();
    h.frame();
    expect(h.positions()).toEqual([['300', '24px']]);
  });

  it('restores the saved move when undo fails', async () => {
    const h = setup(local, 'saved');
    h.change();
    await act(async () => { await Promise.resolve(); });
    h.frame();
    h.frame();
    expect(h.positions()).toEqual([['301', '12px']]);
    h.change(0, true);
    expect(h.positions()).toEqual([['300', '12px']]);
    await act(async () => { h.failures[0]!(new Error('undo')); });
    expect(h.positions()).toEqual([['301', '12px']]);
    expect(h.view.container.querySelector('button[aria-hidden]')).toBeNull();
  });

  it('registers both moves in order before paint and never replays on unmount', () => {
    const h = setup(local);
    h.change();
    h.change(1);
    expect(h.positions()).toEqual([['301', '80px']]);
    expect(h.positions(1)).toEqual([['300', '80px']]);
    expect(h.registered).toMatchObject(['301', '300'].map((resourceCd, i) => ({ operationType: 'resource-move',
      payload: { sourceRevision: 'v1', move: { itemId: 'item-000' + i, itemRevision: 'revision-' + i, overrideVersion: 1, resourceCd } } })));
    const board = h.view.container.firstElementChild!;
    h.view.unmount();
    h.frame();
    h.frame();
    expect(h.registered).toHaveLength(2);
    expect(board.querySelector('button[aria-hidden]')).toBeNull();
  });

  it('leaves the moved bar on refused undo and cleans up an accepted undo on exit', () => {
    for (const refuse of [true, false]) {
      const h = setup(local);
      h.change();
      h.frame();
      h.frame();
      if (refuse) h.refuse();
      h.change(0, true);
      expect(h.positions()).toEqual([[refuse ? '301' : '300', '12px']]);
      const board = h.view.container.firstElementChild!;
      h.view.unmount();
      h.frame();
      h.frame();
      expect(h.registered).toHaveLength(2);
      expect(board.querySelector('button[aria-hidden]')).toBeNull();
      vi.restoreAllMocks();
    }
  });

  it('keeps the source on refusal and removes the copy on save failure', async () => {
    const h = setup(local);
    h.change();
    await act(async () => { h.failures[0]!(new Error('save')); });
    expect(h.onError).toHaveBeenCalledOnce();
    expect(h.view.container.querySelector('button[aria-hidden]')).toBeNull();
    expect(h.positions()).toEqual([['300', '12px']]);
    h.refuse();
    h.change();
    expect(h.positions()).toEqual([['300', '12px']]);
  });
});
