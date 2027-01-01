import { act, cleanup, fireEvent, render } from '@testing-library/react';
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

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function setup(local: boolean, scenario?: 'reorder' | 'saved') {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  localStorage.clear();
  const advance = (ms = 0) => act(() => { vi.advanceTimersByTime(ms); });
  const renders = vi.fn();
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
  const screen = { drawn: true };
  function Board({ revision = 0 }: { revision?: number }) {
    renders();
    const [ops, setOps] = useState<PlanningBoardOperation[]>([]);
    publish = (op, failed) => setOps(list => failed ? list.filter(entry => entry !== op) : [...list, op]);
    const queue = usePlanningBoardWriteQueue({ scope: 'test', items: local ? project(base, ops).items : items,
      localBase: base, laneRevisions: lanes, order: seibans, sourceRevision: 'v1', refresh: vi.fn(async () => ({})),
      onStart: vi.fn(), onSuccess: vi.fn(), onError });
    preview = usePlanningBoardMovedBar(write => {
      registered.push(write.localRequest);
      return accept && queue.enqueue(write);
    }, history);
    preview.setDrawn(screen.drawn);
    const { layout } = usePlanningBoardGantt({ ...options, enabled: true, preferenceScope: 'test',
      items: queue.items });
    const bars = planningBoardVisibleBars(layout);
    target = bars.at(-1)!;
    return <section data-testid="planning-board-gantt">{resources.map(resource =>
      <div key={resource} data-gantt-lane="" data-resource-code={resource}><div data-gantt-track="">
        {bars.filter(bar => bar.resource === resource).map(({ item }) =>
          <button key={revision + item.itemId} data-gantt-bar-item={item.itemId} style={{ width: 68, left: reorder ? item.alternateRank! * 12 : 12 }}>{item.itemId}</button>)}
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
  const remountBars = () => view.rerender(<Board revision={1} />);
  return { view, screen, remountBars, build, renders, positions, source, frame, advance, change, registered, failures, onError, refuse: () => { accept = false; } };
}

describe.each([false, true])('moved bar with localOperationEnabled=%s', local => {
  it('paints the drop and undo before layout and hands each off in one commit', () => {
    const h = setup(local);
    for (const undo of [false, true]) {
      h.build.mockClear();
      h.renders.mockClear();
      h.change(0, undo);
      const resource = undo ? '300' : '301';
      expect(h.registered).toHaveLength(undo ? 1 : 0);
      expect(h.source(0).style.visibility).toBe('hidden');
      expect(h.renders).not.toHaveBeenCalled();
      expect(h.positions()).toEqual([[resource, undo ? '12px' : '80px']]);
      h.frame();
      expect(h.build).not.toHaveBeenCalled();
      expect(h.positions()).toEqual([[resource, undo ? '12px' : '80px']]);
      expect(h.registered).toHaveLength(undo ? 1 : 0);
      h.advance();
      expect(h.registered).toHaveLength(undo ? 2 : 1);
      expect(h.renders).toHaveBeenCalledOnce();
      // Only the two lanes change, so the full layout is not built again.
      expect(h.build).not.toHaveBeenCalled();
      expect(h.positions()).toEqual([[resource, '12px']]);
      expect(h.view.container.querySelector('button[aria-hidden]')).toBeNull();
    }
  });

  it('keeps only the copy visible when React replaces the source before handoff', async () => {
    const h = setup(local);
    const original = h.source(0);
    h.change();
    h.remountBars();
    await Promise.resolve();
    expect(h.source(0)).not.toBe(original);
    expect(h.positions()).toEqual([['301', '80px']]);
    expect(h.registered).toHaveLength(0);
    h.frame();
    h.advance();
    expect(h.positions()).toEqual([['301', '12px']]);
    expect(h.view.container.querySelector('button[aria-hidden]')).toBeNull();
  });

  it('keeps the copy, and no second bar, until the board that includes the move is drawn', async () => {
    const h = setup(local);
    h.screen.drawn = false;
    h.change();
    h.frame();
    h.advance();
    expect(h.registered).toHaveLength(1);
    await Promise.resolve();
    expect(h.positions()).toEqual([['301', '80px']]);
    h.screen.drawn = true;
    h.remountBars();
    expect(h.positions()).toEqual([['301', '12px']]);
    expect(h.view.container.querySelector('button[aria-hidden]')).toBeNull();
  });

  it('shows a same-lane reorder until the computed rank replaces it', () => {
    const h = setup(local, 'reorder');
    h.change();
    h.frame();
    // The drop edge at 80px minus the 68px this bar leaves behind.
    expect(h.positions()).toEqual([['300', '12px']]);
    expect(h.build).not.toHaveBeenCalled();
    h.advance();
    expect(h.positions()).toEqual([['300', '24px']]);
  });

  it('restores the saved move when undo fails', async () => {
    const h = setup(local, 'saved');
    h.change();
    h.frame();
    h.advance();
    await act(async () => { await Promise.resolve(); });
    expect(h.positions()).toEqual([['301', '12px']]);
    h.change(0, true);
    expect(h.positions()).toEqual([['300', '12px']]);
    h.frame();
    h.advance();
    await act(async () => { h.failures[0]!(new Error('undo')); });
    expect(h.positions()).toEqual([['301', '12px']]);
    expect(h.view.container.querySelector('button[aria-hidden]')).toBeNull();
  });

  it('registers both moves in order before paint and never replays on unmount', () => {
    const h = setup(local);
    h.change();
    expect(h.positions()).toEqual([['301', '80px']]);
    fireEvent.pointerDown(h.source(1));
    expect(h.registered).toHaveLength(1);
    expect(h.positions()).toEqual([['301', '12px']]);
    h.change(1);
    expect(h.positions(1)).toEqual([['300', '80px']]);
    const board = h.view.container.firstElementChild!;
    h.view.unmount();
    expect(h.registered).toMatchObject(['301', '300'].map((resourceCd, i) => ({ operationType: 'resource-move',
      payload: { sourceRevision: 'v1', move: { itemId: 'item-000' + i, itemRevision: 'revision-' + i, overrideVersion: 1, resourceCd } } })));
    h.frame();
    h.advance(100);
    expect(h.registered).toHaveLength(2);
    expect(board.querySelector('button[aria-hidden]')).toBeNull();
  });

  it.each(['click', 'keydown', 'popstate', 'pagehide', 'visibilitychange'])('registers before %s handlers', type => {
    const h = setup(local);
    const target = type === 'visibilitychange' ? document : type === 'click' ? h.source(1) : window;
    if (type === 'visibilitychange') vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const observed: number[] = [];
    target.addEventListener(type, () => observed.push(h.registered.length), { once: true });
    h.change();
    h.frame();
    act(() => { target.dispatchEvent(new Event(type, { bubbles: true })); });
    expect(observed).toEqual([1]);
    h.advance(100);
    expect(h.registered).toHaveLength(1);
  });

  it('registers once at 100ms without a frame', () => {
    const h = setup(local);
    h.change();
    h.advance(99);
    expect(h.registered).toHaveLength(0);
    h.advance(1);
    expect(h.registered).toHaveLength(1);
    h.frame();
    h.advance();
    expect(h.registered).toHaveLength(1);
  });

  it('leaves the moved bar on refused undo and cleans up an accepted undo on exit', () => {
    for (const refuse of [true, false]) {
      const h = setup(local);
      h.change();
      h.frame();
      h.advance();
      if (refuse) h.refuse();
      h.change(0, true);
      expect(h.registered).toHaveLength(1);
      if (refuse) { h.frame(); h.advance(); }
      expect(h.positions()).toEqual([[refuse ? '301' : '300', '12px']]);
      const board = h.view.container.firstElementChild!;
      h.view.unmount();
      h.frame();
      h.advance(100);
      expect(h.registered).toHaveLength(2);
      expect(board.querySelector('button[aria-hidden]')).toBeNull();
      vi.restoreAllMocks();
    }
  });

  it('keeps the source on refusal and removes the copy on save failure', async () => {
    const h = setup(local);
    h.change();
    h.frame();
    h.advance();
    await act(async () => { h.failures[0]!(new Error('save')); });
    expect(h.onError).toHaveBeenCalledOnce();
    expect(h.view.container.querySelector('button[aria-hidden]')).toBeNull();
    expect(h.positions()).toEqual([['300', '12px']]);
    h.refuse();
    h.change();
    h.frame();
    h.advance();
    expect(h.positions()).toEqual([['300', '12px']]);
  });
});
