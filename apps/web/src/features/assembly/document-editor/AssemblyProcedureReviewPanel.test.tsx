import { createHash } from 'node:crypto';

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../../../api/http';

import { createOverlayForRange } from './assemblyDocumentEditorDraft';
import { AssemblyProcedureDocumentEditorProvider } from './AssemblyProcedureDocumentEditorContext';
import { AssemblyProcedureDocumentEditorScreen } from './AssemblyProcedureDocumentEditorScreen';
import { useAssemblyProcedureDocumentEditorController } from './useAssemblyProcedureDocumentEditorController';

import type { AssemblyProcedureTextOverlayElement, ProcedureDocumentReviewItem } from '@raspi-system/shared-types';

const mocks = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(), feedback: vi.fn(), mine: true }));
vi.mock('../../../api/client', async importOriginal => ({
  ...await importOriginal<typeof import('../../../api/client')>(),
  getAssemblyProcedureDocument: mocks.load, createAssemblyProcedureDocumentRevision: mocks.load,
  saveAssemblyProcedureDocumentOverlays: mocks.save,
  countProcedureMaterials: async () => 0, listProcedureMaterials: async () => [], listProcedureWorkInstructionCandidates: async () => ({ items: [] })
}));
vi.mock('../../../api/hooks/assembly-procedure-documents', () => ({
  useAssemblyProcedureDocumentFeedback: () => ({ data: { feedback: mocks.feedback() } }),
  useSetAssemblyProcedureDocumentFeedbackRating: () => ({}),
  useSetAssemblyProcedureDocumentFeedbackTarget: () => ({})
}));
vi.mock('./useAssemblyProcedureDocumentEditLease', () => ({
  useAssemblyProcedureDocumentEditLease: () => ({ mine: mocks.mine, holderToken: 'lease', handleError: () => false })
}));
vi.mock('./useProcedurePhotoBadges', async importOriginal => ({
  ...await importOriginal<typeof import('./useProcedurePhotoBadges')>(), useProcedurePhotoBadges: () => ({ photoLinksEnabled: true })
}));
vi.mock('../../../api/hooks/local-llm', () => ({ useLocalLlmAvailability: () => ({ unavailable: false }) }));
vi.mock('../AssemblyProcedureCanvas', () => ({ AssemblyProcedureCanvas: ({ overlay }: { overlay: ReactNode }) => <div>{overlay}</div> }));
vi.mock('../KioskDocumentPageImage', async importOriginal => ({
  ...await importOriginal<typeof import('../KioskDocumentPageImage')>(), KioskDocumentPageImage: () => null
}));
vi.mock('./AssemblyProcedureDocumentEditorInspector', () => ({ AssemblyProcedureDocumentEditorInspector: () => null }));

const original = '作業者Aがみる\n準備する\n記録';
const field = { ...createOverlayForRange('TEXT', 0, { xRatio: 0, yRatio: 0, widthRatio: 1, heightRatio: 1 }), id: 'field', text: original };
const documentWith = (overlays: AssemblyProcedureTextOverlayElement[], editVersion = 1) => ({
  id: 'doc', imageRelativePath: '/page.png', name: '手順書', status: 'draft', isActive: true, isRevisionHead: true, editVersion,
  updatedAt: '2026-12-18T00:00:00Z', pages: [{ pageIndex: 0, imageRelativePath: '/page.png', overlays }]
});
const base = {
  pageIndex: 0, elementId: 'field', elementTextHash: createHash('sha256').update(original).digest('hex'),
  before: null, after: null, options: null, outcome: null, outcomeText: null
};
const items: ProcedureDocumentReviewItem[] = [
  { ...base, kind: 'REWRITE', id: 'rewrite', anchor: 'みる', before: 'みる', after: '見る', note: '漢字にする' },
  { ...base, kind: 'ADD', id: 'add', anchor: '準備', after: '［要記入］', note: '手順を補う' },
  { ...base, kind: 'DECIDE', id: 'decide', anchor: '記録', options: ['先に記録', '後で記録'], note: '順序を決める' },
  { ...base, kind: 'QUESTION', id: 'question', anchor: '作業者A', note: '担当は固定？' }
];
const data = { review: { id: 'review', pageIndex: 0, elementId: null, editVersion: 1, scope: 'PAGE', createdAt: '2026-12-18T00:00:00Z', items } };
let editor: ReturnType<typeof useAssemblyProcedureDocumentEditorController>;
function Editor() {
  editor = useAssemblyProcedureDocumentEditorController({ documentId: 'doc', onNavigateBack: vi.fn(), onNavigateAfterPublish: vi.fn() });
  return <AssemblyProcedureDocumentEditorProvider value={editor}>
    <AssemblyProcedureDocumentEditorScreen onNavigateToDocument={vi.fn()} />
  </AssemblyProcedureDocumentEditorProvider>;
}

const button = (name: string) => screen.getByRole('button', { name });
const card = (note: string) => within(screen.getByText(note).closest('article')!);
const click = async (node: HTMLElement) => { await act(async () => { fireEvent.click(node); }); };
const text = () => (editor.elements[0] as AssemblyProcedureTextOverlayElement).text;
async function open() {
  const view = render(<MemoryRouter><Editor /></MemoryRouter>);
  await click(await screen.findByRole('button', { name: '添削' }));
  await screen.findByText('漢字にする');
  return view;
}

beforeEach(() => {
  localStorage.clear();
  mocks.mine = true;
  mocks.load.mockResolvedValue(documentWith([field]));
  mocks.feedback.mockReturnValue(null);
  mocks.save.mockImplementation(async ({ elements }) => documentWith(elements, 2));
  vi.spyOn(api, 'get').mockResolvedValue({ data });
  vi.spyOn(api, 'post').mockResolvedValue({ data });
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

describe('procedure review in the document editor', () => {
  it('keeps the original feedback controls when disabled', async () => {
    vi.mocked(api.get).mockRejectedValue({ response: { status: 404 } });
    mocks.feedback.mockReturnValue({ id: 'feedback', revisionNumber: 1, createdAt: data.review.createdAt,
      questions: ['確認した？'], missing: [], unclear: [], ideas: [], ratings: [] });
    render(<MemoryRouter><Editor /></MemoryRouter>);
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    await click(button('読んだ感想'));
    expect(screen.getByText('確認した？')).toBeVisible();
    expect(screen.queryByRole('button', { name: '添削' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(button('文字を大きく')).toBeEnabled();
  });

  it('keeps the review hidden without an error when the initial probe fails', async () => {
    vi.mocked(api.get).mockRejectedValueOnce({ response: { status: 502 } });
    render(<MemoryRouter><Editor /></MemoryRouter>);
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: '添削' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('switches between review and nightly feedback with the same font controls', async () => {
    mocks.feedback.mockReturnValue({ id: 'feedback', revisionNumber: 1, createdAt: data.review.createdAt,
      questions: ['確認した？'], missing: [], unclear: [], ideas: [], ratings: [] });
    await open();
    await click(button('文字を大きく'));
    await click(button('読んだ感想'));
    expect(screen.queryByText('漢字にする')).toBeNull();
    expect(screen.getByText('確認した？')).toBeVisible();
    expect(document.querySelector('[data-feedback-body]')).toHaveStyle({ fontSize: '16px' });
    await click(button('添削'));
    expect(screen.getByText('漢字にする')).toBeVisible();
  });

  it('opens without feedback and highlights the quoted substring', async () => {
    await open();
    expect(button('読んだ感想')).toBeDisabled();
    expect(button('このページを添削')).toBeEnabled();
    await click(button('「みる」'));
    expect(window.getSelection()?.toString()).toBe('みる');
    await click(button('文字を大きく'));
    expect(screen.getByText('漢字にする').closest('article')?.parentElement).toHaveStyle({ fontSize: '16px' });
  });

  it.each([
    ['漢字にする', '採用', original.replace('みる', '見る'), 'ACCEPTED'],
    ['手順を補う', '採用', original.replace('する', 'する\n［要記入］'), 'ACCEPTED'],
    ['順序を決める', '先に記録', original + '\n→決定: 先に記録', 'DECIDED']
  ])('applies %s and clears its outcome on editor undo', async (note, label, expected, outcome) => {
    await open();
    await click(card(note).getByRole('button', { name: label }));
    expect(text()).toBe(expected);
    expect(api.post).toHaveBeenCalledWith(expect.stringMatching(/\/items\/.*\/outcome$/),
      { ...(outcome === 'DECIDED' ? { outcome, outcomeText: label } : { outcome }), beforeTextHash: createHash('sha256').update(original).digest('hex') },
      { headers: { 'x-procedure-edit-token': 'lease' } });
    await click(button('元に戻す'));
    expect(text()).toBe(original);
    expect(button('元に戻す')).toBeDisabled();
    expect(card(note).queryByText('取り消す')).toBeNull();
    expect(card(note).getByRole('button', { name: label })).toBeEnabled();
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(api.post).toHaveBeenLastCalledWith(expect.any(String), { outcome: null }, expect.anything());
  });

  it('retries only the failed outcome without inserting another line', async () => {
    await open();
    vi.mocked(api.post).mockRejectedValueOnce(new Error('offline'));
    await click(card('手順を補う').getByText('採用'));
    const expected = original.replace('する', 'する\n［要記入］');
    expect(text()).toBe(expected);
    await click(button('記録を再送'));
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.post).mock.calls[1]).toEqual(vi.mocked(api.post).mock.calls[0]);
    expect(text()).toBe(expected);
    expect(button('取り消す')).toBeEnabled();
    await click(button('元に戻す'));
    expect(text()).toBe(original);
  });

  it('restores only unchanged text on card cancellation', async () => {
    await open();
    await click(card('漢字にする').getByText('採用'));
    await click(button('取り消す'));
    expect(text()).toBe(original);
    await click(card('漢字にする').getByText('採用'));
    const edited = text() + 'する';
    act(() => editor.updateElement({ ...field, text: edited }));
    await click(button('取り消す'));
    expect(text()).toBe(edited);
    expect(api.post).toHaveBeenLastCalledWith(expect.stringContaining('/rewrite/'), { outcome: null }, expect.anything());
  });

  it('keeps the addition and removes only the cancelled custom decision', async () => {
    await open();
    await click(card('手順を補う').getByText('採用'));
    fireEvent.change(screen.getByLabelText('自由記入'), { target: { value: '先に行う' } });
    await click(button('決定'));
    await click(card('手順を補う').getByText('取り消す'));
    expect(card('手順を補う').getByText('採用')).toBeDisabled();
    await click(card('漢字にする').getByText('採用'));
    await click(card('順序を決める').getByText('取り消す'));
    expect(button('決定')).toBeEnabled();
    expect(button('先に記録')).toBeEnabled();
    expect(text()).toBe('作業者Aが見る\n準備する\n［要記入］\n記録');
  });

  it('replaces a cancelled decision without reverting a later rewrite', async () => {
    await open();
    await click(button('先に記録'));
    await click(card('漢字にする').getByText('採用'));
    await click(card('順序を決める').getByText('取り消す'));
    expect(text()).toBe(original.replace('みる', '見る'));
    await click(button('後で記録'));
    expect(text()).toBe(original.replace('みる', '見る') + '\n→決定: 後で記録');
  });

  it('keeps ambiguous decision lines and prevents another decision', async () => {
    await open();
    await click(button('先に記録'));
    const duplicate = text() + '\n→決定: 先に記録';
    act(() => editor.updateElement({ ...field, text: duplicate }));
    await click(button('取り消す'));
    expect(text()).toBe(duplicate);
    expect(screen.queryByRole('button', { name: '後で記録' })).toBeNull();
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('disables only options that cannot be recorded', async () => {
    const valid = 'あ'.repeat(500);
    const invalid = valid + 'い';
    vi.mocked(api.get).mockResolvedValue({ data: { review: { ...data.review,
      items: [items[0], { ...items[2], options: [valid, invalid] }] } } });
    await open();
    expect(button(valid)).toBeEnabled();
    expect(button(invalid)).toBeDisabled();
    await click(button(invalid));
    expect(text()).toBe(original);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('blocks a still unique quote on a rewritten line but allows other lines', async () => {
    const sameLine = { ...items[1], anchor: '作業者A' };
    vi.mocked(api.get).mockResolvedValue({ data: { review: { ...data.review, items: [items[0], sameLine, items[2]] } } });
    await open();
    await click(card('漢字にする').getByText('採用'));
    expect(card('手順を補う').getByText('採用')).toBeDisabled();
    expect(button('先に記録')).toBeEnabled();
  });

  it('allows a second item only while the text still matches a local adoption', async () => {
    await open();
    await click(card('漢字にする').getByText('採用'));
    await click(card('手順を補う').getByText('採用'));
    expect(text()).toBe('作業者Aが見る\n準備する\n［要記入］\n記録');
    expect(screen.getByText('［要記入］1')).toBeVisible();
    act(() => editor.updateElement({ ...field, text: text() + '変更' }));
    expect(button('先に記録')).toBeDisabled();
  });

  it('keeps an adoption through later edits and clears it when the field returns to the text before it', async () => {
    const before = 'みる\n見る';
    mocks.load.mockResolvedValue(documentWith([{ ...field, text: before }]));
    vi.mocked(api.get).mockResolvedValue({ data: { review: { ...data.review,
      items: [{ ...items[0], elementTextHash: createHash('sha256').update(before).digest('hex') }] } } });
    await open();
    await click(card('漢字にする').getByText('採用'));
    expect(text()).toBe('見る\n見る');
    await act(async () => { editor.updateElement({ ...field, text: '確認する\n見る' }); });
    expect(api.post).toHaveBeenCalledTimes(1);
    await act(async () => { editor.updateElement({ ...field, text: before }); });
    expect(api.post).toHaveBeenLastCalledWith(expect.stringContaining('/rewrite/'), { outcome: null }, expect.anything());
  });

  it('clears a saved adoption when the reloaded field is back to the text before it', async () => {
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    vi.mocked(api.get).mockResolvedValue({ data: { review: { ...data.review, items: [{ ...items[0],
      elementTextHash: hash('しめる\n' + original), outcome: 'ACCEPTED', outcomeBeforeTextHash: hash(original) }] } } });
    await open();
    expect(api.post).toHaveBeenLastCalledWith(expect.stringContaining('/rewrite/'), { outcome: null }, expect.anything());
  });

  it('keeps the adoption when Escape discards a temporary deletion', async () => {
    await open();
    await click(card('漢字にする').getByText('採用'));
    act(() => editor.onInlineDraftChange({ ...field, text: '' }));
    expect(button('取り消す')).toBeEnabled();
    act(() => editor.onInlineDraftChange(null));
    expect(text()).toBe(original.replace('みる', '見る'));
    expect(button('取り消す')).toBeEnabled();
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('rejects stale text even during an uncommitted inline edit', async () => {
    await open();
    act(() => editor.onInlineDraftChange({ ...field, text: original + ' ' }));
    expect(card('漢字にする').getByText('採用不可')).toBeVisible();
    expect(card('漢字にする').getByText('採用')).toBeDisabled();
    expect(button('先に記録')).toBeDisabled();
    expect(button('保留')).toBeEnabled();
  });

  it('supports custom decisions, holding and rating without extra edits', async () => {
    await open();
    await click(button('保留'));
    expect(api.post).toHaveBeenCalledWith(expect.stringContaining('/decide/'), { outcome: 'HELD' }, expect.anything());
    await click(button('取り消す'));
    await click(button('役に立った'));
    await click(card('手順を補う').getByText('外れ'));
    expect(button('元に戻す')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('自由記入'), { target: { value: '作業者Aに任せる' } });
    await click(button('決定'));
    expect(text()).toBe(original + '\n→決定: 作業者Aに任せる');
    expect(api.post).toHaveBeenLastCalledWith(expect.stringContaining('/decide/'),
      { outcome: 'DECIDED', outcomeText: '作業者Aに任せる', beforeTextHash: createHash('sha256').update(original).digest('hex') }, expect.anything());
  });

  it('waits for normal save and sends the returned version with the selected field and long timeout', async () => {
    await open();
    act(() => { editor.setSelectedOverlayId(field.id); editor.updateElement({ ...field, text: '変更' }); });
    const saved = Promise.withResolvers<ReturnType<typeof documentWith>>();
    mocks.save.mockReturnValueOnce(saved.promise);
    await click(button('この欄を添削'));
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ expectedEditVersion: 1 }));
    expect(api.post).not.toHaveBeenCalled();
    await act(async () => saved.resolve(documentWith([{ ...field, text: '変更' }], 2)));
    expect(api.post).toHaveBeenCalledWith('/assembly/procedure-documents/doc/review',
      { pageIndex: 0, elementId: 'field', expectedEditVersion: 2 },
      expect.objectContaining({ headers: { 'x-procedure-edit-token': 'lease' }, timeout: 210_000 }));
  });

  it('does not request review after save failure', async () => {
    await open();
    mocks.save.mockRejectedValueOnce(new Error('保存失敗'));
    act(() => editor.updateElement({ ...field, text: '変更' }));
    await click(button('このページを添削'));
    expect(screen.getByRole('alert')).toHaveTextContent('保存失敗');
    expect(api.post).not.toHaveBeenCalled();
  });

  it('disables edits without a lease', async () => {
    mocks.mine = false;
    await open();
    expect(button('このページを添削')).toBeDisabled();
    expect(button('役に立った')).toBeDisabled();
  });

  it.each([[429, 'ほかの添削を作っています'], [409, '版が変わりました'], [400, '範囲が長すぎます'], [502, '添削に失敗しました'], [504, '添削に失敗しました']])('reports %i', async (status, message) => {
    await open();
    vi.mocked(api.post).mockRejectedValueOnce({ response: { status, data: { message: '範囲が長すぎます' } } });
    await click(button('このページを添削'));
    expect(screen.getByRole('alert')).toHaveTextContent(message);
  });

  it('finishes generation and fetches the current page after navigation', async () => {
    const doc = documentWith([field]);
    doc.pages.push({ pageIndex: 1, imageRelativePath: '/second.png', overlays: [] });
    mocks.load.mockResolvedValue(doc);
    await open();
    const pending = Promise.withResolvers<{ data: typeof data }>();
    vi.mocked(api.post).mockReturnValueOnce(pending.promise as ReturnType<typeof api.post>);
    vi.mocked(api.get).mockResolvedValue({ data: { review: { ...data.review, id: 'second', pageIndex: 1,
      items: [{ ...items[3], id: 'second-question', pageIndex: 1, note: '次の質問' }] } } });
    await click(button('このページを添削'));
    act(() => editor.setSelectedPageIndex(1));
    expect(vi.mocked(api.post).mock.calls[0][2]?.signal?.aborted).toBe(false);
    await act(async () => pending.resolve({ data }));
    expect(await screen.findByText('次の質問')).toBeVisible();
    expect(screen.queryByText('担当は固定？')).toBeNull();
    expect(screen.queryByText('保留')).toBeNull();
    expect(api.get).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({
      params: expect.objectContaining({ pageIndex: 1 })
    }));
  });

  it('keeps the list and receives the generated review across selection changes', async () => {
    await open();
    const pending = Promise.withResolvers<{ data: typeof data }>();
    vi.mocked(api.post).mockReturnValueOnce(pending.promise as ReturnType<typeof api.post>);
    const reads = vi.mocked(api.get).mock.calls.length;
    await click(button('このページを添削'));
    act(() => editor.setSelectedOverlayId(field.id));
    expect(vi.mocked(api.post).mock.calls[0][2]?.signal?.aborted).toBe(false);
    expect(screen.getByText('漢字にする')).toBeVisible();
    expect(button('この欄を添削')).toBeDisabled();
    await act(async () => pending.resolve({ data: { review: {
      ...data.review, id: 'new', items: [{ ...items[0], note: '新しい添削' }]
    } } }));
    expect(screen.getByText('新しい添削')).toBeVisible();
    expect(vi.mocked(api.get).mock.calls).toHaveLength(reads);
  });

  it.each(['close', 'leave'])('aborts on %s', async reason => {
    const view = await open();
    vi.mocked(api.post).mockReturnValueOnce(new Promise(() => {}));
    await click(button('このページを添削'));
    const signal = vi.mocked(api.post).mock.calls[0][2]?.signal;
    expect(signal?.aborted).toBe(false);
    if (reason === 'close') await click(button('添削'));
    else view.unmount();
    expect(signal?.aborted).toBe(true);
  });
});
