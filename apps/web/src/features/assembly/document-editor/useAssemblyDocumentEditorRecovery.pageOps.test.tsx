import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { createOverlayForRange, moveOverlayPage } from './assemblyDocumentEditorDraft';
import { readAssemblyDocumentEditorRecovery, writeAssemblyDocumentEditorRecovery } from './assemblyDocumentEditorRecovery';
import { useAssemblyDocumentEditorRecovery } from './useAssemblyDocumentEditorRecovery';

import type { PendingMaterialPlacement } from './documentEditorMaterialPlacements';

const bbox = { xRatio: 0.1, yRatio: 0.1, widthRatio: 0.2, heightRatio: 0.2 };
const text = (id: string, pageIndex: number) => ({ ...createOverlayForRange('TEXT', pageIndex, bbox), id });
const placement = (elementId: string): PendingMaterialPlacement => ({ elementId, materialId: `material-${elementId}`, assetId: `asset-${elementId}` });
const base = { baseUpdatedAt: '2026-08-21T00:00:00.000Z', editVersion: 0 };
const next = { baseUpdatedAt: '2026-08-22T00:00:00.000Z', editVersion: 1 };
const moveToSecond = (elements: ReturnType<typeof text>[]) => moveOverlayPage(elements, 0, 1);
const read = () => readAssemblyDocumentEditorRecovery(window.localStorage, 'doc', next);

function renderRecovery(options: { dirty: boolean; offered?: ReturnType<typeof text>[]; offeredPlacements?: PendingMaterialPlacement[] }) {
  if (options.offered) {
    writeAssemblyDocumentEditorRecovery(window.localStorage, {
      version: 1, documentId: 'doc', ...base, savedAt: base.baseUpdatedAt, elements: options.offered, materialPlacements: options.offeredPlacements
    });
  }
  return renderHook(() => useAssemblyDocumentEditorRecovery({
    documentId: 'doc', ...base, elements: [], materialPlacements: [placement('hook-prop')], enabled: true, dirty: options.dirty
  }));
}

describe('recovery rebase per page operation', () => {
  beforeEach(() => window.localStorage.clear());

  it('delete: an offered element moved off the deleted page is appended at the end; removed placements are discarded', () => {
    const offered = [text('moved', 0), text('removed', 0), text('later', 1)];
    const hook = renderRecovery({ dirty: false, offered, offeredPlacements: [placement('removed'), placement('later')] });
    expect(hook.result.current.pending).not.toBeNull();
    // `moved` now lives on page 1 in the live draft; `removed` is gone.
    act(() => hook.result.current.deletePage(0, next, [text('later', 0), text('moved', 0)], false, []));
    expect(hook.result.current.pending?.elements.map(element => [element.id, element.pageIndex])).toEqual([['later', 0], ['moved', 0]]);
    expect(hook.result.current.pending?.materialPlacements).toEqual([placement('later')]);
    expect(read()?.elements.map(element => element.id)).toEqual(['later', 'moved']);
  });

  it('delete gates on the caller-computed unsaved flag, not the hook dirty flag, and stores the passed placements', () => {
    const dirtyButEqual = renderRecovery({ dirty: true });
    act(() => dirtyButEqual.result.current.deletePage(0, next, [text('a', 0)], false, [placement('a')]));
    expect(read()).toBeNull();
    dirtyButEqual.unmount();
    expect(read()).toBeNull();
    const unsaved = renderRecovery({ dirty: false });
    act(() => unsaved.result.current.deletePage(0, next, [text('a', 0)], true, [placement('a')]));
    expect(read()).toMatchObject({ elements: [text('a', 0)], materialPlacements: [placement('a')] });
    expect(unsaved.result.current.pending).toBeNull();
  });

  it('move gates on the caller-computed unsaved flag, not the hook dirty flag, and stores the passed placements', () => {
    const dirtyButEqual = renderRecovery({ dirty: true });
    act(() => dirtyButEqual.result.current.rebasePages(next, moveToSecond, [text('a', 1)], false, [placement('a')]));
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(read()).toBeNull();
    act(() => dirtyButEqual.result.current.rebasePages(next, moveToSecond, [text('a', 1)], true, [placement('a')]));
    expect(read()).toMatchObject({ elements: [text('a', 1)], materialPlacements: [placement('a')] });
  });

  it('move with an offered copy moves its elements and keeps its placements untouched, ignoring the passed ones', () => {
    const hook = renderRecovery({ dirty: false, offered: [text('a', 0), text('b', 1)], offeredPlacements: [placement('a')] });
    act(() => hook.result.current.rebasePages(next, moveToSecond, [text('x', 0)], true, [placement('x')]));
    expect(hook.result.current.pending?.elements.map(element => [element.id, element.pageIndex])).toEqual([['a', 1], ['b', 0]]);
    expect(hook.result.current.pending?.materialPlacements).toEqual([placement('a')]);
    expect(read()?.materialPlacements).toEqual([placement('a')]);
  });

  it('rebasePages (import, orientation) has no placement argument and stores the hook-level placements', () => {
    const hook = renderRecovery({ dirty: true });
    act(() => hook.result.current.rebasePages(next, items => items, [text('a', 0)], false));
    expect(read()).toBeNull();
    act(() => hook.result.current.rebasePages(next, items => items, [text('a', 0)], true));
    expect(read()).toMatchObject({ elements: [text('a', 0)], materialPlacements: [placement('hook-prop')] });
  });

  it('rebasePages with an offered copy transforms the offered elements and keeps its placements', () => {
    const hook = renderRecovery({ dirty: false, offered: [text('a', 0)], offeredPlacements: [placement('a')] });
    act(() => hook.result.current.rebasePages(next, items => items.map(element => ({ ...element, pageIndex: element.pageIndex + 2 })), [text('x', 0)], true));
    expect(hook.result.current.pending?.elements.map(element => [element.id, element.pageIndex])).toEqual([['a', 2]]);
    expect(read()?.materialPlacements).toEqual([placement('a')]);
  });
});
