import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { procedureBoardApi } from './procedureBoardApi';
import { applyPageOperation, emptyLayout, placeItem } from './procedureBoardLayout';
import { formatPreview, useProcedureBoard } from './useProcedureBoard';

import type { BoardResponse, FormatProposal, Suggestions } from './procedureBoardApi';
import type { BoardItem } from './procedureBoardLayout';

vi.mock('./procedureBoardApi', async original => ({ ...await original<typeof import('./procedureBoardApi')>(),
  procedureBoardApi: { open: vi.fn(), get: vi.fn(), save: vi.fn(), suggestions: vi.fn(), events: vi.fn(), decide: vi.fn(), requestFormat: vi.fn(), format: vi.fn(), decideFormat: vi.fn() } }));
const initial = (): BoardResponse => ({ boardId: 'b', procedureId: 'topic', version: 1, layout: emptyLayout() });
const item = (): BoardItem => ({ itemId: crypto.randomUUID(), kind: 'text', textKind: 'body', text: '手順', origin: 'human', style: 'body' });
const suggestions = (): Suggestions => ({ boardVersion: 1, status: 'ready', current: { id: 'ai', boardVersion: 1, placements: [], headings: [], gaps: [], conflicts: [] }, previous: null, pollAfterMs: 5000 });
function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return renderHook(() => useProcedureBoard('topic'), { wrapper: ({ children }) => createElement(QueryClientProvider, { client }, children) });
}
function createText(text = item()) {
  return (layout: BoardResponse['layout']) => ({ layout: placeItem(layout, text, { page: 1, row: layout.pages[0].rows.length, col: 0, index: 0, mode: 'row' }),
    event: { type: 'text_created', payload: { itemId: text.itemId } } });
}
beforeEach(() => {
  vi.resetAllMocks(); vi.mocked(procedureBoardApi.events).mockResolvedValue({}); vi.mocked(procedureBoardApi.open).mockResolvedValue(initial());
  vi.mocked(procedureBoardApi.get).mockResolvedValue(initial()); vi.mocked(procedureBoardApi.suggestions).mockResolvedValue(suggestions());
  vi.mocked(procedureBoardApi.save).mockImplementation(async (_id, version, layout) => ({ ...initial(), version: version + 1, layout }));
});
afterEach(() => vi.useRealTimers());
describe('useProcedureBoard', () => {
  it('updates immediately, debounces and serializes different operation events, and reloads saved content', async () => {
    const hook = mount(); await waitFor(() => expect(hook.result.current.draft).toBeDefined());
    act(() => { hook.result.current.session.change(createText()); hook.result.current.session.change(createText()); });
    expect(hook.result.current.draft!.pages[0].rows).toHaveLength(2); expect(procedureBoardApi.save).not.toHaveBeenCalled();
    await waitFor(() => expect(procedureBoardApi.save).toHaveBeenCalledTimes(2));
    expect(vi.mocked(procedureBoardApi.save).mock.calls.map(call => call[1])).toEqual([1, 2]);
    const saved = hook.result.current.board!; hook.unmount(); vi.mocked(procedureBoardApi.open).mockResolvedValue(saved);
    const reloaded = mount(); await waitFor(() => expect(reloaded.result.current.draft).toEqual(saved.layout)); reloaded.unmount();
  });
  it.each([403, 409])('preserves drafts and stops further writes on %s', async status => {
    vi.mocked(procedureBoardApi.save).mockRejectedValue({ response: status ? { status } : undefined });
    vi.mocked(procedureBoardApi.get).mockResolvedValue({ ...initial(), version: 9 });
    const hook = mount(); await waitFor(() => expect(hook.result.current.draft).toBeDefined());
    act(() => hook.result.current.session.change(createText()));
    const draft = hook.result.current.draft;
    await waitFor(() => expect(hook.result.current.stopped).toBe(true));
    expect(hook.result.current.draft).toEqual(draft); expect(hook.result.current.forbidden).toBe(status === 403);
    if (status === 409) await waitFor(() => expect(hook.result.current.latest?.version).toBe(9));
    act(() => hook.result.current.session.change(createText()));
    expect(hook.result.current.draft).toBe(draft); expect(hook.result.current.pending).toBe(1);
    await new Promise(resolve => setTimeout(resolve, 350)); expect(procedureBoardApi.save).toHaveBeenCalledTimes(1);
    hook.unmount();
  });
  it.each(['suggestions', 'format'] as const)('does not stop saving after a %s polling GET failure', async source => {
    vi.mocked(procedureBoardApi[source]).mockRejectedValue(new Error('offline'));
    const hook = mount(); await waitFor(() => expect(hook.result.current.draft).toBeDefined());
    if (source === 'format') act(() => hook.result.current.session.receiveFormat({ proposalId: 'f', boardVersion: 1, status: 'running', pollAfterMs: 5000 }));
    await waitFor(() => expect(procedureBoardApi[source]).toHaveBeenCalled());
    act(() => hook.result.current.session.change(createText()));
    await waitFor(() => expect(hook.result.current.board?.version).toBe(2));
    expect(hook.result.current.stopped).toBe(false); hook.unmount();
  });
  it.each([undefined, 503])('retries a failed save (%s) without blocking input or losing jobs', async status => {
    vi.mocked(procedureBoardApi.save).mockRejectedValueOnce(status ? { response: { status } } : new Error('offline'));
    const hook = mount(); await waitFor(() => expect(hook.result.current.draft).toBeDefined());
    vi.useFakeTimers();
    act(() => hook.result.current.session.change(createText()));
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(hook.result.current.stopped).toBe(false); expect(hook.result.current.pending).toBe(1);
    act(() => hook.result.current.session.change(createText()));
    expect(hook.result.current.draft!.pages[0].rows).toHaveLength(2);
    await act(async () => vi.advanceTimersByTimeAsync(999)); expect(procedureBoardApi.save).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(vi.mocked(procedureBoardApi.save).mock.calls.map(call => call[1])).toEqual([1, 1, 2]);
    expect(vi.mocked(procedureBoardApi.save).mock.calls[1][3].id).toBe(vi.mocked(procedureBoardApi.save).mock.calls[0][3].id);
    expect(hook.result.current.pending).toBe(0); expect(hook.result.current.error).toBeUndefined();
    expect(hook.result.current.board!.layout.pages[0].rows).toHaveLength(2); hook.unmount();
  });
  it('backs off consecutive failures up to thirty seconds and resets after success', async () => {
    const hook = mount(); await waitFor(() => expect(hook.result.current.draft).toBeDefined());
    vi.useFakeTimers(); vi.mocked(procedureBoardApi.save).mockRejectedValue(new Error('offline'));
    act(() => hook.result.current.session.change(createText()));
    await act(async () => vi.advanceTimersByTimeAsync(300));
    let attempts = 1;
    for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
      await act(async () => vi.advanceTimersByTimeAsync(delay - 1)); expect(procedureBoardApi.save).toHaveBeenCalledTimes(attempts);
      await act(async () => vi.advanceTimersByTimeAsync(1)); expect(procedureBoardApi.save).toHaveBeenCalledTimes(++attempts);
    }
    vi.mocked(procedureBoardApi.save).mockImplementation(async (_id, version, layout) => ({ ...initial(), version: version + 1, layout }));
    await act(async () => vi.advanceTimersByTimeAsync(30000)); expect(hook.result.current.pending).toBe(0);
    act(() => hook.result.current.session.change(createText()));
    await act(async () => vi.advanceTimersByTimeAsync(300)); expect(hook.result.current.board?.version).toBe(3); hook.unmount();
  });
  it('reapplies queued changes in order onto latest, discarding only changes that throw', async () => {
    const remote = item(); remote.kind === 'text' && (remote.text = '別端末');
    const latest = { ...initial(), version: 9, layout: createText(remote)(emptyLayout()).layout };
    vi.mocked(procedureBoardApi.get).mockResolvedValue(latest);
    vi.mocked(procedureBoardApi.save).mockRejectedValueOnce({ response: { status: 409, data: { code: 'PROCEDURE_BOARD_VERSION_CONFLICT' } } });
    const hook = mount(); await waitFor(() => expect(hook.result.current.draft).toBeDefined());
    const first = item(), second = item();
    act(() => {
      hook.result.current.session.change(createText(first));
      hook.result.current.session.change(layout => {
        if (layout.pages[0].rows.some(row => row.cols.some(col => col.items.some(item => item.itemId === remote.itemId)))) throw new Error('no longer applicable');
        return createText()(layout);
      });
      hook.result.current.session.change(createText(second));
    });
    await waitFor(() => expect(hook.result.current.latest?.version).toBe(9));
    act(() => hook.result.current.session.latest());
    expect(hook.result.current.draft!.pages[0].rows.map(row => row.cols[0].items[0].itemId)).toEqual([remote.itemId, first.itemId, second.itemId]);
    await waitFor(() => expect(hook.result.current.pending).toBe(0));
    expect(vi.mocked(procedureBoardApi.save).mock.calls.map(call => call[1])).toEqual([1, 9, 10]);
    expect(hook.result.current.board?.version).toBe(11); hook.unmount();
  });
  it.each(['decision', 'events'])('retries failed %s writes with the same event ids', async source => {
    const value = suggestions(); value.current!.placements = [{ id: 'p', materialId: 'm', page: 1, row: 0, col: 0, index: 0, mode: 'row' }];
    vi.mocked(procedureBoardApi.suggestions).mockResolvedValue(value);
    vi.mocked(procedureBoardApi.decide).mockResolvedValue({ ...initial(), version: 2 });
    const write = source === 'decision' ? procedureBoardApi.decide : procedureBoardApi.events;
    vi.mocked(write).mockRejectedValueOnce(new Error('offline'));
    const hook = mount(); await waitFor(() => expect(hook.result.current.suggestions).toBeDefined());
    vi.useFakeTimers();
    act(() => hook.result.current.session.decide('ai', { proposalId: 'p', action: 'dismiss' }));
    await act(async () => vi.advanceTimersByTimeAsync(300)); expect(hook.result.current.stopped).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(hook.result.current.pending).toBe(0); expect(write).toHaveBeenCalledTimes(2);
    expect(vi.mocked(write).mock.calls[1]).toEqual(vi.mocked(write).mock.calls[0]); hook.unmount();
  });
  it.each(['placement', 'format'])('drops only a stale %s job, refetches proposals and continues saving', async source => {
    const value = suggestions(); value.current!.placements = [{ id: 'p', materialId: 'm', page: 1, row: 0, col: 0, index: 0, mode: 'row' }];
    vi.mocked(procedureBoardApi.suggestions).mockResolvedValue(value);
    const format = { proposalId: 'f', boardVersion: 1, status: 'ready', pollAfterMs: 5000 };
    vi.mocked(procedureBoardApi.format).mockResolvedValue({ ...format, status: 'stale' });
    const write = source === 'placement' ? procedureBoardApi.decide : procedureBoardApi.decideFormat;
    vi.mocked(write).mockRejectedValue({ response: { status: 409, data: { code: 'PROCEDURE_BOARD_SUGGESTION_STALE' } } });
    const hook = mount(); await waitFor(() => expect(hook.result.current.suggestions).toBeDefined());
    act(() => {
      if (source === 'placement') hook.result.current.session.decide('ai', { proposalId: 'p', action: 'dismiss' });
      else { hook.result.current.session.receiveFormat(format); hook.result.current.session.decideFormat('accept'); }
      hook.result.current.session.change(createText());
    });
    await waitFor(() => expect(hook.result.current.board?.version).toBe(2));
    expect(hook.result.current.stopped).toBe(false); expect(hook.result.current.pending).toBe(0);
    expect(procedureBoardApi.suggestions).toHaveBeenCalledTimes(2); expect(procedureBoardApi.get).not.toHaveBeenCalled();
    if (source === 'format') { expect(procedureBoardApi.format).toHaveBeenCalled(); expect(hook.result.current.format?.status).toBe('stale'); }
    hook.unmount();
  });
  it('ignores older suggestions without fetching or replacing board/draft references', async () => {
    const hook = mount(); await waitFor(() => expect(hook.result.current.suggestions).toBeDefined());
    act(() => hook.result.current.session.change(createText()));
    await waitFor(() => expect(hook.result.current.board?.version).toBe(2));
    const snapshot = hook.result.current;
    await act(async () => { await hook.result.current.session.receive(suggestions()); await hook.result.current.session.receive(suggestions()); });
    expect(procedureBoardApi.get).not.toHaveBeenCalled();
    expect(hook.result.current.board).toBe(snapshot.board); expect(hook.result.current.draft).toBe(snapshot.draft);
    expect(hook.result.current.suggestions).toBe(snapshot.suggestions); hook.unmount();
  });
  it('does not overwrite new edits with an in-flight save response', async () => {
    let resolve!: (value: BoardResponse) => void;
    vi.mocked(procedureBoardApi.save).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const hook = mount(); await waitFor(() => expect(hook.result.current.draft).toBeDefined());
    act(() => hook.result.current.session.change(createText())); await waitFor(() => expect(procedureBoardApi.save).toHaveBeenCalledOnce());
    const saved = { ...initial(), version: 2, layout: hook.result.current.draft! };
    act(() => hook.result.current.session.change(createText()));
    await act(async () => resolve(saved));
    expect(hook.result.current.draft!.pages[0].rows).toHaveLength(2); hook.unmount();
  });
  it('holds suggestions during editing and fetches the board before applying a newer version', async () => {
    const hook = mount(); await waitFor(() => expect(hook.result.current.draft).toBeDefined());
    act(() => hook.result.current.session.busy(true));
    const next = { ...suggestions(), boardVersion: 2 }; vi.mocked(procedureBoardApi.get).mockResolvedValue({ ...initial(), version: 2 });
    await act(async () => hook.result.current.session.receive(next));
    expect(hook.result.current.suggestions?.boardVersion).not.toBe(2); expect(procedureBoardApi.get).not.toHaveBeenCalled();
    act(() => hook.result.current.session.busy(false));
    await waitFor(() => expect(hook.result.current.suggestions?.boardVersion).toBe(2)); hook.unmount();
  });
  it('records displayed placements before sending decisions and rejects stale decisions', async () => {
    const value = suggestions(); value.current!.placements = [{ id: 'p', materialId: 'm', page: 1, row: 0, col: 0, index: 0, mode: 'row' }];
    vi.mocked(procedureBoardApi.suggestions).mockResolvedValue(value); vi.mocked(procedureBoardApi.events).mockResolvedValue({});
    vi.mocked(procedureBoardApi.decide).mockResolvedValue({ ...initial(), version: 2 });
    const hook = mount(); await waitFor(() => expect(hook.result.current.suggestions?.current).toBeDefined());
    act(() => hook.result.current.session.decide('ai', { proposalId: 'p', action: 'accept', itemId: crypto.randomUUID() }));
    await waitFor(() => expect(procedureBoardApi.decide).toHaveBeenCalledOnce());
    expect(vi.mocked(procedureBoardApi.events).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(procedureBoardApi.decide).mock.invocationCallOrder[0]);
    act(() => hook.result.current.session.decide('ai', { proposalId: 'p', action: 'dismiss' }));
    await new Promise(resolve => setTimeout(resolve, 350)); expect(procedureBoardApi.decide).toHaveBeenCalledOnce(); hook.unmount();
  });
  it('keeps format preview separate from canonical layout until acceptance succeeds', async () => {
    const board = initial(); board.layout = createText()(board.layout).layout;
    vi.mocked(procedureBoardApi.open).mockResolvedValue(board);
    const format: FormatProposal = { proposalId: 'f', boardVersion: 1, status: 'ready', pollAfterMs: 5000,
      result: { pages: board.layout.pages.map(page => ({ page: page.page, rows: page.rows.map(row => ({ w: row.w, cols: row.cols.map(col => ({ itemIds: col.items.map(item => item.itemId) })) })) })),
        styles: [{ itemId: board.layout.pages[0].rows[0].cols[0].items[0].itemId, style: 'caution' }] } };
    const hook = mount(); await waitFor(() => expect(hook.result.current.draft).toEqual(board.layout));
    act(() => hook.result.current.session.receiveFormat(format));
    expect(formatPreview(board.layout, format)!.pages[0].rows[0].cols[0].items[0].style).toBe('caution');
    expect(hook.result.current.board!.layout).toEqual(board.layout);
    let resolve!: (value: BoardResponse) => void;
    vi.mocked(procedureBoardApi.decideFormat).mockImplementation(() => new Promise(done => { resolve = done; }));
    act(() => hook.result.current.session.decideFormat('accept')); await waitFor(() => expect(procedureBoardApi.decideFormat).toHaveBeenCalledOnce());
    expect(hook.result.current.board!.layout).toEqual(board.layout);
    await act(async () => resolve({ ...board, version: 2, layout: formatPreview(board.layout, format)! }));
    expect(hook.result.current.board!.version).toBe(2); hook.unmount();
  });
});

describe('display and work records', () => {
  it('records only observed proposals, batches them once and completes material work after saving', async () => {
    const value = suggestions(); value.current!.placements = ['p1', 'p2'].map(id => ({ id, materialId: id, page: 1, row: 0, col: 0, index: 0, mode: 'row' }));
    vi.mocked(procedureBoardApi.suggestions).mockResolvedValue(value);
    const hook = mount(); await waitFor(() => expect(hook.result.current.suggestions).toBeDefined());
    expect(procedureBoardApi.events).not.toHaveBeenCalled();
    act(() => { hook.result.current.session.show('p1'); hook.result.current.session.show('p1'); hook.result.current.session.show('p2'); });
    await waitFor(() => expect(procedureBoardApi.events).toHaveBeenCalledOnce());
    expect(vi.mocked(procedureBoardApi.events).mock.calls[0][2].map(event => event.payload.proposalId)).toEqual(['p1', 'p2']);
    const materialItem: BoardItem = { itemId: crypto.randomUUID(), kind: 'material', materialId: 'p1', origin: 'human', style: 'body' };
    act(() => { hook.result.current.session.touch('p1'); hook.result.current.session.change(layout => {
      const result = placeItem(layout, materialItem, { page: 1, row: 0, col: 0, index: 0, mode: 'row' });
      return { layout: result, event: { type: 'material_placed', payload: { itemId: materialItem.itemId, materialId: 'p1', to: { page: 1, row: 0, col: 0, index: 0 } } } };
    }); });
    await waitFor(() => expect(procedureBoardApi.save).toHaveBeenCalledOnce());
    const payload = vi.mocked(procedureBoardApi.save).mock.calls[0][3].payload;
    expect(payload).toMatchObject({ materialId: 'p1', workId: expect.any(String), activeMs: expect.any(Number) });
    await waitFor(() => expect(procedureBoardApi.events).toHaveBeenCalledTimes(2));
    expect(vi.mocked(procedureBoardApi.events).mock.calls[1][2][0]).toMatchObject({ type: 'material_work', payload: { completed: true, workId: payload.workId } }); hook.unmount();
  });
  it('merges continuous same-row width changes into a single valid save', async () => {
    const board = initial(); board.layout = placeItem(placeItem(emptyLayout(), item(), { page: 1, row: 0, col: 0, index: 0, mode: 'row' }), item(), { page: 1, row: 0, col: 1, index: 0, mode: 'col' });
    vi.mocked(procedureBoardApi.open).mockResolvedValue(board);
    const hook = mount(); await waitFor(() => expect(hook.result.current.draft).toBeDefined());
    act(() => { for (const left of [.55, .6, .7]) hook.result.current.session.change(layout => {
      const result = structuredClone(layout); result.pages[0].rows[0].w = [left, 1 - left];
      return { layout: result, event: { type: 'columns_resized', payload: { page: 1, row: 0 } } };
    }, 'width:1:0'); });
    await waitFor(() => expect(procedureBoardApi.save).toHaveBeenCalledOnce());
    expect(vi.mocked(procedureBoardApi.save).mock.calls[0][2].pages[0].rows[0].w).toEqual([.7, 1 - .7]); hook.unmount();
  });
  it('coalesces queued material_work records while offline so only the latest pulse is sent on reconnect', async () => {
    vi.useFakeTimers();
    const hook = mount();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(hook.result.current.draft).toBeDefined();
    vi.mocked(procedureBoardApi.events).mockRejectedValue(new Error('offline'));
    act(() => hook.result.current.session.touch('m1'));
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    vi.mocked(procedureBoardApi.events).mockClear();
    vi.mocked(procedureBoardApi.events).mockResolvedValue({});
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(procedureBoardApi.events).toHaveBeenCalled();
    const firstCallEvents = vi.mocked(procedureBoardApi.events).mock.calls[0][2];
    expect(firstCallEvents).toHaveLength(1);
    expect(firstCallEvents[0]).toMatchObject({ type: 'material_work', payload: { materialId: 'm1' } });
    expect(Number(firstCallEvents[0].payload.activeMs)).toBeGreaterThanOrEqual(20_000);
    expect(hook.result.current.stopped).toBe(false);
    hook.unmount();
  });
  it('does not stop a viewer terminal when appendEvents returns 409, refreshes to latest, and re-enqueues material_work without placement_shown', async () => {
    vi.useFakeTimers();
    const value = suggestions(); value.current!.placements = [{ id: 'p1', materialId: 'm1', page: 1, row: 0, col: 0, index: 0, mode: 'row' }];
    vi.mocked(procedureBoardApi.suggestions).mockResolvedValue(value);
    const latest = { ...initial(), version: 2, layout: createText()(emptyLayout()).layout };
    vi.mocked(procedureBoardApi.events)
      .mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'PROCEDURE_BOARD_VERSION_CONFLICT' } } })
      .mockResolvedValue({});
    vi.mocked(procedureBoardApi.get).mockResolvedValue(latest);
    const hook = mount();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(hook.result.current.suggestions).toBeDefined();
    act(() => {
      hook.result.current.session.show('p1');
      hook.result.current.session.touch('m1');
      hook.result.current.session.touch('m2');
    });
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(hook.result.current.stopped).toBe(false);
    expect(hook.result.current.board?.version).toBe(2);
    expect(hook.result.current.draft).toEqual(latest.layout);
    expect(procedureBoardApi.events).toHaveBeenCalledTimes(2);
    expect(vi.mocked(procedureBoardApi.events).mock.calls[0][1]).toBe(1);
    expect(vi.mocked(procedureBoardApi.events).mock.calls[0][2].map(event => event.type)).toEqual(['placement_shown', 'material_work']);
    expect(vi.mocked(procedureBoardApi.events).mock.calls[1][1]).toBe(2);
    expect(vi.mocked(procedureBoardApi.events).mock.calls[1][2]).toHaveLength(1);
    expect(vi.mocked(procedureBoardApi.events).mock.calls[1][2][0]).toMatchObject({ type: 'material_work', payload: { materialId: 'm1' } });
    hook.unmount();
  });
  it('waits until the last queued change sharing the same workId succeeds before recording completed material_work', async () => {
    vi.useFakeTimers();
    const materialItem: BoardItem = { itemId: crypto.randomUUID(), kind: 'material', materialId: 'm1', origin: 'human', style: 'body' };
    let saveAttempt = 0;
    vi.mocked(procedureBoardApi.save).mockImplementation(async (_id, version, layout) => {
      saveAttempt += 1;
      if (saveAttempt === 2) throw new Error('offline');
      return { ...initial(), version: version + 1, layout };
    });
    const hook = mount();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    act(() => {
      hook.result.current.session.touch('m1');
      hook.result.current.session.change(layout => ({
        layout: placeItem(layout, materialItem, { page: 1, row: 0, col: 0, index: 0, mode: 'row' }),
        event: { type: 'material_placed', payload: { itemId: materialItem.itemId, materialId: 'm1', to: { page: 1, row: 0, col: 0, index: 0 } } },
      }));
      hook.result.current.session.change(layout => ({
        layout: placeItem(layout, materialItem, { page: 2, row: 0, col: 0, index: 0, mode: 'row' }),
        event: { type: 'item_moved', payload: { itemId: materialItem.itemId, from: { page: 1, row: 0, col: 0, index: 0 }, to: { page: 2, row: 0, col: 0, index: 0 } } },
      }));
    });
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(procedureBoardApi.save).toHaveBeenCalledTimes(2);
    expect(procedureBoardApi.events).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(procedureBoardApi.save).toHaveBeenCalledTimes(3);
    expect(procedureBoardApi.events).toHaveBeenCalledTimes(1);
    const secondSaveActiveMs = Number(vi.mocked(procedureBoardApi.save).mock.calls[2][3].payload.activeMs);
    const completedWork = vi.mocked(procedureBoardApi.events).mock.calls[0][2][0];
    expect(completedWork).toMatchObject({ type: 'material_work', payload: { materialId: 'm1', completed: true } });
    expect(Number(completedWork.payload.activeMs)).toBeGreaterThanOrEqual(secondSaveActiveMs);
    expect(hook.result.current.stopped).toBe(false);
    hook.unmount();
  });
  it('merges trailing material_work queued while the first pulse was in-flight before retrying', async () => {
    vi.useFakeTimers();
    let rejectFirst!: (reason?: unknown) => void;
    vi.mocked(procedureBoardApi.events)
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject; }))
      .mockResolvedValue({});
    const hook = mount();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    act(() => hook.result.current.session.touch('m1'));
    await act(async () => vi.advanceTimersByTimeAsync(10_300));
    expect(procedureBoardApi.events).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    await act(async () => { rejectFirst(new Error('offline')); });
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(procedureBoardApi.events).toHaveBeenCalledTimes(2);
    const retryEvents = vi.mocked(procedureBoardApi.events).mock.calls[1][2];
    expect(retryEvents).toHaveLength(1);
    expect(Number(retryEvents[0].payload.activeMs)).toBeGreaterThanOrEqual(20_000);
    expect(hook.result.current.pending).toBe(0);
    expect(hook.result.current.stopped).toBe(false);
    hook.unmount();
  });
  it('retains material_work across 409 refresh failure and while busy, then sends on the latest version', async () => {
    vi.useFakeTimers();
    const latest = { ...initial(), version: 2, layout: createText()(emptyLayout()).layout };
    vi.mocked(procedureBoardApi.events)
      .mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'PROCEDURE_BOARD_VERSION_CONFLICT' } } })
      .mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'PROCEDURE_BOARD_VERSION_CONFLICT' } } })
      .mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'PROCEDURE_BOARD_VERSION_CONFLICT' } } })
      .mockResolvedValue({});
    vi.mocked(procedureBoardApi.get)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(latest);
    const hook = mount();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    act(() => {
      hook.result.current.session.touch('m1');
      hook.result.current.session.touch('m2');
    });
    // 1st 409 -> get() fails (offline) -> retains material_work and schedules retry.
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(hook.result.current.pending).toBe(1);
    expect(hook.result.current.stopped).toBe(false);
    // Enter busy before retry fires -> 2nd 409 while busy retains material_work without overwriting draft.
    act(() => hook.result.current.session.busy(true));
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(hook.result.current.pending).toBe(1);
    expect(hook.result.current.board?.version).toBe(1);
    // Leaving busy triggers flush -> 3rd 409 -> get() succeeds -> sends material_work on version 2.
    act(() => hook.result.current.session.busy(false));
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(hook.result.current.stopped).toBe(false);
    expect(hook.result.current.board?.version).toBe(2);
    expect(hook.result.current.pending).toBe(0);
    expect(procedureBoardApi.events).toHaveBeenCalledTimes(4);
    expect(vi.mocked(procedureBoardApi.events).mock.calls[3][1]).toBe(2);
    expect(vi.mocked(procedureBoardApi.events).mock.calls[3][2][0]).toMatchObject({ type: 'material_work', payload: { materialId: 'm1' } });
    hook.unmount();
  });
  it('preserves a change queued while awaiting get() after a 409 on material_work', async () => {
    vi.useFakeTimers();
    const materialItem: BoardItem = { itemId: crypto.randomUUID(), kind: 'material', materialId: 'm1', origin: 'human', style: 'body' };
    let resolveGet!: (value: BoardResponse) => void;
    vi.mocked(procedureBoardApi.events)
      .mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'PROCEDURE_BOARD_VERSION_CONFLICT' } } })
      .mockResolvedValue({});
    vi.mocked(procedureBoardApi.get).mockImplementationOnce(() => new Promise(resolve => { resolveGet = resolve; }));
    const hook = mount();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    act(() => hook.result.current.session.touch('m1'));
    // Trigger 10s material_work -> 409 -> pauses inside get().
    await act(async () => vi.advanceTimersByTimeAsync(10_300));
    expect(procedureBoardApi.get).toHaveBeenCalledOnce();
    // Queue a change for the same material (same workId) while get() is still pending.
    act(() => hook.result.current.session.change(layout => ({
      layout: placeItem(layout, materialItem, { page: 1, row: 0, col: 0, index: 0, mode: 'row' }),
      event: { type: 'material_placed', payload: { itemId: materialItem.itemId, materialId: 'm1', to: { page: 1, row: 0, col: 0, index: 0 } } },
    })));
    await act(async () => { resolveGet({ ...initial(), version: 2 }); });
    expect(procedureBoardApi.save).toHaveBeenCalledOnce();
    expect(vi.mocked(procedureBoardApi.save).mock.calls[0][3]).toMatchObject({
      type: 'material_placed',
      payload: { itemId: materialItem.itemId, materialId: 'm1' },
    });
    expect(hook.result.current.board?.layout.pages[0].rows[0].cols[0].items[0].itemId).toBe(materialItem.itemId);
    hook.unmount();
  });
  it('refreshes activeMs and event id right before resending an incomplete material_work after network failure or 409', async () => {
    vi.useFakeTimers();
    const latest = { ...initial(), version: 2, layout: createText()(emptyLayout()).layout };
    vi.mocked(procedureBoardApi.events)
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'PROCEDURE_BOARD_VERSION_CONFLICT' } } })
      .mockResolvedValue({});
    vi.mocked(procedureBoardApi.get).mockResolvedValue(latest);
    const hook = mount();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    act(() => hook.result.current.session.touch('m1'));
    // 1st attempt at 10.3s fails (offline).
    await act(async () => vi.advanceTimersByTimeAsync(10_300));
    expect(procedureBoardApi.events).toHaveBeenCalledTimes(1);
    const first = vi.mocked(procedureBoardApi.events).mock.calls[0][2][0];
    // Retry at +1s advances activeMs, gets new id, hits 409 -> get() -> re-enqueues and sends on v2.
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(procedureBoardApi.events).toHaveBeenCalledTimes(3);
    const second = vi.mocked(procedureBoardApi.events).mock.calls[1][2][0];
    const third = vi.mocked(procedureBoardApi.events).mock.calls[2][2][0];
    expect(second.id).not.toBe(first.id);
    expect(Number(second.payload.activeMs)).toBeGreaterThan(Number(first.payload.activeMs));
    expect(vi.mocked(procedureBoardApi.events).mock.calls[2][1]).toBe(2);
    expect(third.id).not.toBe(second.id);
    expect(Number(third.payload.activeMs)).toBeGreaterThanOrEqual(Number(second.payload.activeMs));
    expect(hook.result.current.stopped).toBe(false);
    hook.unmount();
  });
  it('recognizes errorCode for PROCEDURE_BOARD_SUGGESTION_STALE without stopping', async () => {
    const value = suggestions(); value.current!.placements = [{ id: 'p', materialId: 'm', page: 1, row: 0, col: 0, index: 0, mode: 'row' }];
    vi.mocked(procedureBoardApi.suggestions).mockResolvedValue(value);
    vi.mocked(procedureBoardApi.decide).mockRejectedValueOnce({ response: { status: 409, data: { errorCode: 'PROCEDURE_BOARD_SUGGESTION_STALE' } } });
    const hook = mount(); await waitFor(() => expect(hook.result.current.suggestions).toBeDefined());
    act(() => hook.result.current.session.decide('ai', { proposalId: 'p', action: 'dismiss' }));
    await waitFor(() => expect(procedureBoardApi.decide).toHaveBeenCalledOnce());
    await waitFor(() => expect(hook.result.current.pending).toBe(0));
    expect(hook.result.current.stopped).toBe(false);
    hook.unmount();
  });
});

describe('page operations in the save queue', () => {
  it('saves identical empty-page moves and clears page-numbered proposals', async () => {
    const hook = mount(); await waitFor(() => expect(hook.result.current.suggestions).toBeDefined());
    act(() => hook.result.current.session.change(layout => {
      const event = { type: 'page_moved' as const, payload: { from: 1, to: 3 } };
      return { layout: applyPageOperation(layout, event), event };
    }));
    expect(hook.result.current.suggestions).toBeUndefined();
    await waitFor(() => expect(procedureBoardApi.save).toHaveBeenCalledOnce());
    expect(vi.mocked(procedureBoardApi.save).mock.calls[0]).toMatchObject({ 1: 1, 3: { type: 'page_moved', payload: { from: 1, to: 3 } } });
    expect(hook.result.current.board?.version).toBe(2);
    await act(async () => hook.result.current.session.receive(suggestions()));
    expect(hook.result.current.suggestions).toBeUndefined(); hook.unmount();
  });
  it.each([1, 20])('previews formatting with exactly %s pages', count => {
    const layout = emptyLayout(); layout.pages = Array.from({ length: count }, (_, index) => ({ page: index + 1, heading: '', rows: [] }));
    const proposal: FormatProposal = { proposalId: 'format', boardVersion: 1, status: 'ready', pollAfterMs: 5000,
      result: { pages: layout.pages.map(({ page }) => ({ page, rows: [] })), styles: [] } };
    expect(formatPreview(layout, proposal)).toEqual(layout);
    proposal.result!.pages = count === 1 ? [...proposal.result!.pages, { page: 2, rows: [] }] : proposal.result!.pages.slice(0, -1);
    expect(formatPreview(layout, proposal)).toBeUndefined();
  });
});
