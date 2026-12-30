import { act, renderHook } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { usePieceChanges } from './usePlanningBoardPieceActions';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const mocks = vi.hoisted(() => ({ offline: vi.fn(), enqueue: vi.fn(), split: vi.fn(), notify: vi.fn(), subscribeRefusal: vi.fn() }));
vi.mock('./offline/planningBoardOfflineContext', () => ({ usePlanningBoardOffline: mocks.offline }));

const pieces = (count: number) => Array.from({ length: count }, (_, index) => ({ itemId: `piece:${index}`, kind: 'piece', pieceId: `${index}`,
  parentItemId: 'row:a', pieceSetVersion: 1, itemRevision: 'r', fhincd: 'P', plannedQuantity: index ? 1 : 2 }) as GrindingPlanningBoardItem);

const render = (items: GrindingPlanningBoardItem[], localOperationEnabled: boolean, hiddenCompletedItems: GrindingPlanningBoardItem[] = []) => {
  mocks.offline.mockReturnValue({ gate: { attemptLocal: () => true, generation: () => 0 }, outbox: { enqueue: mocks.enqueue, subscribeRefusal: mocks.subscribeRefusal }, localOperationEnabled });
  return renderHook(() => usePieceChanges({ interactionLocked: false, writeBlocked: false, bulkReady: true, refreshRequired: false, category: 'cutting',
    currentItemsRef: { current: items }, hiddenCompletedItems, localBase: { dueSource: 'excel' }, pieceMutations: { split: { mutateAsync: mocks.split }, merge: {}, opSplit: {}, opMerge: {} },
    runItemWrite: async (item: unknown, write: (context: unknown) => unknown) => write({ item: () => item }), notify: mocks.notify, clearPieceCompletion: vi.fn(),
    setCompletionNotice: vi.fn(), pieceFocusItemIdRef: { current: null }, setSelectedItemIdsByCategory: vi.fn(), setPieceFocusRevision: vi.fn()
  } as unknown as Parameters<typeof usePieceChanges>[0]));
};

describe.each([['通常の端末', false], ['ローカル運用の端末', true]] as const)('片の数の上限(%s)', (_name, local) => {
  beforeEach(() => { vi.clearAllMocks(); mocks.split.mockResolvedValue({ pieces: [] }); });

  it('50を超える分割は、送る前に理由を出して断る', async () => {
    const items = [...pieces(50), { ...pieces(1)[0]!, itemId: 'piece:other', parentItemId: 'row:b' }];
    const { result } = render(items, local);
    await expect(result.current([items[0]!], [1, 1])).rejects.toThrow('片は50までです');
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(mocks.split).not.toHaveBeenCalled();
  });

  it('表示から外れた完了済みの片も数えて、50を超える分割を断る', async () => {
    const items = pieces(49);
    const { result } = render(items, local, [{ ...pieces(1)[0]!, itemId: 'piece:done', pieceId: 'done' }]);
    await expect(result.current([items[0]!], [1, 1])).rejects.toThrow('片は50までです');
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(mocks.split).not.toHaveBeenCalled();
  });

  it('ちょうど50になる分割は、別の指示の片と、工程で分けた同じ片の2行目を数えずに送る', async () => {
    const items = [...pieces(49), { ...pieces(1)[0]!, itemId: 'piece:other', pieceId: 'other', parentItemId: 'row:b' }, { ...pieces(2)[1]!, itemId: 'pieceops:1:2' }];
    const { result } = render(items, local);
    await act(async () => { await result.current([items[0]!], [1, 1]); });
    expect(local ? mocks.enqueue : mocks.split).toHaveBeenCalledTimes(1);
  });

  const refusal = (status: number, errorCode: string, message: string) => ({ error: new AxiosError('failed', undefined, undefined, undefined,
    { status, data: { errorCode, message } } as AxiosResponse) });

  it.each([
    [refusal(400, 'PIECE_LIMIT_EXCEEDED', '片は50までです'), '片は50までです'],
    [refusal(400, 'PIECE_QUANTITY_CONFLICT', '分割数量の合計が指示数と一致しません'), 'ほかの変更と重なったため保存しませんでした'],
    [refusal(409, 'COMPLETED_ITEM', '完了済みの工程は変更できません'), '完了済みの工程は変更できません'],
    [refusal(409, 'STALE_SESSAKU_PIECES', '片が変更されています'), 'ほかの変更と重なったため保存しませんでした'],
    ['conflict', 'ほかの変更と重なったため保存しませんでした'],
    ['partial', 'ほかの変更と重なったため、一部を保存しませんでした']
  ] as const)('送り待ちからの知らせ(%s)で理由を出す', (reason, message) => {
    const unsubscribe = vi.fn();
    mocks.subscribeRefusal.mockReturnValue(unsubscribe);
    const view = render(pieces(2), local);
    view.rerender();
    expect(mocks.subscribeRefusal).toHaveBeenCalledTimes(local ? 1 : 0);
    mocks.subscribeRefusal.mock.calls[0]?.[0](reason);
    expect(mocks.notify.mock.calls).toEqual(local ? [[message, 'error']] : []);
    view.unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(local ? 1 : 0);
  });
});
