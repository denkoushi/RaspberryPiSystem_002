import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { NEW_WEB_CAPTURE_DRAFT, useWebCaptureEditor } from './useWebCaptureEditor';

import type { SignageWebCapture } from '../../../api/client';

const preview = vi.hoisted(() => vi.fn());
vi.mock('../../../api/client', () => ({ previewSignageWebCapture: preview }));
vi.mock('../../../api/hooks', () => ({
  useSignageWebCaptureMutations: () => ({ create: {}, update: {}, remove: {} })
}));

function capture(id: string): SignageWebCapture {
  return {
    ...NEW_WEB_CAPTURE_DRAFT, id, name: id, path: '/admin/' + id, lastCapturedAt: null,
    lastStatus: 'never', lastError: null, lastDurationMs: null, createdAt: '', updatedAt: ''
  };
}

it.each(['success', 'failure'])('ignores a late preview %s after starting another capture', async outcome => {
  const old = Promise.withResolvers<unknown>();
  preview.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ imageDataUrl: 'second' });
  const { result } = renderHook(useWebCaptureEditor);
  act(() => result.current.start(capture('first')));
  act(() => { void result.current.runPreview(); });
  act(() => result.current.start(capture('second')));
  const busyOnStart = result.current.isPreviewing;
  await act(() => result.current.runPreview());
  await act(async () => {
    if (outcome === 'success') old.resolve({ imageDataUrl: 'first' });
    else old.reject(new Error('first'));
  });
  expect(result.current.preview?.imageDataUrl).toBe('second');
  expect(result.current.error).toBeNull();
  expect(busyOnStart).toBe(false);
});

it('keeps the newer capture busy when the previous preview finishes first', async () => {
  const old = Promise.withResolvers<unknown>();
  const latest = Promise.withResolvers<unknown>();
  preview.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
  const { result } = renderHook(useWebCaptureEditor);
  act(() => { void result.current.runPreview(); });
  act(() => result.current.start(null));
  act(() => { void result.current.runPreview(); });
  await act(async () => old.resolve({ imageDataUrl: 'first' }));
  expect(result.current.isPreviewing).toBe(true);
  expect(result.current.preview).toBeNull();
  await act(async () => latest.resolve({ imageDataUrl: 'latest' }));
  expect(result.current.preview?.imageDataUrl).toBe('latest');
});

it('discards the pending shot when the path changes but keeps the preview when renamed', async () => {
  const old = Promise.withResolvers<unknown>();
  preview.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ imageDataUrl: 'new' });
  const { result } = renderHook(useWebCaptureEditor);
  act(() => { void result.current.runPreview(); });
  act(() => result.current.setDraft({ ...result.current.draft, path: '/admin/signage' }));
  await act(async () => old.resolve({ imageDataUrl: 'old' }));
  expect(result.current.preview).toBeNull();
  await act(() => result.current.runPreview());
  act(() => result.current.setDraft({ ...result.current.draft, name: '予定' }));
  expect(result.current.preview?.imageDataUrl).toBe('new');
});

it('drops an obsolete preview error but preserves a save error on a path edit', async () => {
  preview.mockRejectedValueOnce(new Error('old path'));
  const { result } = renderHook(useWebCaptureEditor);
  await act(() => result.current.runPreview());
  expect(result.current.error).toBe('old path');
  act(() => result.current.setDraft({ ...result.current.draft, path: '/admin/new' }));
  expect(result.current.error).toBeNull();
  await act(async () => { await result.current.save(); });
  act(() => result.current.setDraft({ ...result.current.draft, path: '/admin/another' }));
  expect(result.current.error).toBe('名前を入力してください');
});

it.each(['success', 'failure'])('clears a previous save error when starting a preview (%s)', async outcome => {
  const shot = Promise.withResolvers<unknown>();
  preview.mockReturnValueOnce(shot.promise);
  const { result } = renderHook(useWebCaptureEditor);
  await act(async () => { await result.current.save(); });
  expect(result.current.error).toBe('名前を入力してください');
  act(() => { void result.current.runPreview(); });
  const errorWhileCapturing = result.current.error;
  await act(async () => {
    if (outcome === 'success') shot.resolve({ imageDataUrl: 'image' });
    else shot.reject(new Error('試し撮り失敗'));
  });
  expect(result.current.error).toBe(outcome === 'success' ? null : '試し撮り失敗');
  expect(errorWhileCapturing).toBeNull();
});
