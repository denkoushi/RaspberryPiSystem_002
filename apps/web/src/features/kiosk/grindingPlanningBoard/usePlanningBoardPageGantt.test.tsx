import { GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT } from '@raspi-system/shared-types';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { api } from '../../../api/http';

import { productionFixture } from './__perf__/fixture';
import { useDueSortHarness } from './__perf__/harness';
import { usePlanningBoardShelfReturn } from './gantt/usePlanningBoardShelfReturn';
import * as offline from './offline/planningBoardOfflineContext';
import { supportsBoardPlacements } from './offline/usePlanningBoardOfflineConfig';
import { planningBoardLaneBars, resolveGrindingPlanningBoardResource, sortGrindingPlanningBoardItems } from './sortGrindingPlanningBoardItems';
import * as queues from './usePlanningBoardWriteQueue';

import type { GanttBar } from './gantt/planningBoardGanttLayout';
import type { OrderPreview } from './planningBoardPageModel';
import type { usePlanningBoardPageGantt } from './usePlanningBoardPageGantt';
import type { PlanningBoardWrite } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardResponse, GrindingPlanningBoardResourceMoveRequest, GrindingPlanningBoardResourceOrderBulkRequest, GrindingPlanningBoardResourceOrderResponse, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

vi.mock('./planningBoardPlacementSwitch', () => ({ USE_PLACEMENTS: true }));
vi.mock('./offline/usePlanningBoardOfflineConfig', () => ({ supportsBoardPlacements: vi.fn(() => false) }));
const capacity = vi.hoisted(() => ({ isPending: false }));
vi.mock('../../../api/hooks', () => ({
  useKioskGrindingPlanningBoardResourceMinutes: () => ({ data: { ownSourceResourceCds: ['305'], values: [] } }),
  useUpdateKioskGrindingPlanningBoardResourceMinutesSource: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useKioskGrindingPlanningBoardResourceCapacity: () => ({ data: undefined }),
  useUpdateKioskGrindingPlanningBoardResourceCapacity: () => ({ mutate: vi.fn(), ...capacity, isError: false })
}));

type PageOptions = Partial<Parameters<typeof usePlanningBoardPageGantt>[0]>;
function setup(fixture = productionFixture(30, 2), pageOptions: PageOptions = {}) {
  const requests: { request: GrindingPlanningBoardResourceOrderBulkRequest; resolve: (value: GrindingPlanningBoardResourceOrderResponse) => void;
    reject: (error: Error) => void }[] = [];
  const save = vi.fn((request: GrindingPlanningBoardResourceOrderBulkRequest) => new Promise<GrindingPlanningBoardResourceOrderResponse>((resolve, reject) => {
    requests.push({ request, resolve, reject });
  }));
  const refresh = vi.fn().mockResolvedValue({ isError: false });
  const hook = renderHook((options) => useDueSortHarness(fixture, save, refresh, undefined, options), { initialProps: pageOptions });
  const acknowledge = async (index: number) => {
    const { request, resolve } = requests[index];
    await act(async () => { resolve({ sourceRevision: `source-${index + 1}`,
      items: request.items.map(({ itemId, overrideVersion }, rank) => ({ ...fixture.items.find((item) => item.itemId === itemId)!,
        alternateRank: rank + 1, itemRevision: `saved-${index}-${itemId}`, version: (overrideVersion ?? 0) + 1 })) }); });
  };
  return { ...hook, requests, save, refresh, acknowledge };
}

function boardData(fixture: ReturnType<typeof productionFixture>, testBars: GrindingPlanningBoardTestBar[] = []): GrindingPlanningBoardResponse {
  return { siteKey: 'site', category: 'grinding', view: 'resource', sourceRevision: 'source-0',
    boardVersion: 1, registeredFseibans: fixture.seibans, uncheckedFseibans: [], seibanOrder: fixture.seibans,
    resources: fixture.resources, items: fixture.items, testBars, load: [], unknownRequiredMinutesCount: 0,
    seibanProgress: {}, snapshotId: 'snapshot-0', nextCursor: null };
}

function mixedLane() {
  const fixture = productionFixture(4, 1);
  fixture.items = fixture.items.map((item, index) => ({ ...item, itemId: ['S1', 'S2', 'A', 'B'][index],
    fhincd: `part-${index}`, processOrder: '10', alternateRank: [1, 2, 1, 3][index],
    specialDue: index < 2 ? { kind: 'today', expiresAt: '2026-11-05T17:00:00+09:00' } : null }));
  const test: GrindingPlanningBoardTestBar = { kind: 'test', itemId: 'test:22a2ef84-772f-4822-b4e3-bc1c930a9c83',
    itemRevision: 'test:r1', version: 1, sequence: 1, name: 'T', resourceCd: '300', minutes: 30,
    alternateRank: 2, isCompleted: false, completedAt: null, deletedAt: null };
  const data = boardData(fixture, [test]);
  return { fixture, data, test, order: ['S1', 'S2', 'A', test.itemId, 'B'] };
}

it.each([true, false])('judges a reordered test bar by its latest record, not the drawn one (latest completed=%s)', isCompleted => {
  const { fixture, data, test } = mixedLane();
  const h = setup(fixture, { data: { ...data, testBars: [{ ...test, version: 2, isCompleted }] } });
  act(() => { h.result.current.page.gantt.testBarControls.reorder!({ ...test, isCompleted: !isCompleted }, fixture.items[3]!, 'after'); });
  expect(h.result.current.queue.pending).toBe(!isCompleted);
  h.unmount();
});

it('falls back on undo 404 and removes history only after the queued bulk order is saved', async () => {
  const fixture = productionFixture(3, 1);
  fixture.items = fixture.items.map(item => ({ ...item, specialDue: null }));
  const data = { ...boardData(fixture), laneRevisions: { '300': 'old' } };
  const [a, b, c] = fixture.items;
  const saved = { ...a!, itemRevision: 'moved', version: 2, alternateRank: 4 };
  const put = vi.spyOn(api, 'put').mockResolvedValueOnce({ data: { items: [saved], sourceRevision: 'source-1' } })
    .mockRejectedValueOnce({ response: { status: 404 } });
  vi.mocked(supportsBoardPlacements).mockReturnValue(true);
  try {
    const h = setup(fixture, { data });
    const order = () => planningBoardLaneBars('300', h.result.current.queue.items, undefined, fixture.seibans).map(i => i.itemId);
    const original = order();
    h.refresh.mockResolvedValueOnce({ isError: false, data: { ...data, items: [saved, b, c],
      sourceRevision: 'source-1', laneRevisions: { '300': 'placed' } } });
    await act(async () => { h.result.current.page.gantt.testBarControls.reorder!(a!, c!, 'after'); });
    expect(order()).toEqual([b!.itemId, c!.itemId, a!.itemId]);
    expect(h.result.current.history).toHaveLength(1);
    await act(async () => { h.result.current.page.undoResourceOrder(); });
    expect(put).toHaveBeenCalledTimes(2);
    expect(put.mock.calls[1]![0]).toMatch(/\/placements$/);
    expect(put.mock.calls[1]![1]).toMatchObject({ restore: true });
    expect(h.refresh).toHaveBeenCalledOnce();
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]!.request.laneRevisions).toEqual({ '300': 'placed' });
    expect(h.requests[0]!.request.items.map(i => i.itemId)).toEqual(original);
    expect(h.result.current.history).toHaveLength(1);
    await act(async () => h.requests[0]!.resolve({ sourceRevision: 'source-2', laneRevisions: { '300': 'restored' },
      items: [{ ...a!, itemRevision: 'restored', version: 3 }] }));
    expect(order()).toEqual(original);
    expect(h.result.current.history).toEqual([]);
    expect(h.result.current.queue.pending).toBe(false);
    expect(h.result.current.queue.blocked).toBe(false);
    h.unmount();
  } finally {
    vi.mocked(supportsBoardPlacements).mockReturnValue(false);
    put.mockRestore();
  }
});

it.each([false, true])('sends alternating pin and undo against rank neighbours (transfer=%s)', async transfer => {
  const fixture = productionFixture(4, 1);
  fixture.resources.push('301');
  fixture.items = fixture.items.map((item, i) => ({ ...item, kind: 'piece', unitRequiredMinutes: 30,
    pieceId: item.itemId, piecePosition: 1, fhincd: String(i), specialDue: null, originalResourceCd: i === 3 ? '301' : '300' }));
  const [first, checked, , incoming] = fixture.items;
  const item = transfer ? incoming! : first!;
  const key = JSON.stringify([checked!.fseiban, checked!.fhincd, checked!.productNo, '300']);
  const pinned = { ...item, effectiveResourceCd: '300', alternateRank: 1, orderPinned: true, itemRevision: 'pinned', version: 2 };
  const put = vi.spyOn(api, 'put').mockResolvedValueOnce({ data: { items: [pinned], sourceRevision: 'source-0' } })
    .mockResolvedValueOnce({ data: { items: [{ ...item, orderPinned: false, itemRevision: 'undo', version: 3 }], sourceRevision: 'source-0' } });
  vi.mocked(supportsBoardPlacements).mockReturnValue(true);
  const h = setup(fixture, { data: boardData(fixture), alternatePartKeys: [key] });
  try {
    await act(async () => {
      if (transfer) h.result.current.page.moveResourceInGantt(item, '300', checked!, 'before');
      else h.result.current.page.reorderAlternate!(item, checked!, 'before');
    });
    expect(put.mock.calls[0]![1]).toMatchObject({ placements: [{ resourceCd: '300', after: null,
      before: transfer ? first!.itemId : checked!.itemId, items: [{ itemId: item.itemId, orderPinned: true },
        // The checked bar was shown ahead of its rank, so its rank follows the screen.
        ...transfer ? [{ itemId: checked!.itemId }] : []] }] });
    await act(async () => { h.result.current.page.undoResourceOrder(); });
    expect(put.mock.calls[1]![1]).toMatchObject({ restore: true, placements: expect.arrayContaining([expect.objectContaining({ resourceCd: item.originalResourceCd,
      after: null, before: transfer ? null : checked!.itemId,
      items: [expect.objectContaining({ itemId: item.itemId, orderPinned: false, itemRevision: 'pinned' })] })]) });
    expect(h.requests).toHaveLength(0);
    expect(h.result.current.history).toHaveLength(0);
  } finally {
    h.unmount();
    vi.mocked(supportsBoardPlacements).mockReturnValue(false);
    put.mockRestore();
  }
});

describe('planning board mixed test-bar order', () => {
  it.each([false, true])('reports a blocked reorder across bands or during a save (pending=%s)', pending => {
    const { fixture, data, test } = mixedLane();
    const notify = vi.fn();
    const h = setup(fixture, { data, notify, hasPendingSeiban: () => pending });
    act(() => { h.result.current.page.gantt.testBarControls.reorder!(fixture.items[pending ? 2 : 0]!, test, 'before'); });
    expect(notify).toHaveBeenCalledExactlyOnceWith(pending ? 'この製番の変更を反映しています。終わってから並べ替えてください。' : '投入済みや特別納期が違う棒とは並べ替えできません。', 'error');
    expect(h.requests).toHaveLength(0);
    h.unmount();
  });

  it('snapshots special-due bands before ranks when sending a test-bar reorder', () => {
    const { fixture, data, test, order } = mixedLane();
    const h = setup(fixture, { data });
    act(() => h.result.current.page.gantt.testBarControls.reorder!(test, fixture.items[3]!, 'before'));
    expect(h.requests[0].request).toMatchObject({ movedIds: [test.itemId] });
    expect(h.requests[0].request.items.map((item) => item.itemId)).toEqual(order);
    h.unmount();
  });

  it('undoes visible slots in band/rank order while preserving an unarrived normal bar', () => {
    const { fixture, data, order } = mixedLane();
    fixture.items[2] = { ...fixture.items[2], arrived: false };
    const h = setup(fixture, { data, arrivalFilterEnabled: true,
      resourceOrderHistory: [{ id: 1, scope: 'perf:grinding', orders: [{ resourceCd: '300', itemIds: order }] }] });
    act(() => h.result.current.page.undoResourceOrder());
    expect(h.requests[0].request.items.map((item) => item.itemId)).toEqual(order);
    h.unmount();
  });

  it.each([false, true])('saves the proposal revision after a newer board arrives (test bars: %s)', (withTest) => {
    const { fixture, data } = mixedLane();
    fixture.items = fixture.items.filter((item) => !item.specialDue).map((item, index) => ({ ...item,
      originalDueDate: index ? '2026-11-05' : '2026-11-20', effectiveDueDate: null }));
    const setOrderPreview = vi.fn();
    const options: PageOptions = { data: { ...data, items: fixture.items, testBars: withTest ? data.testBars : [] }, setOrderPreview };
    const h = setup(fixture, options);
    act(() => h.result.current.page.proposeResourceOrder());
    const preview: OrderPreview = setOrderPreview.mock.calls[0][0];
    expect(preview.sourceRevision).toBe('source-0');
    h.rerender({ ...options, sourceRevision: 'source-newer', orderPreview: preview,
      data: { ...options.data!, sourceRevision: 'source-newer' } });
    act(() => h.result.current.page.applyResourceOrder());
    expect(h.requests[0].request.sourceRevision).toBe(preview.sourceRevision);
    h.unmount();
  });
});

describe('refused order notices', () => {
  const messages = (verb: string, retry: string) => ({ reported: undefined, busy: `前の変更を反映しています。終わってから${retry}`,
    seiban: `この製番の変更を反映しています。終わってから${retry}`, changed: `対象の工程が変わったため${verb}ません。表示を確認してください。` });
  it.each((['apply', 'machines', 'undo'] as const).flatMap(action => (['reported', 'busy', 'seiban', 'changed'] as const).map(reason => ({ action, reason }))))(
    'keeps the reason a queue refused $action ($reason)', ({ action, reason }) => {
      const { fixture } = mixedLane();
      fixture.items = fixture.items.filter(item => !item.specialDue).map((item, index) => ({ ...item,
        originalDueDate: index ? '2026-11-05' : '2026-11-20', effectiveDueDate: null }));
      const lane = fixture.items.map(item => item.itemId), notify = vi.fn(), setOrderPreview = vi.fn();
      const proposed = setup(fixture, { data: boardData(fixture), setOrderPreview });
      act(() => proposed.result.current.page.proposeResourceOrder());
      proposed.unmount();
      const preview: OrderPreview = { ...setOrderPreview.mock.calls[0]![0], current: { '300': lane }, proposal: { '300': [...lane].reverse() },
        ...(action === 'machines' ? { resourceChanges: [{ itemId: lane[0]!, previousResourceCd: '300', resourceCd: '301' }] } : {}) };
      setOrderPreview.mockClear();
      const h = setup(fixture, { data: boardData(fixture), notify, setOrderPreview, orderPreview: action === 'undo' ? null : preview,
        hasPendingSeiban: () => reason === 'seiban',
        enqueueWrite: write => { if (reason !== 'seiban') write.onRefused?.(reason); return false; },
        enqueueOverrides: (...args) => { if (reason !== 'seiban') args[5]?.onRefused?.(reason); return false; },
        resourceOrderHistory: action === 'undo' ? [{ id: 1, scope: 'perf:grinding', orders: [{ resourceCd: '300', itemIds: lane }] }] : [] });
      act(() => { if (action === 'undo') h.result.current.page.undoResourceOrder(); else h.result.current.page.applyResourceOrder(); });
      const message = (action === 'undo' ? messages('順番を戻せ', '戻してください。') : messages('並べ替えでき', '並べ替えてください。'))[reason];
      if (message) expect(notify).toHaveBeenCalledExactlyOnceWith(message, 'error');
      else expect(notify).not.toHaveBeenCalled();
      if (action !== 'undo') expect(setOrderPreview).toHaveBeenCalledExactlyOnceWith(null);
      h.unmount();
    });

  it.each((['machine', 'placement', 'placedMachine'] as const).flatMap(route => (['reported', 'blocked', 'busy', 'changed'] as const).map(reason => ({ route, reason }))))(
    'keeps the reason a $route undo was refused ($reason)', ({ route, reason }) => {
      const { fixture } = mixedLane(), notify = vi.fn(), refuse = vi.fn();
      const [item, next] = fixture.items as [typeof fixture.items[0], typeof fixture.items[0]];
      vi.mocked(supportsBoardPlacements).mockReturnValue(route !== 'machine');
      try {
        const h = setup(fixture, { data: boardData(fixture), notify, hasPendingSeiban: () => false,
          enqueueWrite: write => { refuse(write.label); if (reason !== 'changed') write.onRefused?.(reason); return false; },
          enqueueOverrides: (...args) => { refuse(args[2]); if (reason !== 'changed') args[5]?.onRefused?.(reason); return false; },
          resourceOrderHistory: [{ id: 1, scope: 'perf:grinding', orders: [{ resourceCd: '300', itemIds: [next.itemId, item.itemId],
            ...(route !== 'machine' ? { undoPlacement: { operationType: 'placements' as const, movedIds: [item.itemId], payload: { restore: true,
              placements: [{ resourceCd: '300', after: next.itemId, before: null, items: [{ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version }] }] } } } : {}) }],
          ...(route !== 'placement' ? { restoreResources: [{ itemId: item.itemId, resourceCd: '301' }] } : {}) }] });
        act(() => h.result.current.page.undoResourceOrder());
        expect(refuse).toHaveBeenCalledExactlyOnceWith(route === 'machine' ? '資源CDを戻す' : '順番を戻す');
        const message = { reported: undefined, blocked: '最新の表示を読み込めていません。画面を開き直してから戻してください。',
          busy: '前の変更を反映しています。終わってから戻してください。',
          changed: `対象の工程が変わったため${route === 'placement' ? '順番を戻せません' : '移動を戻せません'}。表示を確認してください。` }[reason];
        if (message) expect(notify).toHaveBeenCalledExactlyOnceWith(message, 'error');
        else expect(notify).not.toHaveBeenCalled();
        h.unmount();
      } finally { vi.mocked(supportsBoardPlacements).mockReturnValue(false); }
    });

  it.each(['missing', 'unread', 'completed', 'completedMove', 'never from the shelf'] as const)('tells why a bar dragged back to the shelf stays put (%s)', reason => {
    const { fixture } = mixedLane(), notify = vi.fn(), ids = fixture.items.map(item => item.itemId);
    const dragged = fixture.items[1]!;
    fixture.items = fixture.items.filter(item => reason !== 'missing' || item !== dragged).map(item => ({ ...item, specialDue: null,
      isCompleted: reason.startsWith('completed') && item === dragged, effectiveResourceCd: reason === 'completedMove' && item === dragged ? '301' : null }));
    try {
      const h = setup(fixture, { notify, bulkReady: reason !== 'unread', resourceOrderHistory: reason === 'never from the shelf' ? [] : [{ id: 1, scope: 'perf:grinding', shelfItemId: ids[1],
        orders: [{ resourceCd: '300', itemIds: ids }] }] });
      act(() => { expect(h.result.current.page.ganttMoves.onShelfReturn(dragged)).toBe(false); });
      const message = reason === 'never from the shelf' ? undefined
        : reason === 'unread' ? '最新の表示を読み込めていません。画面を開き直してから戻してください。'
        : `対象の工程が変わったため${reason === 'completedMove' ? '移動' : '順番'}を戻せません。表示を確認してください。`;
      if (message) expect(notify).toHaveBeenCalledExactlyOnceWith(message, 'error');
      else expect(notify).not.toHaveBeenCalled();
      expect(h.requests).toHaveLength(0);
      h.unmount();
    } finally { capacity.isPending = false; }
  });

  it.each([
    ['loading', true, false, '一覧を読み込んでいます。終わってからもう一度操作してください。'],
    ['write blocked', true, true, '最新の表示を読み込めていません。画面を開き直してから並べ替えてください。'],
    ['load failed', false, false, '最新の表示を読み込めていません。画面を開き直してから並べ替えてください。']
  ] as const)('tells why a pin cannot be changed while the list is not ready (%s)', (_name, boardLoading, queueBlocked, message) => {
    const { fixture } = mixedLane(), notify = vi.fn();
    const h = setup(fixture, { notify, bulkReady: false, boardLoading, pinMode: true,
      ...(queueBlocked ? { writeQueue: { blocked: true } as never } : {}) });
    act(() => h.result.current.page.togglePin(fixture.items[0]!));
    expect(notify).toHaveBeenCalledExactlyOnceWith(message, 'error');
    h.unmount();
  });

  it.each([[true, '一覧を読み込んでいます。終わってからもう一度操作してください。'], [false, '最新の表示を読み込めていません。画面を開き直してから並べ替えてください。']] as const)(
    'tells why a dropped bar cannot move in an alternating lane before the whole list is read (loading=%s)', (boardLoading, message) => {
      const fixture = productionFixture(3, 1), notify = vi.fn();
      fixture.items = fixture.items.map((item, i) => ({ ...item, kind: 'piece', unitRequiredMinutes: 30, pieceId: item.itemId, piecePosition: 1, fhincd: String(i), specialDue: null }));
      const [a, b, c] = fixture.items;
      const alternatePartKeys = [JSON.stringify([b!.fseiban, b!.fhincd, b!.productNo, '300'])];
      const h = setup(fixture, { notify, data: boardData(fixture), alternatePartKeys, bulkReady: false, boardLoading });
      act(() => { h.result.current.page.gantt.testBarControls.reorder!(a!, c!, 'after'); });
      expect(notify).toHaveBeenCalledExactlyOnceWith(message, 'error');
      expect(h.requests).toHaveLength(0);
      h.unmount();
    });

  it.each((['apply', 'undo'] as const).flatMap(action => [false, true].map(completed => ({ action, completed }))))(
    'names the machine move it refuses during a save ($action, completed=$completed)', ({ action, completed }) => {
      const { fixture } = mixedLane();
      fixture.items = fixture.items.filter(item => !item.specialDue).map((item, index) => ({ ...item,
        originalDueDate: index ? '2026-11-05' : '2026-11-20', effectiveDueDate: null }));
      const lane = fixture.items.map(item => item.itemId), notify = vi.fn(), enqueueOverrides = vi.fn(() => true), setOrderPreview = vi.fn();
      const proposed = setup(fixture, { data: boardData(fixture), setOrderPreview });
      act(() => proposed.result.current.page.proposeResourceOrder());
      proposed.unmount();
      fixture.items = fixture.items.map((item, index) => ({ ...item, isCompleted: completed && !index }));
      const h = setup(fixture, { data: boardData(fixture), notify, setOrderPreview, hasPendingSeiban: () => true, enqueueOverrides,
        orderPreview: action === 'undo' ? null : { ...setOrderPreview.mock.calls[0]![0], current: { '300': lane }, proposal: { '300': [...lane].reverse() },
          resourceChanges: lane.map(itemId => ({ itemId, previousResourceCd: '300', resourceCd: '301' })) },
        resourceOrderHistory: action === 'undo' ? [{ id: 1, scope: 'perf:grinding', orders: [{ resourceCd: '300', itemIds: lane }],
          restoreResources: lane.map(itemId => ({ itemId, resourceCd: '301' })) }] : [] });
      act(() => { if (action === 'undo') h.result.current.page.undoResourceOrder(); else h.result.current.page.applyResourceOrder(); });
      const message = !completed ? `この製番の変更を反映しています。終わってから${action === 'undo' ? '戻してください。' : '並べ替えてください。'}`
        : `対象の工程が変わったため${action === 'undo' ? '移動を戻せません' : '並べ替えできません'}。表示を確認してください。`;
      expect(notify).toHaveBeenCalledExactlyOnceWith(message, 'error');
      expect(enqueueOverrides).not.toHaveBeenCalled();
      h.unmount();
    });
});

describe('planning board due order', () => {
  it('excludes missing-hours markers from due ordering and automatic proposals', () => {
    const fixture = productionFixture(30, 1);
    fixture.items = fixture.items.map((item, index) => ({ ...item, specialDue: null, originalDueDate: `2026-11-${String(30 - index).padStart(2, '0')}`, effectiveDueDate: null }));
    fixture.items[0] = { ...fixture.items[0], standardHoursMissing: true, requiredMinutes: null, requiredMinutesKnown: false };
    const setOrderPreview = vi.fn();
    const h = setup(fixture, { setOrderPreview });
    act(() => h.result.current.page.sortResourceOrdersByDue());
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0].request.items).toHaveLength(29);
    expect(h.requests[0].request.items.some((item) => item.itemId === fixture.items[0].itemId)).toBe(false);
    h.unmount();
    const proposal = setup(fixture, { setOrderPreview });
    act(() => proposal.result.current.page.proposeResourceOrder());
    const preview = setOrderPreview.mock.calls.at(-1)?.[0] as OrderPreview;
    expect(preview).toBeDefined();
    expect(Object.values(preview.proposal).flat()).not.toContain(fixture.items[0].itemId);
    proposal.unmount();
  });

  it('keeps special due bands first, then due date, process and itemId, and excludes completed work', () => {
    const fixture = productionFixture(8, 1);
    fixture.items = fixture.items.map((item, i) => ({ ...item, fseiban: fixture.seibans[0],
      alternateRank: i + 1, specialDue: i < 2 ? { kind: 'today', expiresAt: i ? '2026-11-05T10:00:00Z' : '2026-11-05T11:00:00Z' } : null,
      originalDueDate: i === 2 ? null : i === 6 ? '2026-11-08' : '2026-11-09', effectiveDueDate: null,
      processOrder: i === 3 ? '20' : '10', itemId: i === 4 ? 'z' : i === 5 ? 'a' : item.itemId, isCompleted: i === 7 }));
    const h = setup(fixture);
    act(() => h.result.current.page.sortResourceOrdersByDue());
    expect(h.requests[0].request.items.map((item) => item.itemId)).toEqual(['item-0001', 'item-0000', 'item-0006', 'a', 'z', 'item-0003', 'item-0002']);
    expect(h.result.current.queue.items.find((item) => item.itemId === 'item-0007')!.alternateRank).toBe(8);
    h.unmount();
  });

  it.each([2000, 2001])('preserves the unguarded per-resource 2000-item limit (%i items)', (count) => {
    const h = setup(productionFixture(count, 1));
    act(() => h.result.current.page.sortResourceOrdersByDue());
    expect(h.save).toHaveBeenCalledTimes(count === 2000 ? 1 : 0);
    if (count === 2000) expect(h.requests[0].request.items).toHaveLength(2000);
    h.unmount();
  });

  it('keeps one undo entry, sequential resource saves, acknowledged revisions and one final refresh', async () => {
    const fixture = productionFixture(30, 2);
    const originalOrders = fixture.resources.map((resource) => sortGrindingPlanningBoardItems(fixture.items.filter((item) =>
      resolveGrindingPlanningBoardResource(item, 'alternate') === resource), fixture.seibans, 'resource', 'alternate').map((item) => item.itemId));
    const h = setup(fixture);
    act(() => h.result.current.page.sortResourceOrdersByDue());
    expect(h.save).toHaveBeenCalledTimes(1);
    await h.acknowledge(0);
    expect(h.requests[1].request.sourceRevision).toBe('source-1');
    await h.acknowledge(1);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.result.current.history).toHaveLength(1);
    expect(h.result.current.history[0].orders.map((order) => order.itemIds)).toEqual(originalOrders);
    act(() => h.result.current.page.undoResourceOrder());
    expect(h.requests[2].request.items.map((item) => item.itemId)).toEqual(originalOrders[0]);
    expect(h.requests[2].request.items.every((item) => item.itemRevision.startsWith('saved-0-') && item.overrideVersion === 2)).toBe(true);
    await h.acknowledge(2);
    await h.acknowledge(3);
    expect(h.result.current.history).toEqual([]);
    h.unmount();
  });

  it('cancels remaining resource orders on conflict while retaining confirmed order and undo history', async () => {
    const h = setup(productionFixture(60, 3));
    act(() => h.result.current.page.sortResourceOrdersByDue());
    await h.acknowledge(0);
    await act(async () => h.requests[1].reject(new Error('409 conflict')));
    expect(h.save).toHaveBeenCalledTimes(2);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.result.current.history).toHaveLength(1);
    expect(h.result.current.history[0].orders).toHaveLength(1);
    expect(h.result.current.queue.pending).toBe(false);
    expect(h.result.current.queue.items.filter((item) => item.itemRevision.startsWith('saved-0-'))).toHaveLength(20);
    h.unmount();
  });
});


describe('gantt atomic resource move', () => {
  function moveSetup(options: PageOptions = {}) {
    const fixture = productionFixture(4, 2);
    fixture.items = fixture.items.map((item) => ({ ...item, specialDue: null }));
    const data = boardData(fixture);
    let resolve!: (result: GrindingPlanningBoardResourceOrderResponse) => void;
    let reject!: (error: Error) => void;
    const move = vi.fn((_payload: GrindingPlanningBoardResourceMoveRequest) => new Promise<GrindingPlanningBoardResourceOrderResponse>((done, fail) => { resolve = done; reject = fail; }));
    const enqueueOverrides = vi.fn<NonNullable<PageOptions['enqueueOverrides']>>().mockReturnValue(true);
    const h = setup(fixture, { data, enqueueOverrides, updateResourceMoveAsync: move, ...options });
    return { ...h, fixture, move, enqueueOverrides, finish: async (fail = false) => {
      await act(async () => {
        if (fail) reject(new Error('failed'));
        else { const payload = move.mock.calls[0][0]; resolve({ sourceRevision: 'source-0', items: payload.items.map((ref, index) => ({
          ...fixture.items.find((item) => item.itemId === ref.itemId)!, effectiveResourceCd: '301', alternateRank: index + 1,
          version: 3, itemRevision: `saved-${ref.itemId}` })) }); }
      });
    } };
  }
  function filteredMove(count: number, mode: 'legacy' | 'local' | 'online', swapped = false) {
    const fixture = productionFixture(7, 2);
    const ids = ['A', 'B', 'C', 'hidden', 'D', 'E', 'F'];
    const moved = ids.slice(1, 1 + count);
    fixture.items = fixture.items.map((item, index) => ({ ...item, itemId: ids[index]!, specialDue: null,
      arrived: index !== 3, alternateRank: swapped && index >= 4 && index <= 5 ? (9 - index + 1) * 10 : (index + 1) * 10,
      originalResourceCd: index === 6 ? '301' : '300', effectiveResourceCd: moved.includes(ids[index]!) ? '301' : null }));
    const enqueueOverrides = vi.fn<NonNullable<PageOptions['enqueueOverrides']>>().mockReturnValue(true);
    const enqueueWrite = vi.fn<(write: PlanningBoardWrite) => boolean>().mockReturnValue(true);
    const h = setup(fixture, { data: boardData(fixture), arrivalFilterEnabled: true, enqueueOverrides, enqueueWrite,
      resourceOrderHistory: [{ id: 1, scope: 'perf:grinding', moveKey: mode === 'local' ? 'move' : undefined,
        orders: [{ resourceCd: '300', itemIds: ids.slice(0, 6) }, { resourceCd: '301', itemIds: ['F'] }],
        restoreResources: moved.map((itemId, sequence) => ({ itemId, resourceCd: '300',
          restorePosition: mode === 'online' ? { before: 'hidden', after: 'A', sequence } : undefined })).reverse() }] });
    act(() => h.result.current.page.undoResourceOrder());
    expect(enqueueOverrides).toHaveBeenCalledOnce();
    return { ...h, enqueueWrite, enqueueOverrides };
  }

  it.each([1, 2])('restores %i visible bars before the hidden neighbour even without server positions', count => {
    const h = filteredMove(count, 'legacy');
    const request = h.enqueueWrite.mock.calls[0]![0].localRequest;
    if (request?.operationType !== 'resource-order/bulk') throw new Error();
    expect(request.payload.items.map(item => item.itemId)).toEqual(['A', 'B', 'C', 'hidden', 'D', 'E']);
    h.unmount();
  });

  it.each(['online', 'local'] as const)('leaves both lanes to the restore and preserves intervening edits (%s)', mode => {
    const useOffline = offline.usePlanningBoardOffline;
    const spy = vi.spyOn(offline, 'usePlanningBoardOffline').mockImplementation(() => ({
      ...useOffline(), localOperationEnabled: mode === 'local'
    }));
    try {
      for (const swapped of [false, true]) {
        const h = filteredMove(2, mode, swapped);
        expect(h.enqueueOverrides.mock.calls[0]![5]?.restoreRuns).toEqual([{ resourceCd: '300', itemIds: ['B', 'C'], after: 'A', before: 'hidden' }]);
        expect(h.enqueueOverrides.mock.calls[0]![1].map(request => [request.itemId, request.restorePosition]))
          .toEqual([['B', { before: 'hidden', after: 'A', sequence: 0 }], ['C', { before: 'hidden', after: 'A', sequence: 1 }]]);
        if (mode === 'local') expect(h.enqueueOverrides.mock.calls[0]![5]?.restoresMove).toBe('move');
        expect(h.enqueueWrite).not.toHaveBeenCalled();
        h.unmount();
      }
    } finally { spy.mockRestore(); }
  });

  it.each([
    ['the other bars were sorted by the same balance', false, ['A', 'B', 'hidden', 'C']],
    ['the old neighbour has gone', true, ['A', 'B', 'C']]
  ] as const)('sends the whole order when %s', (_, gone, expected) => {
    const fixture = productionFixture(4, 2);
    const ids = ['A', 'B', 'hidden', 'C'], ranks = gone ? [1, 1, 2, 3] : [1, 1, 3, 2];
    fixture.items = fixture.items.map((item, index) => ({ ...item, itemId: ids[index]!, specialDue: null, arrived: index !== 2,
      isCompleted: gone && index === 2, alternateRank: ranks[index]!, originalResourceCd: '300', effectiveResourceCd: index === 1 ? '301' : null }));
    const enqueueWrite = vi.fn<(write: PlanningBoardWrite) => boolean>().mockReturnValue(true);
    const h = setup(fixture, { data: boardData(fixture), arrivalFilterEnabled: true, enqueueOverrides: vi.fn().mockReturnValue(true), enqueueWrite,
      resourceOrderHistory: [{ id: 1, scope: 'perf:grinding', orders: [{ resourceCd: '300', itemIds: ids }],
        appliedOrders: gone ? undefined : { 300: ['A', 'C', 'hidden'], 301: ['B'] },
        restoreResources: [{ itemId: 'B', resourceCd: '300', restorePosition: { before: 'hidden', after: 'A', sequence: 0 } }] }] });
    act(() => h.result.current.page.undoResourceOrder());
    const request = enqueueWrite.mock.calls[0]![0].localRequest;
    if (request?.operationType !== 'resource-order/bulk') throw new Error();
    expect(request.payload.items.map(item => item.itemId)).toEqual(expected);
    h.unmount();
  });

  it('links the local undo to the move saved in history', () => {
    const useOffline = offline.usePlanningBoardOffline;
    const spy = vi.spyOn(offline, 'usePlanningBoardOffline').mockImplementation(() => ({
      ...useOffline(), localOperationEnabled: true
    }));
    try {
      const enqueueWrite = vi.fn((write: PlanningBoardWrite) => { write.onSaved?.({}, new Map()); return true; });
      const h = moveSetup({ enqueueWrite });
      act(() => h.result.current.page.moveResourceInGantt(h.fixture.items[0]!, '301', h.fixture.items[1]!, 'before'));
      const request = enqueueWrite.mock.calls[0]![0].localRequest;
      if (request?.operationType !== 'resource-move') throw new Error();
      expect(request.moveKey).toEqual(expect.any(String));
      act(() => h.result.current.page.undoResourceOrder());
      expect(h.enqueueOverrides.mock.calls[0]![5]?.restoresMove).toBe(request.moveKey);
      h.unmount();
    } finally { spy.mockRestore(); }
  });
  it('sends one move, optimistically ranks the destination, and records undo history on success', async () => {
    const h = moveSetup();
    const item = h.fixture.items[0]!, target = h.fixture.items[1]!;
    act(() => h.result.current.page.moveResourceInGantt(item, '301', target, 'before'));
    expect(h.move).toHaveBeenCalledOnce();
    expect(h.save).not.toHaveBeenCalled(); expect(h.enqueueOverrides).not.toHaveBeenCalled();
    expect(h.move.mock.calls[0][0]).toMatchObject({ sourceRevision: 'source-0', move: { itemId: item.itemId, resourceCd: '301' } });
    expect(h.result.current.queue.items[0]).toMatchObject({ effectiveResourceCd: '301', alternateRank: 1 });
    expect(h.result.current.history).toHaveLength(0);
    await h.finish();
    expect(h.result.current.history).toHaveLength(1);
    expect(h.result.current.history[0].restoreResources).toEqual([{ itemId: item.itemId, resourceCd: '300' }]);
    expect(h.refresh).toHaveBeenCalledExactlyOnceWith(true, 'source-0');
    h.unmount();
  });
  it('sends the mount seen at grab time with the move, not the one the current items show at drop time', async () => {
    const fixture = productionFixture(4, 2);
    fixture.items = fixture.items.map((item, index) => ({ ...item, specialDue: null, ...(index === 0 ? { mountedResourceCd: item.effectiveResourceCd } : {}) }));
    const grabbedUnmounted = moveSetup({ data: boardData(fixture) });
    act(() => grabbedUnmounted.result.current.page.moveResourceInGantt(fixture.items[0]!, '301', fixture.items[1]!, 'before', undefined, { mountedResourceCd: null }));
    expect(grabbedUnmounted.move.mock.calls[0][0].move).toMatchObject({ resourceCd: '301', expectedMountedResourceCd: null });
    grabbedUnmounted.unmount();
    const pressed = moveSetup({ data: boardData(fixture) });
    act(() => pressed.result.current.page.moveResourceInGantt(fixture.items[0]!, '301', fixture.items[1]!, 'before'));
    expect(pressed.move.mock.calls[0][0].move).toMatchObject({ expectedMountedResourceCd: fixture.items[0]!.effectiveResourceCd });
    pressed.unmount();
  });
  it('keeps the grab-time mount on the override fallback used across special-due bands', () => {
    const h = moveSetup(); h.fixture.items[1]!.specialDue = { kind: 'today', expiresAt: '2026-11-05T17:00:00+09:00' };
    act(() => h.result.current.page.moveResourceInGantt(h.fixture.items[0]!, '301', h.fixture.items[1]!, 'before', undefined, { mountedResourceCd: null }));
    expect(h.enqueueOverrides.mock.calls[0][1][0]).toMatchObject({ resourceCd: '301', expectedMountedResourceCd: null });
    h.unmount();
  });
  it('rolls back both optimistic fields and leaves history unchanged on failure', async () => {
    const h = moveSetup(); const item = h.fixture.items[0]!;
    act(() => h.result.current.page.moveResourceInGantt(item, '301', h.fixture.items[1]!, 'before'));
    await h.finish(true);
    expect(h.result.current.queue.items[0]).toMatchObject({ effectiveResourceCd: item.effectiveResourceCd, alternateRank: item.alternateRank });
    expect(h.result.current.history).toHaveLength(0);
    h.unmount();
  });
  it('keeps only the override path across special-due bands', () => {
    const h = moveSetup(); h.fixture.items[1]!.specialDue = { kind: 'today', expiresAt: '2026-11-05T17:00:00+09:00' };
    act(() => h.result.current.page.moveResourceInGantt(h.fixture.items[0]!, '301', h.fixture.items[1]!, 'before'));
    expect(h.enqueueOverrides).toHaveBeenCalledOnce(); expect(h.move).not.toHaveBeenCalled(); expect(h.save).not.toHaveBeenCalled();
    h.unmount();
  });
  it('reports a partial move and rereads when the second stage cannot enter the queue', async () => {
    const { data, test } = mixedLane();
    const notify = vi.fn();
    const enqueueWrite = vi.fn<(write: PlanningBoardWrite) => boolean>().mockReturnValue(false);
    const h = moveSetup({ notify, enqueueWrite, data: { ...data, resources: ['300', '301'], testBars: [{ ...test, resourceCd: '301' }] } });
    const original = h.fixture.items[0]!;
    act(() => h.result.current.page.moveResourceInGantt(original, '301', h.fixture.items[1]!, 'before'));
    expect(h.enqueueOverrides).toHaveBeenCalledOnce();
    expect(h.move).not.toHaveBeenCalled();
    expect(enqueueWrite).not.toHaveBeenCalled();
    const moved = { ...original, effectiveResourceCd: '301', version: original.version + 1, itemRevision: 'moved' };
    const read = { isError: false, data: { ...data, items: [moved, ...h.fixture.items.slice(1)], laneRevisions: { '301': 'after' } } };
    h.refresh.mockResolvedValue(read);
    await act(async () => {
      const continuation = h.enqueueOverrides.mock.calls[0]![5]!.onSaved;
      expect(continuation({ items: [moved], previousLaneRevisions: { '301': 'before' }, laneRevisions: { '301': 'after' } },
        new Map([['301', 'before']]))).toBe(false);
    });
    expect(enqueueWrite).toHaveBeenCalledOnce();
    expect(h.save).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledExactlyOnceWith('資源CDは変更済み、順番は未保存', 'error');
    expect(h.refresh).toHaveBeenCalledOnce();
    expect(h.result.current.history).toHaveLength(0);
    expect(h.result.current.queue.items[0]).toMatchObject({ effectiveResourceCd: '301', itemRevision: 'moved' });
    h.unmount();
  });
  it.each(['standardHoursMissing', 'isCompleted'] as const)('blocks a destination member with %s', (field) => {
    const h = moveSetup(); h.fixture.items[1]![field] = true;
    act(() => h.result.current.page.moveResourceInGantt(h.fixture.items[0]!, '301', h.fixture.items[1]!, 'before'));
    expect(h.move).not.toHaveBeenCalled(); expect(h.enqueueOverrides).not.toHaveBeenCalled(); h.unmount();
  });
});

describe('planning board product-number scan', () => {
  const scanSetup = (options: PageOptions) => {
    const fixture = productionFixture(4, 1);
    const setters = { setColorBySeiban: vi.fn(), setFocusedFseiban: vi.fn(), setOpenFseibans: vi.fn(), setFocusedSeiban: vi.fn() };
    const h = setup(fixture, { ...setters, ...options });
    return { ...h, fixture, ...setters };
  };
  it('reports a product number that is not on the non-gantt screen', () => {
    const h = scanSetup({ ganttEnabled: false });
    expect(h.result.current.page.handleOrderScan('no-such-product')).toBe('no-such-product の行はこの画面にありません。');
    expect(h.setFocusedSeiban).not.toHaveBeenCalled();
    h.unmount();
  });
  it('turns on color-by-seiban when a product is found in gantt mode', () => {
    const h = scanSetup({ ganttEnabled: true });
    expect(h.result.current.page.handleOrderScan(h.fixture.items[0]!.productNo)).toBeNull();
    expect(h.setColorBySeiban).toHaveBeenCalledExactlyOnceWith(true);
    expect(h.setFocusedSeiban).toHaveBeenCalledWith(h.fixture.items[0]!.fseiban);
    h.unmount();
  });
  it('clears the focused seiban and opens the found seiban only in the seiban view without gantt', () => {
    const seiban = scanSetup({ ganttEnabled: false, view: 'seiban' });
    const item = seiban.fixture.items[0]!;
    expect(seiban.result.current.page.handleOrderScan(item.productNo)).toBeNull();
    expect(seiban.setFocusedFseiban).toHaveBeenCalledExactlyOnceWith(null);
    expect([...seiban.setOpenFseibans.mock.calls[0]![0](new Set<string>())]).toEqual([item.fseiban]);
    expect(seiban.setColorBySeiban).not.toHaveBeenCalled();
    seiban.unmount();
    const resource = scanSetup({ ganttEnabled: false, view: 'resource' });
    expect(resource.result.current.page.handleOrderScan(item.productNo)).toBeNull();
    expect(resource.setFocusedFseiban).not.toHaveBeenCalled();
    expect(resource.setOpenFseibans).not.toHaveBeenCalled();
    expect(resource.setFocusedSeiban).toHaveBeenCalledWith(item.fseiban);
    resource.unmount();
  });
});

describe('planning board order edge cases', () => {
  it('ranks the optimistic order from 1 in the saved order', () => {
    const h = setup(productionFixture(30, 2));
    act(() => h.result.current.page.sortResourceOrdersByDue());
    const ids = h.requests[0].request.items.map((item) => item.itemId);
    expect(ids.length).toBeGreaterThan(1);
    expect(ids.map((id) => h.result.current.queue.items.find((item) => item.itemId === id)!.alternateRank)).toEqual(ids.map((_, index) => index + 1));
    h.unmount();
  });
  it('refuses a gantt move into an unguarded lane that already holds the item limit', () => {
    const limit = GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT;
    const fixture = productionFixture(limit + 1, 2);
    fixture.items = fixture.items.map((item, index) => ({ ...item, specialDue: null, originalResourceCd: index === 0 ? '300' : '301', effectiveResourceCd: null }));
    const data = boardData(fixture);
    const notify = vi.fn(); const move = vi.fn(); const enqueueOverrides = vi.fn().mockReturnValue(true);
    const h = setup(fixture, { data, notify, updateResourceMoveAsync: move, enqueueOverrides });
    act(() => h.result.current.page.moveResourceInGantt(fixture.items[0]!, '301', null, 'after'));
    expect(notify).toHaveBeenCalledExactlyOnceWith(`移動する対象は資源ごとに${limit}件までです。表示を確認してください。`, 'error');
    expect(move).not.toHaveBeenCalled(); expect(enqueueOverrides).not.toHaveBeenCalled(); expect(h.save).not.toHaveBeenCalled();
    h.unmount();
  });
  describe('moving out of an unguarded lane that holds more than the item limit', () => {
    const limit = GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT;
    // The first `limit + 1` items fill lane 300; the last two sit in lane 301.
    function largeLane(fromShelf?: true, category: 'cutting' | 'grinding' = 'cutting') {
      const fixture = productionFixture(limit + 3, 2);
      fixture.items = fixture.items.map((item, index) => ({ ...item, specialDue: null, alternateRank: index + 1,
        originalResourceCd: index > limit ? '301' : '300', effectiveResourceCd: null }));
      const moved = fixture.items[5]!, stay = fixture.items.slice(limit + 1);
      const move = vi.fn(async (payload: GrindingPlanningBoardResourceMoveRequest) => ({ sourceRevision: 'source-0',
        restorePositions: { [moved.itemId]: { before: 'hidden', after: null, sequence: 0 } }, items: payload.items.map((ref, index) => ({ ...fixture.items.find((item) => item.itemId === ref.itemId)!,
          effectiveResourceCd: '301', alternateRank: index + 1, version: 3, itemRevision: `saved-${ref.itemId}` })) }));
      const enqueueOverrides = vi.fn<NonNullable<PageOptions['enqueueOverrides']>>().mockReturnValue(true);
      const notify = vi.fn();
      const h = setup(fixture, { data: { ...boardData(fixture), resourceCategories: { 300: category, 301: category } }, notify, updateResourceMoveAsync: move, enqueueOverrides });
      const drop = () => act(async () => h.result.current.page.moveResourceInGantt(moved, '301', stay[0]!, 'after', fromShelf));
      return { ...h, moved, stay, move, enqueueOverrides, notify, drop };
    }
    it('sends only the destination lane with the moved item', async () => {
      const h = largeLane();
      await h.drop();
      expect(h.notify).not.toHaveBeenCalled();
      expect(h.move.mock.calls[0]![0].items.map((item) => item.itemId)).toEqual([h.stay[0]!.itemId, h.moved.itemId, h.stay[1]!.itemId]);
      h.unmount();
    });
    it('undoes the move by using the original neighbour, without resending either lane', async () => {
      const h = largeLane();
      await h.drop();
      act(() => h.result.current.page.undoResourceOrder());
      expect(h.notify).not.toHaveBeenCalled();
      expect(h.enqueueOverrides.mock.calls[0]![1]).toEqual([expect.objectContaining({ itemId: h.moved.itemId, resourceCd: '300', restorePosition: { before: 'hidden', after: null, sequence: 0 } })]);
      expect(h.requests).toEqual([]);
      act(() => h.enqueueOverrides.mock.calls[0]![5]!.onSaved());
      expect(h.result.current.history).toEqual([]);
      h.unmount();
    });
    it('also restores grinding by neighbour and clears the undo', async () => {
      const h = largeLane(undefined, 'grinding');
      await h.drop();
      act(() => h.result.current.page.undoResourceOrder());
      expect(h.enqueueOverrides.mock.calls[0]![1]).toEqual([expect.objectContaining({ restorePosition: { before: 'hidden', after: null, sequence: 0 } })]);
      expect(h.notify).not.toHaveBeenCalled(); expect(h.requests).toEqual([]);
      act(() => h.enqueueOverrides.mock.calls[0]![5]!.onSaved());
      expect(h.result.current.history).toEqual([]);
      h.unmount();
    });
    it('returns the item to the shelf the same way', async () => {
      const h = largeLane(true);
      await h.drop();
      act(() => { expect(h.result.current.page.ganttMoves.onShelfReturn(h.moved)).toBe(true); });
      expect(h.notify).not.toHaveBeenCalled(); expect(h.requests).toEqual([]);
      expect(h.enqueueOverrides.mock.calls[0]![1]).toEqual([expect.objectContaining({ resourceCd: '300', restorePosition: { before: 'hidden', after: null, sequence: 0 } })]);
      act(() => h.enqueueOverrides.mock.calls[0]![5]!.onSaved());
      expect(h.result.current.history).toEqual([]);
      h.unmount();
    });
    it('keeps the shelf return retryable until the resource is saved for grinding', async () => {
      const h = largeLane(true, 'grinding');
      await h.drop();
      act(() => { h.result.current.page.ganttMoves.onShelfReturn(h.moved); });
      expect(h.result.current.history).toHaveLength(1);
      act(() => h.enqueueOverrides.mock.calls[0]![5]!.onSaved());
      expect(h.result.current.history).toEqual([]);
      h.unmount();
    });
  });
  it('returns a shelf item to its original position between its neighbours', () => {
    const fixture = productionFixture(4, 1);
    fixture.items = fixture.items.map((item) => ({ ...item, specialDue: null }));
    const ids = fixture.items.map((item) => item.itemId);
    const h = setup(fixture, { resourceOrderHistory: [{ id: 1, scope: 'perf:grinding', shelfItemId: ids[1], orders: [{ resourceCd: '300', itemIds: ids }] }] });
    act(() => { h.result.current.page.ganttMoves.onShelfReturn(fixture.items[1]!); });
    expect(h.requests[0].request.items.map((item) => item.itemId)).toEqual(ids);
    h.unmount();
  });
});

describe('waiting placements', () => {
  const scenarios = ['completion', 'due', 'due retry', 'split', 'setup', 'resource-order', 'unrelated failure', 'related failure'] as const;
  it.each(scenarios.flatMap(prior => [false, true].map(transfer => ({ prior, transfer }))))(
    'previews and saves after $prior (transfer=$transfer)', async ({ prior, transfer }) => {
      const fixture = productionFixture(5, 2);
      fixture.items = fixture.items.map((item, i) => ({ ...item, specialDue: null, alternateRank: 10 * (i + 1),
        originalResourceCd: i < 3 ? '300' : '301', kind: 'piece', parentItemId: i < 2 ? 'parent' : item.itemId }));
      const [a, b, c, d, e] = fixture.items;
      const due = prior === 'due' || prior === 'due retry', legacy = prior === 'resource-order';
      const independent = prior === 'unrelated failure', failure = independent || prior === 'related failure';
      const cd = transfer ? '301' : '300';
      const fresh = { ...a!, itemRevision: 'read', version: 2, alternateRank: due ? null : legacy ? 11 : 10,
        effectiveDueDate: due ? '2026-12-30' : a!.effectiveDueDate };
      const saved = { ...fresh, itemRevision: 'placed', version: 3, alternateRank: 60, effectiveResourceCd: cd };
      const put = vi.spyOn(api, 'put').mockResolvedValueOnce({ data: { items: [saved] } })
        .mockResolvedValueOnce({ data: { items: [{ ...fresh, itemRevision: 'restored', version: 4 }] } });
      const notify = vi.fn();
      vi.mocked(supportsBoardPlacements).mockReturnValue(true);
      const h = setup(fixture, { data: boardData(fixture), notify });
      const order = (resource: string) => planningBoardLaneBars(resource, h.result.current.queue.items, [], fixture.seibans).map(i => i.itemId);
      let finish!: (value: Awaited<ReturnType<PlanningBoardWrite['save']>>) => void, fail!: (error: Error) => void;
      let read!: (value: unknown) => void;
      const removed = prior === 'split' ? (transfer ? e : c) : undefined;
      const result = { isError: false, data: { sourceRevision: 'read', items: [fresh, ...fixture.items.slice(1).filter(i => i !== removed)] } };
      h.refresh.mockImplementation(() => new Promise(resolve => { read = resolve; }));
      try {
        if (prior === 'completion') vi.useFakeTimers();
        act(() => {
          h.result.current.queue.enqueue({
            label: prior, wholeSeiban: due, seibans: [independent ? d!.fseiban : a!.fseiban],
            itemIds: due ? [] : prior === 'setup' ? [c!.itemId] : independent ? [d!.itemId] : ['parent', a!.itemId, b!.itemId],
            exclusive: !due, order: legacy || failure, laneResources: ['300'],
            localRequest: legacy ? { operationType: 'resource-order', payload: { sourceRevision: 'old',
              itemId: a!.itemId, itemRevision: a!.itemRevision, overrideVersion: 1, placement: 'before',
              targetItemId: b!.itemId, targetItemRevision: b!.itemRevision, targetOverrideVersion: 1 } } : undefined,
            refreshLanes: !due && !failure && !legacy, refreshPart: prior === 'setup',
            itemWrite: prior === 'completion' ? { id: b!.itemId, part: 'part-0', wait: true, pieceParent: 'parent' }
              : prior === 'setup' ? { id: c!.itemId, part: 'part-0', wait: true } : undefined,
            apply: display => due ? { ...display, items: [{ ...a!, effectiveDueDate: fresh.effectiveDueDate }, ...display.items.slice(1)] } : display,
            save: context => {
              if (legacy) context.item(a!);
              return new Promise((resolve, reject) => { finish = resolve; fail = reject; });
            }
          });
        });
        if (prior === 'due retry') await act(async () => finish({ awaitItemRefresh: true }));
        await act(async () => {
          const page = h.result.current.page;
          if (transfer) page.moveResourceInGantt(a!, cd, e!, 'after');
          else page.gantt.testBarControls.reorder!(a!, c!, 'after');
        });
        const wanted = [transfer ? d!.itemId : b!.itemId, transfer ? e!.itemId : c!.itemId, a!.itemId];
        expect(order(cd)).toEqual(wanted);
        expect(h.result.current.page.orderActionsDisabled).toBe(true);
        if (prior === 'completion') await act(async () => { await vi.advanceTimersByTimeAsync(65_000); });
        expect(put).not.toHaveBeenCalled();
        if (prior !== 'due retry') await act(async () => {
          if (failure) fail(new Error('failed'));
          else finish(legacy || prior === 'due' ? { items: [fresh] } : {});
        });
        if (!legacy && prior !== 'due') {
          expect(put).not.toHaveBeenCalled();
          expect(order(cd)).toEqual(wanted);
          await act(async () => read(result));
        }
        expect(put).toHaveBeenCalledOnce();
        const final = wanted.filter(id => id !== removed?.itemId);
        expect(put.mock.calls[0]![1]).toMatchObject({ placements: [{ resourceCd: cd, after: final.at(-2), before: null,
          items: [{ itemId: a!.itemId, itemRevision: 'read', overrideVersion: 2 }] }] });
        expect(order(cd)).toEqual(final);
        expect(notify).not.toHaveBeenCalled();
        expect(h.result.current.history).toHaveLength(1);
        if (prior === 'completion') {
          await act(async () => { h.result.current.page.undoResourceOrder(); });
          expect(put.mock.calls[1]![1]).toMatchObject({ restore: true, placements: [{ resourceCd: '300', before: b!.itemId,
            items: [{ itemId: a!.itemId, itemRevision: 'placed', overrideVersion: 3 }] }] });
          expect(order('300')).toEqual([a!.itemId, b!.itemId, c!.itemId]);
          expect(h.result.current.history).toHaveLength(0);
        }
      } finally {
        h.unmount();
        if (prior === 'completion') vi.useRealTimers();
        vi.mocked(supportsBoardPlacements).mockReturnValue(false);
        put.mockRestore();
      }
    });
});

it('drops the next drag of a bar whose first move failed, and still saves another bar', async () => {
  const fixture = productionFixture(6, 2), notify = vi.fn();
  fixture.items = fixture.items.map((item, i) => ({ ...item, specialDue: null, alternateRank: 10 * (i + 1), originalResourceCd: i < 3 ? '300' : '301' }));
  const [a, b, c, d, e] = fixture.items;
  let fail!: (error: Error) => void;
  const put = vi.spyOn(api, 'put').mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
    .mockResolvedValue({ data: { items: [{ ...b!, itemRevision: 'saved', version: 2, alternateRank: 35 }] } });
  vi.mocked(supportsBoardPlacements).mockReturnValue(true);
  const h = setup(fixture, { data: boardData(fixture), notify });
  h.refresh.mockResolvedValue({ isError: false, data: { sourceRevision: 'read', items: fixture.items } });
  const order = (resource: string) => planningBoardLaneBars(resource, h.result.current.queue.items, [], fixture.seibans).map(i => i.itemId);
  try {
    await act(async () => { h.result.current.page.moveResourceInGantt(a!, '301', d!, 'after'); });
    await act(async () => { h.result.current.page.gantt.testBarControls.reorder!(h.result.current.queue.items.find(i => i.itemId === a!.itemId)!, e!, 'after'); });
    await act(async () => { h.result.current.page.gantt.testBarControls.reorder!(b!, c!, 'after'); });
    expect(put).toHaveBeenCalledOnce();
    await act(async () => fail(new Error('failed')));
    expect(put).toHaveBeenCalledTimes(2);
    expect(put.mock.calls[1]![1]).toMatchObject({ placements: [{ resourceCd: '300', after: c!.itemId, items: [{ itemId: b!.itemId }] }] });
    expect(order('300')).toEqual([a!.itemId, c!.itemId, b!.itemId]);
    expect(h.result.current.history).toHaveLength(1);
  } finally {
    h.unmount(); put.mockRestore(); vi.mocked(supportsBoardPlacements).mockReturnValue(false);
  }
});

it.each([
  ['accepts a move across special-due bands', 'cross', false],
  ['still says why an ordered move cannot wait without the placements API', 'ordered', false],
  ['keeps ignoring a local move', 'cross', true]
] as const)('during the seiban change %s', (_name, move, local) => {
  const fixture = productionFixture(4, 2), notify = vi.fn(), enqueueOverrides = vi.fn(() => true);
  fixture.items = fixture.items.map((item, i) => ({ ...item, originalResourceCd: i < 2 ? '300' : '301', specialDue: move === 'cross' && i === 0 ? { kind: 'today' as const, expiresAt: '2099-10-14T15:00:00Z' } : null }));
  const bar: GrindingPlanningBoardTestBar = { kind: 'test', itemId: 'test:22a2ef84-772f-4822-b4e3-bc1c930a9c83', itemRevision: 'test:r1', version: 1,
    sequence: 1, name: 'T', resourceCd: '301', minutes: 30, alternateRank: 9, isCompleted: false, completedAt: null, deletedAt: null };
  const context = offline.usePlanningBoardOffline;
  const { result: board } = renderHook(() => context());
  const spy = local ? vi.spyOn(offline, 'usePlanningBoardOffline').mockReturnValue({ ...board.current, localOperationEnabled: true }) : undefined;
  const h = setup(fixture, { data: boardData(fixture, move === 'ordered' ? [bar] : []), notify, enqueueOverrides });
  try {
    act(() => { h.result.current.queue.enqueue({ label: '納期', wholeSeiban: true, seibans: [fixture.items[0]!.fseiban], itemIds: [],
      apply: display => display, save: () => new Promise(() => {}) }); });
    act(() => { h.result.current.page.moveResourceInGantt(fixture.items[0]!, '301', fixture.items[2]!, 'after'); });
    if (move === 'ordered') expect(notify).toHaveBeenCalledWith('この製番の変更を反映しています。終わってから移動してください。', 'error');
    else expect(notify).not.toHaveBeenCalled();
    expect(enqueueOverrides).toHaveBeenCalledTimes(move === 'cross' && !local ? 1 : 0);
    if (move === 'cross' && !local) expect((enqueueOverrides.mock.calls[0] as unknown[])[5]).toMatchObject({ awaitable: true });
  } finally { h.unmount(); spy?.mockRestore(); }
});

it('uses each saved sibling revision for three drops before the completion read finishes', async () => {
  const fixture = productionFixture(4, 1);
  fixture.items = fixture.items.map((item, i) => ({ ...item, specialDue: null, alternateRank: 10 * (i + 1),
    kind: 'piece', parentItemId: 'parent', pieceSetVersion: 1 }));
  const [a, b, c, d] = fixture.items;
  const sibling = { ...a!, itemRevision: 'sibling', version: 2, pieceSetVersion: 2 };
  const pieces = [sibling, b!, c!, d!];
  const notify = vi.fn();
  const saves: ((value: unknown) => void)[] = [];
  const put = vi.spyOn(api, 'put').mockImplementation(() => new Promise(resolve => saves.push(resolve)));
  vi.mocked(supportsBoardPlacements).mockReturnValue(true);
  const h = setup(fixture, { data: { ...boardData(fixture), laneRevisions: { '300': 'old' } }, notify });
  const order = () => planningBoardLaneBars('300', h.result.current.queue.items, [], fixture.seibans).map(i => i.itemId);
  const move = async (target: (typeof fixture.items)[number], side: 'after' | 'before') => act(async () => {
    const current = h.result.current;
    current.page.gantt.testBarControls.reorder!(current.queue.items.find(i => i.itemId === sibling.itemId)!, target, side);
  });
  const saved = (n: number, rank: number) => ({ ...sibling, version: 2 + n, itemRevision: 'save-' + n, alternateRank: rank });
  const finish = (n: number, rank: number) => act(async () => saves[n - 1]!({ data: { items: [saved(n, rank)] } }));
  try {
    let read!: (result: unknown) => void;
    h.refresh.mockImplementation(() => new Promise(resolve => { read = resolve; }));
    await act(async () => {
      await h.result.current.queue.runItemWrite(b!, async () => ({}), { refreshLanes: true, pieceCompletion: true,
        pieceSet: () => ({ pieces, pieceSetVersion: 2, parentItemId: 'parent', sourceRowId: 'row', parentIsCompleted: false,
          affectedItemIds: pieces.map(item => item.itemId) }) });
    });
    expect(h.refresh).toHaveBeenCalledOnce();
    await move(d!, 'after');
    expect(order()).toEqual([b!.itemId, c!.itemId, d!.itemId, a!.itemId]);
    expect(put.mock.calls[0]![1]).toMatchObject({ placements: [{ after: d!.itemId, items: [{ itemRevision: 'sibling', overrideVersion: 2 }] }] });
    await finish(1, 50);
    await move(b!, 'before');
    expect(order()).toEqual([a!.itemId, b!.itemId, c!.itemId, d!.itemId]);
    expect(put.mock.calls[1]![1]).toMatchObject({ placements: [{ before: b!.itemId, items: [{ itemRevision: 'save-1', overrideVersion: 3 }] }] });
    await move(c!, 'after');
    const wanted = [b!.itemId, c!.itemId, a!.itemId, d!.itemId];
    expect(order()).toEqual(wanted);
    expect(put).toHaveBeenCalledTimes(2);
    await finish(2, 10);
    expect(put.mock.calls[2]![1]).toMatchObject({ placements: [{ after: c!.itemId, before: d!.itemId,
      items: [{ itemRevision: 'save-2', overrideVersion: 4 }] }] });
    await finish(3, 35);
    await act(async () => read({ isError: false, data: { items: [saved(3, 35), b, c, d], sourceRevision: 'done', laneRevisions: { '300': 'new' } } }));
    expect(order()).toEqual(wanted);
    expect(h.result.current.queue.pending).toBe(false);
    expect(h.result.current.history).toHaveLength(3);
    expect(notify).not.toHaveBeenCalled();
  } finally {
    h.unmount();
    put.mockRestore();
    vi.mocked(supportsBoardPlacements).mockReturnValue(false);
  }
});

it.each(['reorder', 'completion', 'due', 'own', 'failed', 'moved again', 'rank', 'local'] as const)(
  'returns a shelf placement once across a pending save (%s)', async scenario => {
    const fixture = productionFixture(5, 2);
    fixture.items = fixture.items.map((item, i) => ({ ...item, specialDue: null, originalResourceCd: i < 3 ? '300' : '301' }));
    const [a, b, c, d, e] = fixture.items;
    const moved = { ...a!, effectiveResourceCd: '301', alternateRank: 6, version: 2, itemRevision: 'placed' };
    const data = boardData(fixture), notify = vi.fn(), onError = vi.fn();
    const local = scenario === 'local';
    const useQueue = queues.usePlanningBoardWriteQueue;
    const queueSpy = vi.spyOn(queues, 'usePlanningBoardWriteQueue').mockImplementation(options => useQueue({ ...options, onError,
      localBase: local ? { devicePartition: 'd', siteKey: 'site', category: 'grinding', plant: 'sendai', scheduleSource: 'both', board: data } : undefined }));
    const useOffline = offline.usePlanningBoardOffline;
    let release!: () => void;
    const saved = new Promise<void>(resolve => { release = resolve; });
    const enqueue = vi.fn().mockImplementationOnce(async () => { await saved; return 'move'; }).mockResolvedValue('restore');
    const box = { saving: false, operations: [], enqueue, supportedOperations: ['placements'], movesSaved: () => saved.then(() => true) };
    const offlineSpy = vi.spyOn(offline, 'usePlanningBoardOffline').mockImplementation(() => {
      const context = useOffline();
      return local ? { ...context, localOperationEnabled: true, outbox: box as unknown as NonNullable<typeof context.outbox> } : context;
    });
    const put = vi.spyOn(api, 'put').mockImplementationOnce(() => new Promise((resolve, reject) => {
      void saved.then(() => scenario === 'failed' ? reject(new Error('move failed')) : resolve({ data: { items: [moved] } }));
    })).mockResolvedValue({ data: { items: [] } });
    vi.mocked(supportsBoardPlacements).mockReturnValue(true);
    const h = setup(fixture, { data, notify });
    const lane = () => planningBoardLaneBars('300', h.result.current.queue.items, [], fixture.seibans).map(row => row.itemId);
    const back = () => act(() => { expect(h.result.current.page.ganttMoves.onShelfReturn(moved)).toBe(true); });
    try {
      h.refresh.mockResolvedValue({ isError: false, data });
      act(() => { h.result.current.page.moveResourceInGantt(a!, '301', e!, 'after', true); });
      if (local) {
        box.saving = true;
        h.rerender({ data, notify });
      }
      if (scenario === 'reorder' || scenario === 'completion' || scenario === 'due') {
        await act(async () => release());
        expect(h.result.current.history).toHaveLength(1);
        put.mockClear();
        let finish!: () => void;
        const prior = new Promise<void>(resolve => { finish = resolve; });
        if (scenario === 'reorder') {
          put.mockImplementationOnce(() => new Promise(resolve => {
            void prior.then(() => resolve({ data: { items: [{ ...d!, alternateRank: 5, version: 2, itemRevision: 'ordered' }] } }));
          }));
          act(() => { h.result.current.page.gantt.testBarControls.reorder!(d!, e!, 'after'); });
          back();
          expect(lane()).toEqual([a!.itemId, b!.itemId, c!.itemId]);
          expect(put).toHaveBeenCalledOnce();
          await act(async () => finish());
          expect(put).toHaveBeenCalledTimes(2);
        } else {
          const due = scenario === 'due';
          const board = { ...data, laneRevisions: { '301': 'old' } };
          h.rerender({ data: board, notify });
          let read!: () => void;
          const fresh = { ...moved, itemRevision: 'read', version: 3 };
          const items = [fresh, ...fixture.items.slice(1)];
          h.refresh.mockImplementationOnce(() => new Promise(resolve => { read = () => resolve({ isError: false, data: { ...board, items } }); }));
          act(() => { h.result.current.queue.enqueue({
            label: scenario, wholeSeiban: due, seibans: [a!.fseiban], itemIds: due ? [] : [d!.itemId], laneResources: ['301'],
            refreshLanes: !due, itemWrite: due ? undefined : { target: d!, id: d!.itemId, part: 'part-1', wait: true, rowCompletion: true },
            apply: display => display, save: async () => { await prior; return { awaitItemRefresh: due }; }
          }); });
          back();
          expect(lane()).not.toContain(a!.itemId);
          await act(async () => finish());
          expect(put).not.toHaveBeenCalled();
          await act(async () => {
            read();
            if (due) { fixture.items = items; h.rerender({ data: { ...board, items }, notify }); }
          });
          expect(put).toHaveBeenCalledOnce();
          expect(put.mock.calls[0]![1]).toMatchObject({ placements: [{ items: [{ itemRevision: 'read' }] }] });
        }
      } else {
        expect(h.result.current.history).toHaveLength(0);
        back();
        if (scenario === 'moved again') act(() => { h.result.current.page.gantt.testBarControls.reorder!(moved, d!, 'before'); });
        if (scenario === 'rank') act(() => { h.result.current.page.place({ label: 'rank', itemIds: [a!.itemId], seibans: [a!.fseiban], laneResources: ['301'],
          localRequest: { operationType: 'rank', payload: { sourceRevision: 'source-0', itemId: a!.itemId, itemRevision: a!.itemRevision, overrideVersion: a!.version, alternateRank: null } },
          apply: display => display, save: async () => { await api.put('/rank'); return {}; } }); });
        expect(local ? enqueue : put).toHaveBeenCalledOnce();
        await act(async () => {
          release();
          if (local) { box.saving = false; h.rerender({ data, notify }); }
        });
        if (scenario === 'failed') {
          expect(put).toHaveBeenCalledOnce();
          expect(onError).toHaveBeenCalledOnce();
          expect(notify).not.toHaveBeenCalled();
          return;
        }
        expect(local ? enqueue : put).toHaveBeenCalledTimes(2);
      }
      if (local) expect(enqueue.mock.calls[1]![0]).toMatchObject({ operationType: 'placements', payload: { restore: true } });
      else if (scenario === 'moved again' || scenario === 'rank') expect(put.mock.calls[1]![1]).not.toMatchObject({ restore: true });
      else expect(put.mock.calls.at(-1)![1]).toMatchObject({ restore: true });
      expect(notify).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
    } finally {
      h.unmount();
      queueSpy.mockRestore();
      offlineSpy.mockRestore();
      vi.mocked(supportsBoardPlacements).mockReturnValue(false);
      put.mockRestore();
    }
  });

it.each([false, true])('takes a shelf release while saving arrival (cancel=%s)', cancel => {
  const fixture = productionFixture(3, 1), notify = vi.fn(), onArrivalChange = vi.fn();
  const item = { ...fixture.items[1]!, manualArrivalDate: cancel ? '2026-12-01' : null };
  const h = setup(fixture, { notify, resourceOrderHistory: [{ id: 1, scope: 'perf:grinding', shelfItemId: item.itemId,
    orders: [{ resourceCd: '300', itemIds: fixture.items.map(row => row.itemId) }] }] });
  const root = document.createElement('div');
  root.innerHTML = '<div data-testid="planning-seiban-shelf"></div>';
  vi.spyOn(root.firstElementChild!, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 50, bottom: 50 } as DOMRect);
  const drop = renderHook(() => usePlanningBoardShelfReturn({ category: 'grinding', onArrivalChange,
    resourceMove: h.result.current.page.ganttMoves }, () => root));
  act(() => { drop.result.current({ item } as GanttBar, 10, 10); });
  expect(onArrivalChange).toHaveBeenCalledTimes(cancel ? 1 : 0);
  expect(h.requests).toHaveLength(cancel ? 0 : 1);
  expect(notify).not.toHaveBeenCalled();
  drop.unmount();
  h.unmount();
});

it('returns a bar to the shelf after the machine hours are saved', () => {
  const fixture = productionFixture(3, 1), notify = vi.fn();
  const options: PageOptions = { notify, resourceOrderHistory: [{ id: 1, scope: 'perf:grinding', shelfItemId: fixture.items[1]!.itemId,
    orders: [{ resourceCd: '300', itemIds: fixture.items.map(row => row.itemId) }] }] };
  capacity.isPending = true;
  try {
    const h = setup(fixture, options);
    act(() => { expect(h.result.current.page.ganttMoves.onShelfReturn(fixture.items[1]!)).toBe(true); });
    expect(h.requests).toHaveLength(0);
    capacity.isPending = false;
    h.rerender({ ...options });
    expect(h.requests).toHaveLength(1);
    expect(notify).not.toHaveBeenCalled();
    h.unmount();
  } finally { capacity.isPending = false; }
});
