import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  addPhotoProcessBadge, changePhotoProcessBadge, confirmDraftPhoto, getPhotoDraft, getPhotoDraftImage,
  listPhotoDraftParts, listPhotoProcessBadges, requestPhotoProcessSuggestions, type DraftPhoto, type PhotoSuggestion, type ProcessBadge,
} from '../../../api/domains/assembly/photo-process-annotations';
import { api } from '../../../api/http';
import { KIOSK_ASSEMBLY_LIBRARY_PATH, KIOSK_ASSEMBLY_PHOTO_PROCESS_DRAFT_PATH } from '../assemblyRoutes';
import { AssemblyProcedureDocumentEditorPage } from '../document-editor/AssemblyProcedureDocumentEditorFeature';

import { PhotoProcessDraftPage } from './PhotoProcessDraftPage';

vi.mock('../../../api/domains/assembly/photo-process-annotations', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../api/domains/assembly/photo-process-annotations')>(),
  addPhotoProcessBadge: vi.fn(), changePhotoProcessBadge: vi.fn(), confirmDraftPhoto: vi.fn(),
  getPhotoDraft: vi.fn(), getPhotoDraftImage: vi.fn(), listPhotoDraftParts: vi.fn(), listPhotoProcessBadges: vi.fn(),
  requestPhotoProcessSuggestions: vi.fn(),
}));

const { editorController } = vi.hoisted(() => ({ editorController: vi.fn() }));
vi.mock('../document-editor/useAssemblyProcedureDocumentEditorController', () => ({
  useAssemblyProcedureDocumentEditorController: editorController,
}));
vi.mock('../document-editor/AssemblyProcedureDocumentEditorScreen', () => ({
  AssemblyProcedureDocumentEditorScreen: () => {
    const { documentId, onNavigateBack } = editorController.mock.lastCall![0];
    return <><h1>要領書 {documentId}</h1><button onClick={onNavigateBack}>一覧へ戻る</button></>;
  },
}));

const partNumber = 'TEST-A';
const shootingTarget = '切削';
const makePhoto = (id: number, shootingTarget: string, step: number): DraftPhoto => ({
  partNumber, shootingTarget, step, rowId: `row-${id}`, publishedVersionId: `version-${id}`,
  assetId: `asset-${id}`, sha256: `hash-${id}`, memo: `メモ${id}`, confirmation: null, suggestion: null,
});
const photos = [
  makePhoto(1, shootingTarget, 1), makePhoto(2, shootingTarget, 2), makePhoto(3, shootingTarget, 3),
  makePhoto(4, shootingTarget, 4), makePhoto(5, shootingTarget, 5),
];
const first: ProcessBadge = {
  id: 'b2', name: '切削', color: '#ffb703', enabled: true,
  fields: [{ id: 'b2-f4', name: '切込み', unit: 'mm', definitionVersion: 1, retired: false }],
};
const second: ProcessBadge = { id: 'b3', name: '研削', color: '#fb8500', enabled: true, fields: [] };
const suggestion: PhotoSuggestion = {
  badgeId: 'b2',
  values: [{ fieldId: 'b2-f4', definitionVersion: 1, value: '0.4', source: 'DRAWING', evidence: '0.4' }],
  text: '切削：切削（切込み 0.4mm）。',
  checks: [
    { fieldId: null, reason: '工程を確認してください' },
    { fieldId: 'b2-f4', reason: '図面の寸法 0.2〜0.3 に合いません' },
  ],
  generator: { model: 'test-model', promptVersion: '1' },
};
const draft = { partNumber, shootingTarget, partName: '試験部品', machineNames: ['試験機'], photos };
const partCandidate = { partNumber, shootingTarget, partName: '試験部品', machineNames: ['ｍ１', 'Ｚ２'] };

function CurrentSearch() {
  return <output aria-label="検索パラメータ">{useLocation().search}</output>;
}

function show(search = '') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[KIOSK_ASSEMBLY_PHOTO_PROCESS_DRAFT_PATH + search]}>
    <CurrentSearch /><Routes>
    <Route path={KIOSK_ASSEMBLY_PHOTO_PROCESS_DRAFT_PATH} element={<PhotoProcessDraftPage />} />
    <Route path={KIOSK_ASSEMBLY_LIBRARY_PATH} element={<h1>要領書の一覧</h1>} />
    <Route path="/kiosk/assembly/procedure-documents/:documentId/edit" element={<AssemblyProcedureDocumentEditorPage />} />
  </Routes></MemoryRouter></QueryClientProvider>);
  return client;
}

async function selectPart(search = false) {
  fireEvent.click(screen.getByRole('button', { name: '品番' }));
  const candidate = await screen.findByRole('button', { name: `試験部品 ${partNumber} M1、Z2 切削` });
  if (search) {
    const fields = within(screen.getByRole('group', { name: '探す項目' }));
    expect(fields.getByRole('button', { name: 'すべて' })).toHaveAttribute('aria-pressed', 'true');
    expect(fields.getAllByRole('button').map((button) => button.textContent)).toEqual(['すべて', '機種名', '品番', '品名']);
    const other = screen.getByRole('button', { name: '— OTHER-1 検査' });
    fireEvent.click(fields.getByRole('button', { name: '機種名' }));
    fireEvent.click(screen.getByRole('button', { name: '英数' }));
    fireEvent.click(screen.getByRole('button', { name: 'Z' }));
    expect(candidate).toBeInTheDocument();
    expect(other).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'クリア' }));
    fireEvent.click(fields.getByRole('button', { name: '品番' }));
    expect(screen.getByRole('button', { name: 'Z' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'S' }));
    expect(other).not.toBeInTheDocument();
  }
  fireEvent.click(candidate);
  return screen.findByRole('region', { name: '下書き 1/2' });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(listPhotoDraftParts).mockResolvedValue({
    parts: [
      partCandidate,
      { partNumber: 'OTHER-1', shootingTarget: '検査', partName: null, machineNames: [] },
    ],
  });
  vi.mocked(getPhotoDraft).mockResolvedValue(draft);
  vi.mocked(listPhotoProcessBadges).mockResolvedValue([first, second]);
  vi.mocked(getPhotoDraftImage).mockResolvedValue(new Blob(['image']));
  vi.mocked(requestPhotoProcessSuggestions).mockResolvedValue(undefined);
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = () => 'blob:photo-process-test';
    static revokeObjectURL = () => undefined;
  });
});

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('photo process draft', () => {
  it('offers both targets for a legacy part URL and loads only the selected target', async () => {
    const grinding = '研削';
    vi.mocked(listPhotoDraftParts).mockResolvedValue({
      parts: [partCandidate, { ...partCandidate, shootingTarget: grinding }],
    });
    vi.mocked(getPhotoDraft).mockImplementation(async (_part, target) => target === grinding
      ? { ...draft, shootingTarget: grinding, photos: [makePhoto(9, grinding, 1)] } : draft);

    const client = show(`?part=${partNumber}&keep=1`);
    const dialog = within(await screen.findByRole('dialog', { name: '品番を探す' }));
    const cuttingRow = dialog.getByRole('button', { name: `試験部品 ${partNumber} M1、Z2 切削` });
    const grindingRow = dialog.getByRole('button', { name: `試験部品 ${partNumber} M1、Z2 研削` });
    expect(within(document.querySelector<HTMLElement>('.photo-process-top')!).getByText('品番')).toBeInTheDocument();
    expect(getPhotoDraft).not.toHaveBeenCalled();
    expect(requestPhotoProcessSuggestions).not.toHaveBeenCalled();
    expect(within(cuttingRow).getByText('切削')).toHaveClass('bg-[#4a3413]', 'text-[#ffd08a]');
    expect(within(grindingRow).getByText('研削')).toHaveClass('bg-[#1f3b5c]', 'text-[#9fd0ff]');

    fireEvent.click(cuttingRow);
    const paper = within(await screen.findByRole('region', { name: '下書き 1/2' }));
    expect(paper.getByText(`${partNumber} 試験部品 切削`)).toBeInTheDocument();
    expect(paper.getByRole('button', { name: '切削 手順1' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '研削 手順1' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: partNumber }));
    fireEvent.click(screen.getByRole('button', { name: `試験部品 ${partNumber} M1、Z2 研削` }));
    expect(await screen.findByRole('button', { name: '研削 手順1' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '切削 手順1' })).not.toBeInTheDocument();
    expect(getPhotoDraft).toHaveBeenLastCalledWith(partNumber, grinding, expect.any(AbortSignal));
    expect(client.getQueryData(['assembly', 'photo-process-draft', partNumber, shootingTarget])).toMatchObject({ shootingTarget });
    expect(screen.getByRole('button', { name: partNumber }).nextElementSibling).toHaveTextContent(grinding);
    const params = new URLSearchParams(screen.getByLabelText('検索パラメータ').textContent ?? '');
    expect(Object.fromEntries(params)).toEqual({ part: partNumber, target: grinding, keep: '1' });
    expect(requestPhotoProcessSuggestions).toHaveBeenCalledExactlyOnceWith(partNumber);
  });

  it('selects the only target for a legacy part URL', async () => {
    show(`?part=${partNumber}`);
    expect(await screen.findByRole('button', { name: '切削 手順1' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '品番を探す' })).not.toBeInTheDocument();
    expect(getPhotoDraft).toHaveBeenCalledWith(partNumber, shootingTarget, expect.any(AbortSignal));
    expect(new URLSearchParams(screen.getByLabelText('検索パラメータ').textContent ?? '').get('target')).toBe(shootingTarget);
  });

  it('opens and confirms a photo when the API canonicalizes the URL target', async () => {
    vi.mocked(getPhotoDraft).mockResolvedValue({ ...draft, photos: [photos[0]] });
    vi.mocked(confirmDraftPhoto).mockResolvedValue({ id: 92, badgeId: second.id, values: [], text: '' });
    show(`?part=${partNumber}&target=${encodeURIComponent('切削工程')}`);
    const editor = within(screen.getByRole('complementary', { name: '写真の確定' }));
    fireEvent.click(await editor.findByRole('button', { name: '研削' }));
    fireEvent.click(editor.getByRole('button', { name: '確定' }));
    expect(await screen.findByLabelText('確定済み')).toBeInTheDocument();
  });

  it('loads metrics when opened and displays weekly values, empty cells and the learning summary', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValueOnce({ data: {
      weeks: [
        { weekStart: '2026-11-30', confirmations: 0, medianElapsedSeconds: null,
          assistedConfirmations: 0, keptRate: null, keptIgnoringTextRate: null },
        { weekStart: '2026-12-07', confirmations: 4, medianElapsedSeconds: 8,
          assistedConfirmations: 2, keptRate: 0.5, keptIgnoringTextRate: 1 },
      ],
      latestSnapshot: {
        date: '2026-12-07', corrections: { badgeEdits: 5, valueEdits: 1, textEdits: 4 }, adopted: false,
        documentEdits: { removedPhotos: 1, editedTexts: 0, addedPhotos: 2 },
      },
    } });
    show();
    expect(get).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '集計' }));
    const dialog = within(await screen.findByRole('dialog', { name: '集計' }));
    const weekly = within(await dialog.findByRole('table', { name: '週次集計' }));
    const cells = (date: string) => within(weekly.getByRole('row', { name: new RegExp(date) }))
      .getAllByRole('cell').map((cell) => cell.textContent);
    expect(cells('2026-11-30')).toEqual(['—', '—', '—', '—', '—']);
    expect(cells('2026-12-07')).toEqual(['4', '8', '2', '50%', '100%']);
    const learning = within(dialog.getByRole('table', { name: '最新の学習集計' }));
    expect(learning.getByRole('row', { name: '例の採否 見送り' })).toBeInTheDocument();
    expect(learning.getByRole('row', { name: '文書に足された写真 2' })).toBeInTheDocument();
    expect(get).toHaveBeenCalledExactlyOnceWith('/assembly/photo-process-annotations/metrics', expect.objectContaining({
      signal: expect.any(AbortSignal),
    }));
    fireEvent.click(dialog.getByRole('button', { name: '閉じる' }));
    expect(screen.queryByRole('dialog', { name: '集計' })).not.toBeInTheDocument();
  });

  it('disables document creation for a part with no confirmations', async () => {
    const post = vi.spyOn(api, 'post');
    show();
    await selectPart();
    const create = screen.getByRole('button', { name: '要領書の下書きを作る' });
    expect(create).toBeDisabled();
    fireEvent.click(create);
    expect(post).not.toHaveBeenCalled();
  });

  it('opens the created document in the editor and returns to the procedure list', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValueOnce({ data: { documentId: 'new-draft' } });
    const confirmed = { ...photos[0], confirmation: { id: 9, badgeId: first.id, text: '削る', values: [] } };
    vi.mocked(getPhotoDraft).mockResolvedValue({
      ...draft, photos: [confirmed, ...photos.slice(1)],
    });
    show();
    await selectPart();
    const create = screen.getByRole('button', { name: '要領書の下書きを作る' });
    expect(create).toBeEnabled();
    fireEvent.click(create);
    expect(await screen.findByRole('heading', { name: '要領書 new-draft' })).toBeInTheDocument();
    expect(post).toHaveBeenCalledExactlyOnceWith(`/assembly/photo-process-annotations/parts/${partNumber}/procedure-draft`, { shootingTarget });
    fireEvent.click(screen.getByRole('button', { name: '一覧へ戻る' }));
    expect(await screen.findByRole('heading', { name: '要領書の一覧' })).toBeInTheDocument();
  });
  it('searches and selects a part, shows four step-ordered photos per sheet, and advances when confirmed', async () => {
    vi.mocked(confirmDraftPhoto).mockImplementation(async (input) => {
      const saved = { id: 90, badgeId: input.badgeId, values: input.values, text: input.text };
      vi.mocked(getPhotoDraft).mockResolvedValue({ ...draft, photos: [{ ...photos[0], confirmation: saved }, ...photos.slice(1)] });
      return saved;
    });
    show();
    const page = await selectPart(true);
    expect(screen.queryByRole('group', { name: '探す項目' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: partNumber }));
    fireEvent.click(screen.getByRole('button', { name: 'やめる' }));
    expect(screen.getByRole('button', { name: partNumber })).toBeInTheDocument();
    expect(listPhotoDraftParts).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal));
    expect(screen.getAllByText('試験機')).toHaveLength(3);
    expect(within(page).getAllByRole('button').map((row) => row.getAttribute('aria-label')))
      .toEqual(['切削 手順1', '切削 手順2', '切削 手順3', '切削 手順4']);
    const nextPage = screen.getByRole('region', { name: '下書き 2/2' });
    expect(within(nextPage).getByRole('button', { name: '切削 手順5' })).toBeInTheDocument();
    expect(within(nextPage).getAllByRole('button')).toHaveLength(1);
    expect(screen.getByLabelText('確定数')).toHaveTextContent('0 / 5');

    fireEvent.click(within(page).getByRole('button', { name: '切削 手順1' }));
    const editor = within(screen.getByRole('complementary', { name: '写真の確定' }));
    expect(await editor.findByText(/切削・手順1.*メモ1/)).toBeInTheDocument();
    expect(editor.getByRole('button', { name: '確定' })).toBeDisabled();
    fireEvent.click(editor.getByRole('button', { name: '切削' }));
    expect(editor.getByLabelText('文章')).toHaveValue('メモ1');
    fireEvent.change(editor.getByLabelText('切込み'), { target: { value: '0.25' } });
    fireEvent.change(editor.getByLabelText('切込みの出どころ'), { target: { value: 'MEASURED' } });
    fireEvent.change(editor.getByLabelText('文章'), { target: { value: '切込み0.25mmで加工する。' } });
    fireEvent.click(editor.getByRole('button', { name: '確定' }));
    expect(await editor.findByText(/切削・手順2.*メモ2/)).toBeInTheDocument();
    expect(screen.getByLabelText('確定数')).toHaveTextContent('1 / 5');
    expect(confirmDraftPhoto).toHaveBeenCalledOnce();
    expect(requestPhotoProcessSuggestions).toHaveBeenCalledExactlyOnceWith(partNumber);
    expect(vi.mocked(confirmDraftPhoto).mock.calls[0][0]).not.toHaveProperty('aiSuggestion');
    expect(vi.mocked(confirmDraftPhoto).mock.calls[0][0]).toMatchObject({
      photo: photos[0], elapsedSeconds: expect.any(Number), badgeId: 'b2', text: '切込み0.25mmで加工する。',
      values: [{ fieldId: 'b2-f4', definitionVersion: 1, value: '0.25', source: 'MEASURED' }],
    });

    fireEvent.click(within(page).getByRole('button', { name: '切削 手順1' }));
    expect(await editor.findByLabelText('切込み')).toHaveValue('0.25');
    expect(editor.getByLabelText('切込みの出どころ')).toHaveValue('MEASURED');
    expect(editor.getByLabelText('文章')).toHaveValue('切込み0.25mmで加工する。');
  });

  it('clears the edited field warning, highlights AI text until edit, and saves the original suggestion', async () => {
    vi.mocked(getPhotoDraft).mockResolvedValue({
      ...draft, machineNames: [],
      photos: [{ ...photos[0], suggestion }, ...photos.slice(1)],
    });
    vi.mocked(requestPhotoProcessSuggestions).mockRejectedValue(new Error('generation unavailable'));
    vi.mocked(confirmDraftPhoto).mockImplementation(async (input) => ({
      id: 91, badgeId: input.badgeId, values: input.values, text: input.text,
    }));
    show();
    await selectPart();

    const editor = within(screen.getByRole('complementary', { name: '写真の確定' }));
    const input = await editor.findByLabelText('切込み');
    expect(editor.getByRole('button', { name: '切削' })).toHaveAttribute('aria-pressed', 'true');
    expect(input).toHaveValue('0.4');
    expect(input).toHaveClass('!bg-amber-400');
    expect(editor.getByLabelText('切込みの出どころ')).toHaveValue('DRAWING');
    const text = editor.getByLabelText('文章');
    expect(text).toHaveValue(suggestion.text);
    expect(text).toHaveClass('!bg-amber-400', '!text-slate-950');
    expect(editor.getByText('工程を確認してください')).toHaveClass('text-red-400');
    const warning = editor.getByText('図面の寸法 0.2〜0.3 に合いません');
    expect(warning.parentElement).toHaveClass('text-red-400');
    expect(input).toHaveAccessibleDescription(warning.textContent);

    fireEvent.change(input, { target: { value: '0.25' } });
    expect(input).not.toHaveClass('!bg-amber-400');
    expect(warning).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-describedby');
    expect(editor.getByText('工程を確認してください')).toBeInTheDocument();
    expect(text).toHaveClass('!bg-amber-400');
    fireEvent.change(text, { target: { value: '手直しした文章。' } });
    expect(text).not.toHaveClass('!bg-amber-400');
    fireEvent.click(editor.getByRole('button', { name: '確定' }));
    await waitFor(() => expect(confirmDraftPhoto).toHaveBeenCalledOnce());
    const saved = vi.mocked(confirmDraftPhoto).mock.calls[0][0];
    expect(saved.text).toBe('手直しした文章。');
    expect(saved.values).toEqual([{ fieldId: 'b2-f4', definitionVersion: 1, value: '0.25', source: 'DRAWING' }]);
    expect(saved.aiSuggestion).toEqual({
      badgeId: suggestion.badgeId, text: suggestion.text, generator: suggestion.generator,
      values: [{ fieldId: 'b2-f4', definitionVersion: 1, value: '0.4', source: 'DRAWING' }],
    });
    expect(requestPhotoProcessSuggestions).toHaveBeenCalledExactlyOnceWith(partNumber);
  });

  it('clears every warning when the operator reselects the badge', async () => {
    vi.mocked(getPhotoDraft).mockResolvedValue({ ...draft, photos: [{ ...photos[0], suggestion }, ...photos.slice(1)] });
    show();
    await selectPart();
    const editor = within(screen.getByRole('complementary', { name: '写真の確定' }));
    const input = await editor.findByLabelText('切込み');
    expect(editor.getByText('工程を確認してください')).toBeInTheDocument();
    expect(input).toHaveAccessibleDescription('図面の寸法 0.2〜0.3 に合いません');

    fireEvent.click(editor.getByRole('button', { name: '切削' }));
    expect(editor.queryByText('工程を確認してください')).not.toBeInTheDocument();
    expect(editor.queryByText('図面の寸法 0.2〜0.3 に合いません')).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-describedby');
  });

  it('handles a stored empty suggestion as no suggestion', async () => {
    const empty = { badgeId: null, values: [], text: '', checks: [], generator: suggestion.generator };
    vi.mocked(getPhotoDraft).mockResolvedValue({ ...draft, photos: [{ ...photos[0], suggestion: empty }, ...photos.slice(1)] });
    vi.mocked(confirmDraftPhoto).mockResolvedValue({ id: 92, badgeId: 'b2', values: [], text: '' });
    show();
    await selectPart();
    const editor = within(screen.getByRole('complementary', { name: '写真の確定' }));
    const badge = await editor.findByRole('button', { name: '切削' });
    expect(badge).toHaveAttribute('aria-pressed', 'false');
    expect(editor.getByRole('button', { name: '確定' })).toBeDisabled();
    fireEvent.click(badge);
    expect(editor.getByLabelText('切込み')).toHaveValue('');
    expect(editor.getByLabelText('文章')).not.toHaveClass('!bg-amber-400');
    fireEvent.click(editor.getByRole('button', { name: '確定' }));
    await waitFor(() => expect(confirmDraftPhoto).toHaveBeenCalledOnce());
    expect(vi.mocked(confirmDraftPhoto).mock.calls[0][0]).not.toHaveProperty('aiSuggestion');
    expect(vi.mocked(confirmDraftPhoto).mock.calls[0][0]).toMatchObject({ text: 'メモ1' });
  });

  it('refetches on photo open and keeps in-progress edits when a newer suggestion arrives', async () => {
    const client = show();
    const page = await selectPart();
    const editor = within(screen.getByRole('complementary', { name: '写真の確定' }));
    await editor.findByText(/切削・手順1.*メモ1/);
    expect(getPhotoDraft).toHaveBeenCalledTimes(2);

    vi.mocked(getPhotoDraft).mockResolvedValueOnce({
      ...draft, photos: [photos[0], { ...photos[1], suggestion }, ...photos.slice(2)],
    });
    fireEvent.click(within(page).getByRole('button', { name: '切削 手順2' }));
    const input = await editor.findByLabelText('切込み');
    expect(getPhotoDraft).toHaveBeenCalledTimes(3);
    expect(getPhotoDraft).toHaveBeenLastCalledWith(partNumber, shootingTarget, expect.any(AbortSignal));
    expect(input).toHaveValue('0.4');
    fireEvent.change(input, { target: { value: '0.25' } });
    fireEvent.change(editor.getByLabelText('文章'), { target: { value: '入力中' } });

    vi.mocked(getPhotoDraft).mockResolvedValueOnce({
      ...draft,
      photos: [photos[0], { ...photos[1], suggestion: { ...suggestion, text: '新しい案。' } }, ...photos.slice(2)],
    });
    await act(() => client.invalidateQueries({ queryKey: ['assembly', 'photo-process-draft', partNumber, shootingTarget] }));
    expect(getPhotoDraft).toHaveBeenCalledTimes(4);
    expect(editor.getByLabelText('切込み')).toHaveValue('0.25');
    expect(editor.getByLabelText('文章')).toHaveValue('入力中');
  });

  it('retains the open form and count when confirmation fails', async () => {
    vi.mocked(confirmDraftPhoto).mockRejectedValue(new Error('写真を保存できませんでした'));
    show();
    const page = await selectPart();
    fireEvent.click(within(page).getByRole('button', { name: '切削 手順1' }));
    const editor = within(screen.getByRole('complementary', { name: '写真の確定' }));
    fireEvent.click(await editor.findByRole('button', { name: '研削' }));
    fireEvent.change(editor.getByLabelText('文章'), { target: { value: '入力中' } });
    fireEvent.click(editor.getByRole('button', { name: '確定' }));
    expect(await editor.findByRole('alert')).toHaveTextContent('写真を保存できませんでした');
    expect(editor.getByLabelText('文章')).toHaveValue('入力中');
    expect(screen.getByLabelText('確定数')).toHaveTextContent('0 / 5');
  });

  it('edits name, color, enabled state, display order and adds a badge in the candidate dialog', async () => {
    let badges = [first, second];
    vi.mocked(changePhotoProcessBadge).mockImplementation(async (id, { move, ...patch }) => {
      badges = badges.map((badge) => badge.id === id ? { ...badge, ...patch } : badge);
      if (move) badges = [...badges].reverse();
      return badges;
    });
    vi.mocked(addPhotoProcessBadge).mockResolvedValue({ ...second, id: 'new', name: '新しいバッジ' });
    show();
    const open = screen.getByRole('button', { name: 'バッジ候補' });
    await waitFor(() => expect(open).toBeEnabled());
    fireEvent.click(open);
    const dialog = within(screen.getByRole('dialog', { name: 'バッジ候補' }));
    const name = dialog.getByLabelText('名前');
    fireEvent.change(name, { target: { value: '粗切削' } });
    fireEvent.blur(name);
    expect(await dialog.findByRole('button', { name: '粗切削' })).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: '色 #90be6d' }));
    await waitFor(() => expect(dialog.getByRole('button', { name: '色 #90be6d' })).toHaveAttribute('aria-pressed', 'true'));
    fireEvent.click(dialog.getByRole('button', { name: '使う' }));
    expect(await dialog.findByRole('button', { name: '使わない' })).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: '下へ' }));
    await waitFor(() => expect(dialog.getByRole('button', { name: '下へ' })).toBeDisabled());
    expect(changePhotoProcessBadge.mock.calls).toEqual([
      ['b2', { name: '粗切削' }], ['b2', { color: '#90be6d' }], ['b2', { enabled: false }], ['b2', { move: 'down' }],
    ]);
    expect(dialog.getByRole('button', { name: '上へ' })).toBeEnabled();
    fireEvent.click(dialog.getByRole('button', { name: '追加' }));
    expect(await dialog.findByRole('button', { name: '新しいバッジ' })).toHaveAttribute('aria-current', 'true');
    expect(addPhotoProcessBadge).toHaveBeenCalledOnce();
    fireEvent.click(dialog.getByRole('button', { name: '閉じる' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows machine names half-width and once each in the header and on the paper', async () => {
    vi.mocked(getPhotoDraft).mockResolvedValue({ ...draft, machineNames: ['ｔｍ－２０ａ', 'TM-20A', 'ＫＸ５０'] });
    show();
    const paper = await selectPart();

    const header = within(document.querySelector<HTMLElement>('.photo-process-top')!);
    expect(header.getByText('TM-20A')).toBeInTheDocument();
    expect(header.getByText('KX50')).toBeInTheDocument();
    expect(header.queryByText('ｔｍ－２０ａ')).not.toBeInTheDocument();
    expect(within(paper).getByText('TM-20A・KX50')).toBeInTheDocument();
  });
});
