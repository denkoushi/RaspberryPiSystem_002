import { replaceEqualDeep } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { createPlanningBoardOutbox, scopeKey } from './offline/planningBoardOutbox';
import { openOutbox } from './offline/planningBoardOutboxRecord';
import { mockSnapshotDb } from './offline/planningBoardSnapshotTestDb';
import { useProjectedBoard } from './offline/usePlanningBoardOutbox';
import { applyOptimisticOverride } from './planningBoardPageModel';
import { usePlanningBoardPageData } from './usePlanningBoardPageData';
import { sharePlanningBoardItems } from './usePlanningBoardQueryData';
import { usePlanningBoardWriteQueue } from './usePlanningBoardWriteQueue';

import type { OutboxData } from './offline/planningBoardOutbox';
import type { GrindingPlanningBoardResponse as Board, PlanningBoardOperation } from '@raspi-system/shared-types';

vi.mock('idb', () => ({ openDB: vi.fn(), deleteDB: vi.fn() }));
vi.mock('@tanstack/react-query', async original => {
  const query = await original<typeof import('@tanstack/react-query')>();
  return { ...query, replaceEqualDeep: vi.fn(query.replaceEqualDeep) };
});
afterEach(() => { vi.unstubAllGlobals(); });

const scope = { devicePartition: 'd', siteKey: 's', category: 'grinding', plant: 'sendai', scheduleSource: 'both' } as const;
const guard = { sourceRevision: 'v', laneRevisions: { A: 'a', B: 'b' } };
const ref = (itemId: string) => ({ itemId, itemRevision: 'r', overrideVersion: 0 });

async function move(local: boolean, size: number) {
  const items = Array.from({ length: size }, (_, i) => ({
    ...ref(String(i)), version: 0, fseiban: '1', effectiveResourceCd: i ? (local ? 'B' : 'C') : 'A', alternateRank: i || 1, orderPinned: false
  }));
  let board = { ...guard, siteKey: 's', view: 'resource', snapshotId: 'first', items } as unknown as Board;
  const request = { ...ref('0'), resourceCd: 'B', expectedMountedResourceCd: null };
  const moved = { ...board.items[0], effectiveResourceCd: 'B', alternateRank: local ? size : 1 };
  const saved = { ...moved, version: 1, itemRevision: 'saved' };
  const send = vi.fn(async () => ({ sourceRevision: 'v', items: local ? [saved, ...board.items.slice(1)] : [saved] }));
  const refresh = vi.fn(async () => true);
  let data: OutboxData | undefined;
  let previews: PlanningBoardOperation[] = [];
  if (local) {
    mockSnapshotDb();
    const db = openOutbox('d', vi.fn(), () => true);
    await db.commit(state => { state.bases[scopeKey(scope)] = { ...board, snapshotId: 'stored' }; });
  }
  const box = local ? createPlanningBoardOutbox('d', {
    current: () => true, canSend: async () => true, send,
    changed: next => { data = next; view.rerender(); }
  }) : undefined;
  if (box) data = await box.read();
  const view = renderHook(() => {
    const outbox = data ? { ...data, devicePartition: 'd', previews } as unknown as Parameters<typeof useProjectedBoard>[0] : null;
    const { localBase, projected } = useProjectedBoard(outbox, board, true, scope, refresh);
    const page = usePlanningBoardPageData(projected, 's').data!;
    const queue = usePlanningBoardWriteQueue({ scope: 's', items: page.items, order: [], sourceRevision: 'v',
      refresh, onError: vi.fn(), onStart: vi.fn(), onSuccess: vi.fn() });
    return { localBase, items: queue.items, enqueue: queue.enqueue };
  });
  // A second reader has already supplied equal copies. A later read reuses its unchanged rows.
  board = structuredClone(board);
  view.rerender();
  const before = view.result.current.items;
  const comparisons = vi.mocked(replaceEqualDeep);
  comparisons.mockClear();
  if (box) {
    const order = [...items.slice(1), items[0]].map(item => ref(item.itemId));
    await box.enqueue({ ...view.result.current.localBase!, targetIds: ['0'], operationType: 'resource-move',
      payload: { ...guard, items: order, move: request } },
    op => { previews = [op]; view.rerender(); return undefined; });
    previews = [];
    view.rerender();
    expect(view.result.current.items[0].effectiveResourceCd).toBe('B');
    await box.replay();
    await box.close();
  } else {
    await act(async () => {
      expect(view.result.current.enqueue({ label: '資源CD', itemIds: ['0'], seibans: ['1'], save: send,
        apply: display => ({ ...display, items: display.items.map(item => item.itemId === '0'
          ? { ...applyOptimisticOverride(item, request), alternateRank: 1 } : item) }) })).toBe(true);
    });
  }
  expect(send).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalled();
  expect(view.result.current.items[0].itemRevision).toBe('saved');
  board = { ...board, snapshotId: 'next', items: [{ ...saved }, ...board.items.slice(1)] };
  view.rerender();
  expect(view.result.current.items[size - 1]).toBe(before[size - 1]);
  view.unmount();
  return comparisons.mock.calls.flatMap(([a, b]) =>
    a !== b && a && typeof a === 'object' && 'itemId' in a ? [a.itemId] : []);
}

it.each([false, true])('compares only the moved row through save, send, acknowledgement and reread (local=%s)', async local => {
  const small = await move(local, 3);
  expect(small.length).toBeGreaterThan(0);
  expect(new Set(small)).toEqual(new Set(['0']));
  expect(await move(local, 100)).toEqual(small);
});

it('remembers equal copies across readers in either direction', () => {
  const [a, b, c, d] = Array.from({ length: 4 }, () => [ref('0')]);
  sharePlanningBoardItems(a, b);
  sharePlanningBoardItems(c, d);
  sharePlanningBoardItems(a, c);
  vi.mocked(replaceEqualDeep).mockClear();
  expect(sharePlanningBoardItems(d, c)).toBe(d);
  expect(sharePlanningBoardItems(b, d)).toBe(b);
  expect(replaceEqualDeep).not.toHaveBeenCalled();
});
