import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { updateKioskGrindingPlanningBoardResourceMove as move, updateKioskGrindingPlanningBoardResourceOrderBulk as bulk } from '../../../api/domains/production-schedule/grinding-planning-board';
import { api } from '../../../api/http';

import { productionFixture } from './__perf__/fixture';
import { useDueSortHarness } from './__perf__/harness';
import { enqueueLocalPlanningBoardWrite } from './offline/usePlanningBoardOutbox';
import { sortGrindingPlanningBoardItems } from './sortGrindingPlanningBoardItems';

import type { OrderPreview } from './planningBoardPageModel';
import type { usePlanningBoardPageGantt } from './usePlanningBoardPageGantt';
import type { GrindingPlanningBoardResponse, PlanningBoardOperationRequest } from '@raspi-system/shared-types';

vi.mock('./offline/usePlanningBoardOfflineConfig', () => ({ supportsBoardPlacements: () => false }));
vi.mock('../../../api/hooks', () => ({
  useKioskGrindingPlanningBoardResourceMinutes: () => ({ data: { ownSourceResourceCds: [], values: [] } }),
  useUpdateKioskGrindingPlanningBoardResourceMinutesSource: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useKioskGrindingPlanningBoardResourceCapacity: () => ({ data: undefined }),
  useUpdateKioskGrindingPlanningBoardResourceCapacity: () => ({ mutate: vi.fn(), isPending: false, isError: false })
}));
beforeEach(() => { vi.stubGlobal('CompressionStream', undefined); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

type Options = Partial<Parameters<typeof usePlanningBoardPageGantt>[0]>;
const revisions = { '021': 'a'.repeat(64), '022': 'b'.repeat(64) };
type Source = NonNullable<Options['scheduleSource']>;
function setup(local: boolean, scheduleSource: Source, mode: string, category: 'cutting' | 'grinding' = 'cutting', size = 2003, withRevisions = true) {
  const fixture = productionFixture(size, 1);
  fixture.resources = ['021', '022'];
  const [first, second] = fixture.items;
  const selected = JSON.stringify([first.fseiban, first.fhincd, first.productNo, '021']);
  fixture.items.forEach((item, i) => {
    item.originalResourceCd = mode === 'in' && i === 0 ? '022' : '021';
    item.specialDue = null;
    if (mode === 'out') item.alternateRank = 1;
    if (mode === 'alternate' && i < 3) Object.assign(item, { kind: 'piece', unitRequiredMinutes: 20,
      pieceId: item.itemId, piecePosition: i + 1, orderPinned: false });
  });
  const board: GrindingPlanningBoardResponse = { siteKey: 'site', category, view: 'resource', sourceRevision: 'source-0',
    laneRevisions: withRevisions ? revisions : undefined, boardVersion: 1, registeredFseibans: fixture.seibans, uncheckedFseibans: [], seibanOrder: fixture.seibans,
    resources: fixture.resources, items: fixture.items, testBars: [], load: [], unknownRequiredMinutesCount: 0,
    seibanProgress: {}, snapshotId: 'snapshot-0', nextCursor: null };
  const put = vi.spyOn(api, 'put').mockResolvedValue({ data: { items: [], laneRevisions: revisions, sourceRevision: 'source-0' } });
  const enqueueOverrides = vi.fn().mockReturnValue(true);
  const preview = vi.fn();
  const stored: PlanningBoardOperationRequest[] = [];
  const stale = new Error('stale'), refused = vi.fn();
  const options: Options = { scheduleSource, category, data: board, updateResourceMoveAsync: move, enqueueOverrides, setOrderPreview: preview,
    alternatePartKeys: mode === 'alternate' ? [selected] : [] };
  if (local) options.enqueueWrite = write => enqueueLocalPlanningBoardWrite({
    local: write.localRequest!, laneResources: write.laneResources, itemIds: write.itemIds, laneKey: cd => cd!, laneBaseline: board.laneRevisions,
    base: { board, devicePartition: 'test', siteKey: 'site', plant: 'mishima', scheduleSource, category },
    dueSource: 'excel', isCurrent: () => true, staleError: () => stale, onError: err => { if (withRevisions || err !== stale) throw err; refused(); },
    onSaved: () => write.onSaved?.({}, new Map()),
    outbox: { enqueue: async (op: PlanningBoardOperationRequest) => { stored.push(op); } } as Parameters<typeof enqueueLocalPlanningBoardWrite>[0]['outbox']
  });
  const hook = renderHook((orderPreview: OrderPreview | null) => useDueSortHarness(fixture, bulk,
    async () => ({ isError: false }), undefined, { ...options, orderPreview }), { initialProps: null as OrderPreview | null });
  let drained = 0;
  async function sent() {
    for (const op of stored.slice(drained)) {
      if (op.operationType === 'resource-move') await move(op.payload, 'operation-' + drained);
      else if (op.operationType === 'resource-order/bulk') await bulk(op.payload, 'operation-' + drained);
      else throw Error(op.operationType);
      expect(op.payload.items).toBeDefined();
      expect(op.payload).not.toHaveProperty('itemIds');
      drained++;
    }
    const request = put.mock.calls.at(-1);
    expect(request).toBeDefined();
    expect(Boolean(request![2])).toBe(local);
    expect(request![1]).toMatchObject({ scheduleSource });
    return request![1] as { itemIds: string[]; itemChecks: { itemId: string; orderPinned?: boolean }[]; move?: { resourceCd: string } };
  }
  return { ...hook, first, second, fixture, sent, stored, refused, enqueueOverrides, preview, put };
}

const variants = (['both', 'general', 'dCompany'] as const).flatMap(source => [false, true].map(local => ({ source, local })));
describe.each(variants)('guarded large lane (source: $source, queued: $local)', ({ source, local }) => {
  it.each(['manual', 'due', 'auto', 'alternate'])('saves and undoes %s order', async mode => {
    const h = setup(local, source, mode);
    const page = () => h.result.current.page;
    if (mode === 'auto') {
      act(() => page().proposeResourceOrder());
      expect(h.preview).toHaveBeenCalled();
      h.rerender(h.preview.mock.calls[0][0]);
      await act(async () => page().applyResourceOrder());
    } else await act(async () => {
      if (mode === 'due') page().sortResourceOrdersByDue();
      else if (mode === 'alternate') page().reorderAlternate!(h.first, h.second, 'after');
      else page().gantt.testBarControls.reorder!(h.first, h.second, 'after');
    });
    const sent = await h.sent();
    const original = h.fixture.items.map(i => i.itemId);
    expect(sent.itemIds).toHaveLength(original.length);
    expect(sent.itemIds).not.toEqual(original);
    if (mode === 'alternate') expect(sent.itemChecks[0]).toMatchObject({ itemId: h.first.itemId, orderPinned: true });
    await act(async () => page().undoResourceOrder());
    const undo = await h.sent();
    expect(h.put).toHaveBeenCalledTimes(2);
    expect(undo.itemIds).toEqual(original);
    if (mode === 'alternate') expect(undo.itemChecks[0]).toMatchObject({ itemId: h.first.itemId, orderPinned: false });
    h.unmount();
  });

  it.each([['in', 'cutting'], ['out', 'cutting'], ['out', 'grinding']] as const)('moves %s and restores the full %s order', async (mode, category) => {
    const h = setup(local, source, mode, category);
    const incoming = mode === 'in';
    const displayed = sortGrindingPlanningBoardItems(h.fixture.items.filter(i => i.originalResourceCd === '021'),
      h.fixture.seibans, 'resource', 'alternate').map(i => i.itemId);
    const target = incoming ? '021' : '022';
    await act(async () => h.result.current.page.moveResourceInGantt(h.first, target, null, 'after'));
    const sent = await h.sent();
    expect(sent.move?.resourceCd).toBe(target);
    if (incoming) {
      expect(sent.itemIds).toHaveLength(2003);
      expect(sent.itemChecks.map(i => i.itemId)).toEqual([h.first.itemId]);
    }
    await act(async () => h.result.current.page.undoResourceOrder());
    expect(h.enqueueOverrides.mock.calls[0][1][0]).not.toHaveProperty('alternateRank');
    if (incoming) {
      // The other bars kept their order through the move, so taking the bar back out restores the lane without a save.
      expect(sent.itemIds.filter(id => id !== h.first.itemId)).toEqual(displayed);
      expect(h.put.mock.calls.filter(([, body]) => (body as { resourceCd?: string }).resourceCd === target && !(body as { move?: unknown }).move)).toEqual([]);
    } else {
      const undo = await h.sent();
      expect(undo.itemIds).toEqual(displayed);
      expect(undo.itemIds.indexOf(h.first.itemId)).toBeGreaterThan(0);
    }
    h.unmount();
  });
});

describe.each(['general', 'dCompany'] as const)('filtered local lane (%s)', source => {
  it.each(['manual', 'out'])('queues %s only with lane revisions from the board', async mode => {
    for (const guarded of [false, true]) {
      const h = setup(true, source, mode, 'cutting', 300, guarded);
      const page = h.result.current.page;
      await act(async () => {
        if (mode === 'manual') page.gantt.testBarControls.reorder!(h.first, h.second, 'after');
        else await page.moveResourceInGantt(h.first, '022', null, 'after');
      });
      expect(h.stored).toHaveLength(guarded ? 1 : 0);
      expect(h.refused).toHaveBeenCalledTimes(guarded ? 0 : 1);
      if (guarded) expect(h.stored[0]).toMatchObject({
        operationType: mode === 'manual' ? 'resource-order/bulk' : 'resource-move',
        payload: { scheduleSource: source, laneRevisions: { '021': revisions['021'] } }
      });
      h.unmount();
    }
  });
});
