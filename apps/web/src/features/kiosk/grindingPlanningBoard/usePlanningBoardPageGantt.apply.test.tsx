import { act, renderHook } from '@testing-library/react';
import { AxiosError } from 'axios';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { productionFixture } from './__perf__/fixture';
import { useDueSortHarness } from './__perf__/harness';
import * as offline from './offline/planningBoardOfflineContext';
import { planningBoardLaneBars } from './sortGrindingPlanningBoardItems';
import * as queues from './usePlanningBoardWriteQueue';

import type { OrderPreview } from './planningBoardPageModel';
import type { usePlanningBoardPageGantt } from './usePlanningBoardPageGantt';
import type { GrindingPlanningBoardItem as Item, GrindingPlanningBoardResponse } from '@raspi-system/shared-types';

const placements = vi.hoisted(() => vi.fn());
vi.mock('../../../api/domains/production-schedule/grinding-planning-board', async (original) => ({
  ...await original<object>(), updateKioskGrindingPlanningBoardPlacements: placements
}));
vi.mock('../../../api/hooks', () => ({
  useKioskGrindingPlanningBoardResourceMinutes: () => ({ data: { ownSourceResourceCds: [], values: [] } }),
  useUpdateKioskGrindingPlanningBoardResourceMinutesSource: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useKioskGrindingPlanningBoardResourceCapacity: () => ({ data: undefined }),
  useUpdateKioskGrindingPlanningBoardResourceCapacity: () => ({ mutate: vi.fn(), isPending: false, isError: false })
}));
afterEach(() => { vi.restoreAllMocks(); placements.mockReset(); });

const lanes = ['300', '301', '302'];
type Ref = { itemId: string; itemRevision: string; overrideVersion: number; orderPinned?: boolean };

/** Answers one request per `reply`, refusing old item and lane revisions as the API does. */
function fakeServer(items: Item[]) {
  const rows = new Map(items.map(item => [item.itemId, { ...item }]));
  const revisions: Record<string, number> = { '300': 0, '301': 0, '302': 0 };
  const log: string[] = [], refused: string[] = [], waiting: ((error?: Error) => void)[] = [];
  let saves = 0;
  const laneRevisions = (cds: string[]) => Object.fromEntries(cds.map(cd => [cd, `r${cd}-${revisions[cd]}`]));
  const resource = (item: Item) => item.effectiveResourceCd ?? item.originalResourceCd;
  const lane = (cd: string) => [...rows.values()].filter(item => resource(item) === cd && !item.isCompleted)
    .sort((a, b) => a.alternateRank! - b.alternateRank!).map(item => item.itemId);
  const change = (id: string, patch: Partial<Item>) => {
    const old = rows.get(id)!;
    rows.set(id, { ...old, ...patch, version: old.version + 1, itemRevision: `saved-${++saves}-${id}` });
    return rows.get(id)!;
  };
  const request = <T,>(name: string, refs: Ref[], sent: Record<string, string> | undefined, apply: () => T) => new Promise<T>((resolve, reject) => {
    log.push(name);
    waiting.push(error => {
      const stale = refs.some(ref => rows.get(ref.itemId)!.itemRevision !== ref.itemRevision || rows.get(ref.itemId)!.version !== ref.overrideVersion) ||
        Object.entries(sent ?? {}).some(([cd, value]) => laneRevisions([cd])[cd] !== value);
      if (stale) refused.push(name);
      if (error || stale) reject(error ?? new AxiosError('stale', undefined, undefined, undefined, { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_LANE' } } as never));
      else resolve(apply());
    });
  });
  const answer = (changed: Item[], cds: string[]) => {
    const previousLaneRevisions = laneRevisions(cds);
    cds.forEach(cd => revisions[cd]!++);
    return { sourceRevision: `source-${++saves}`, items: changed, previousLaneRevisions, laneRevisions: laneRevisions(cds) };
  };
  return {
    rows, revisions, log, refused, waiting, lane,
    bulk: (body: { resourceCd: string; items: Ref[]; laneRevisions?: Record<string, string> }) =>
      request(`bulk:${body.resourceCd}`, body.items, body.laneRevisions, () => answer(body.items.map((ref, i) =>
        change(ref.itemId, { alternateRank: i + 1, ...(ref.orderPinned === undefined ? {} : { orderPinned: ref.orderPinned }) })), [body.resourceCd])),
    place: (body: { placements: { resourceCd: string; after: string | null; before: string | null; items: Ref[] }[] }) =>
      request('placements', body.placements.flatMap(group => group.items), undefined, () => {
        const touched = new Set<string>(), changed = new Map<string, Item>();
        for (const group of body.placements) {
          const ids = group.items.map(ref => ref.itemId);
          const sources = ids.map(id => resource(rows.get(id)!));
          const order = lane(group.resourceCd).filter(id => !ids.includes(id));
          order.splice(group.after ? order.indexOf(group.after) + 1 : group.before ? order.indexOf(group.before) : order.length, 0, ...ids);
          order.forEach((id, i) => {
            if (ids.includes(id) || rows.get(id)!.alternateRank !== i + 1) {
              changed.set(id, change(id, { alternateRank: i + 1, effectiveResourceCd: group.resourceCd }));
            }
          });
          [group.resourceCd, ...sources].forEach(cd => touched.add(cd));
        }
        return answer([...changed.values()], [...touched]);
      }),
    pin: (body: { pinned: boolean; items: Ref[] }) => request('pins', body.items, undefined, () =>
      answer(body.items.map(ref => change(ref.itemId, { orderPinned: body.pinned })), [])),
    complete: (item: Item) => request('completion', [{ ...item, overrideVersion: item.version }], undefined, () => {
      change(item.itemId, { isCompleted: true });
      return {};
    })
  };
}

function setup() {
  const fixture = productionFixture(9, 3);
  fixture.items = fixture.items.map((item, i) => ({ ...item, alternateRank: i + 1, specialDue: null, effectiveDueDate: null,
    originalDueDate: `2026-11-${10 + i}` }));
  const server = fakeServer(fixture.items);
  placements.mockImplementation(server.place);
  const data = { siteKey: 'site', resources: lanes, sourceRevision: 'source-0', testBars: [], items: fixture.items,
    laneRevisions: { '300': 'r300-0', '301': 'r301-0', '302': 'r302-0' } } as unknown as GrindingPlanningBoardResponse;
  const refresh = async () => ({ isError: false, data: { sourceRevision: 'read', items: [...server.rows.values()],
    laneRevisions: Object.fromEntries(lanes.map(cd => [cd, `r${cd}-${server.revisions[cd]}`])) } });
  const hook = renderHook(() => {
    const [preview, setPreview] = useState<OrderPreview | null>(null);
    const [pinMode, setPinMode] = useState(false);
    const options = { data, orderPreview: preview, setOrderPreview: setPreview, writeBlocked: Boolean(preview), pinMode,
      updatePinsAsync: server.pin } as unknown as Partial<Parameters<typeof usePlanningBoardPageGantt>[0]>;
    return { ...useDueSortHarness(fixture, server.bulk as never, refresh, undefined, options), preview, setPinMode };
  });
  const now = () => hook.result.current;
  const screen = (cd: string) => planningBoardLaneBars(cd, now().queue.items, [], fixture.seibans)
    .filter(bar => !(bar as Item).isCompleted).map(bar => bar.itemId);
  const bar = (cd: string, n: number) => now().queue.items.find(item => item.itemId === screen(cd)[n])!;
  const drag = (cd: string) => act(async () => { now().page.gantt.testBarControls.reorder!(bar(cd, 0), bar(cd, 2), 'after'); });
  const move = () => act(async () => { now().page.moveResourceInGantt(bar('300', 0), '301', bar('301', 1), 'after'); });
  const pin = async () => {
    act(() => now().setPinMode(true));
    await act(async () => { now().page.togglePin(bar('300', 1)); });
    act(() => now().setPinMode(false));
  };
  const undo = () => act(async () => { now().page.undoResourceOrder(); });
  const reply = (error?: Error) => act(async () => { server.waiting.shift()!(error); });
  const drain = async () => { while (server.waiting.length) await reply(); };
  const apply = async () => {
    act(() => now().page.proposeResourceOrder());
    Object.assign(applied, now().preview!.proposal);
    for (const cd of lanes) expect(applied[cd]).not.toEqual(original[cd]);
    await act(async () => { now().page.applyResourceOrder(); });
  };
  const expectLanes = (wanted: (cd: string) => string[]) => {
    for (const cd of lanes) {
      expect(server.lane(cd)).toEqual(wanted(cd).filter(id => !server.rows.get(id)!.isCompleted));
      expect(screen(cd)).toEqual(server.lane(cd));
    }
  };
  const undoAll = async () => {
    for (let n = 0; n < 5 && now().history.length; n++) { await undo(); await drain(); }
    expect(now().history).toEqual([]);
  };
  const original = Object.fromEntries(lanes.map(cd => [cd, server.lane(cd)]));
  const applied: Record<string, string[]> = {};
  return { ...hook, fixture, server, data, now, screen, bar, drag, move, pin, undo, reply, drain, apply, expectLanes, undoAll, original, applied };
}

const bulks = ['bulk:300', 'bulk:301', 'bulk:302'];

describe('applying a lane order comparison', () => {
  it.each(['reorder', 'move', 'completion', 'pin', 'undo'] as const)('closes before the first answer and queues %s behind the orders', async action => {
    const h = setup();
    await h.apply();
    expect(h.now().preview).toBeNull();
    expect(h.server.log).toEqual(['bulk:300']);
    for (const cd of lanes) expect(h.screen(cd)).toEqual(h.applied[cd]);
    if (action === 'reorder') await h.drag('300');
    if (action === 'move') await h.move();
    if (action === 'pin') await h.pin();
    if (action === 'undo') await h.undo();
    let completed: Promise<unknown> | undefined;
    if (action === 'completion') await act(async () => {
      completed = h.now().queue.runItemWrite(h.bar('300', 1), context => h.server.complete(context.item(h.bar('300', 1))),
        { refreshLanes: true, wait: true, rowCompletion: true });
    });
    const shown = Object.fromEntries(lanes.map(cd => [cd, h.screen(cd)]));
    await h.drain();
    await completed;
    expect(h.server.refused).toEqual([]);
    expect(h.server.log).toEqual([...bulks, ...action === 'undo' ? [] : [action === 'pin' ? 'pins' : action === 'completion' ? 'completion' : 'placements']]);
    h.expectLanes(cd => action === 'completion' ? h.applied[cd]! : shown[cd]!);
    // A lane holding a completed bar refuses its undo (unchanged behaviour); the other lanes still return.
    if (action === 'completion') {
      await h.undo();
      await h.drain();
      expect(h.now().history[0]!.orders.map(order => order.resourceCd)).toEqual(['300']);
    } else await h.undoAll();
    expect(h.server.refused).toEqual([]);
    h.expectLanes(cd => action === 'completion' && cd === '300' ? h.applied[cd]! : h.original[cd]!);
    h.unmount();
  });

  it.each(['network', 'conflict'] as const)('cancels only drags on an order that was not saved (%s)', async failure => {
    const h = setup();
    await h.apply();
    await h.drag('301');
    await h.drag('302');
    const dragged = h.screen('302');
    await h.reply();
    if (failure === 'conflict') h.server.revisions['301']!++;
    await h.reply(failure === 'network' ? new Error('Network Error') : undefined);
    await h.drain();
    expect(h.server.log).toEqual(failure === 'network' ? ['bulk:300', 'bulk:301'] : [...bulks, 'placements']);
    h.expectLanes(cd => cd === '300' ? h.applied[cd]! : failure === 'conflict' && cd === '302' ? dragged : h.original[cd]!);
    await h.undoAll();
    h.expectLanes(cd => h.original[cd]!);
    h.unmount();
  });

  it('keeps the comparison open until every lane is stored for local operation', async () => {
    const stored: (() => void)[] = [];
    const enqueue = vi.fn((_request: { operationType: string }) => new Promise<string>(resolve => { stored.push(() => resolve(`op-${stored.length}`)); }));
    const useOffline = offline.usePlanningBoardOffline;
    const outbox = { saving: false, operations: [], enqueue, supportedOperations: ['placements'], movesSaved: async () => true };
    vi.spyOn(offline, 'usePlanningBoardOffline').mockImplementation(() =>
      ({ ...useOffline(), localOperationEnabled: true, outbox: outbox as never }));
    const held: { board?: GrindingPlanningBoardResponse } = {};
    const useQueue = queues.usePlanningBoardWriteQueue;
    vi.spyOn(queues, 'usePlanningBoardWriteQueue').mockImplementation(options => useQueue({ ...options,
      localBase: held.board && { devicePartition: 'd', siteKey: 'site', category: 'grinding', plant: 'sendai', scheduleSource: 'both', board: held.board } }));
    const h = setup();
    held.board = h.data;
    h.rerender();
    const store = () => act(async () => { stored.shift()!(); });
    await h.apply();
    for (let n = 0; n < 3; n++) {
      expect(h.now().preview).not.toBeNull();
      await store();
    }
    expect(h.now().preview).toBeNull();
    await h.drag('300');
    await h.move();
    await h.pin();
    await h.undo();
    while (stored.length) await store();
    expect(enqueue.mock.calls.map(([request]) => request.operationType)).toEqual([
      ...Array(3).fill('resource-order/bulk'), 'placements', 'placements', 'pins', ...Array(3).fill('resource-order/bulk')
    ]);
    h.unmount();
  });
});
