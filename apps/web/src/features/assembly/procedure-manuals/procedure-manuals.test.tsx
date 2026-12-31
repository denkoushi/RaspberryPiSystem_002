import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError } from 'axios';
import { useEffect, type ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getAssemblyProcedureSpeechToTextAvailability, transcribeAssemblyProcedureDictation } from '../../../api/domains/assembly';
import { api } from '../../../api/http';
import { mockVoiceRecording } from '../../voice/voiceRecording.test-support';

import { clearManualLists } from './procedure-manual-list-cache';
import { ProcedureManualAssignmentDialog } from './ProcedureManualAssignmentDialog';
import { ProcedureManualBlankDialog } from './ProcedureManualBlankDialog';
import { ProcedureManualBrowser } from './ProcedureManualBrowser';
import { ProcedureManualFilterPane } from './ProcedureManualFilterPane';
import { ProcedureManualPageRail } from './ProcedureManualPageRail';

import type { AssemblyProcedureDocumentDto, AssemblyProcedureSequencePageDto, ProcedureManualDetailDto, ProcedureManualOverviewItemDto, ProcedureManualProcessDto } from '../types';

const mocks = vi.hoisted(() => ({
  overview: vi.fn(), allOverview: vi.fn(), models: vi.fn(), processes: vi.fn(), detail: vi.fn(), documents: vi.fn(), pdfs: vi.fn(), save: vi.fn(), history: vi.fn(), blank: vi.fn(), partCandidates: vi.fn(), machineCandidates: vi.fn(),
  config: vi.fn(), revision: vi.fn(), nfc: vi.fn(), operator: vi.fn()
}));
vi.mock('../../../api/hooks/kiosk', () => ({ useKioskConfig: mocks.config }));
vi.mock('../../kiosk/inventory/setup/useArmedNfcRead', () => ({ useArmedNfcRead: mocks.nfc }));
vi.mock('../../../api/domains/assembly', () => ({ getAssemblyProcedureSpeechToTextAvailability: vi.fn(), transcribeAssemblyProcedureDictation: vi.fn() }));
vi.mock('../../../api/client', () => ({
  createBlankAssemblyProcedureDocument: mocks.blank,
  listProcedureManualPartCandidates: mocks.partCandidates,
  listAssemblyMachineNameCandidates: mocks.machineCandidates,
  listProcedureMaterials: async () => [],
  listProcedureManualParts: async () => [{ partNumber: 'PART-1', partNumberKey: 'PART-1' }],
  listProcedureManualModels: mocks.models, listProcedureManualProcesses: mocks.processes,
  getProcedureManualModelOverview: mocks.overview, getProcedureManualOverview: mocks.allOverview,
  getProcedureManualAssignments: mocks.detail, listAssemblyProcedureDocumentSummaries: mocks.documents,
  getAssemblyProcedureDocument: mocks.revision, resolveAssemblyOperatorNfc: mocks.operator,
  getAssemblyProcedureDocumentRevisions: mocks.history, getKioskDocuments: mocks.pdfs, replaceProcedureManualAssignments: mocks.save
}));
vi.mock('../AssemblyProcedureSequenceViewer', () => ({
  AssemblyProcedureSequenceViewer: ({ sequence, initialDocumentId, showCurrentMarkerButton, onCurrentPageChange, onCurrentStepChange, layout, listOpen, onToggleList, twoPages, onToggleTwoPages, railNav }: { railNav?: ReactNode; initialDocumentId?: string; listOpen?: boolean; onToggleList?: () => void; twoPages?: boolean; onToggleTwoPages?: () => void; layout?: string; onCurrentStepChange?: (step: null, index: number, total: number) => void; sequence: ProcedureManualDetailDto['sequence']; showCurrentMarkerButton?: boolean; onCurrentPageChange?: (page: AssemblyProcedureSequencePageDto | null) => void }) => {
    useEffect(() => { onCurrentPageChange?.(sequence.documents[0]?.pages?.[0] ?? { documentId: sequence.documents[0]?.assemblyProcedureDocumentId } as AssemblyProcedureSequencePageDto); onCurrentStepChange?.(null, 0, 2); }, [sequence, onCurrentPageChange, onCurrentStepChange]);
    return <div data-testid="sequence-viewer" data-layout={layout} data-initial-document-id={initialDocumentId}><ProcedureManualPageRail listOpen={listOpen} onToggleList={onToggleList} twoPages={twoPages} onToggleTwoPages={onToggleTwoPages} total={2} nav={railNav} />{sequence.documents.map((d) => <span key={d.orderItemId}>{d.title}</span>)}{showCurrentMarkerButton !== false ? <button>現在の丸数字へ</button> : null}</div>;
  }
}));

function EditorLocation() {
  const location = useLocation();
  return <><p>新規エディタ</p><output data-testid="editor-state">{JSON.stringify(location.state)}</output></>;
}

const processes: ProcedureManualProcessDto[] = [
  { id: 'parent', parentId: null, name: '組立工程', sortOrder: 0, active: true, resourceCd: null, subjectKind: 'MODEL' },
  { id: 'assembly', parentId: 'parent', name: '組立工程', sortOrder: 0, active: true, resourceCd: null, subjectKind: 'MODEL' },
  { id: 'inspection', parentId: 'parent', name: '検査工程', sortOrder: 1, active: true, resourceCd: null, subjectKind: 'MODEL' }
];
const publishedOverviewItem: ProcedureManualOverviewItemDto = { assignmentId: 'pub', sortOrder: 0, label: null, kind: 'assembly_procedure_document', documentId: 'v2', title: '公開組立手順', status: 'published', publishedRevisionNumber: 2, approval: null, draftRevision: null, unavailableReason: null, pageCount: 3, thumbnailPageUrl: null, otherAssignments: [] };
function countOverview(assembly: number, inspection: number) {
  return { processes: [{ processId: 'assembly', count: assembly, items: Array.from({ length: assembly }, (_, index) => ({ ...publishedOverviewItem, assignmentId: `assembly-${index}`, modelCode: 'DFD1', modelCodeKey: 'DFD1', processId: 'assembly' })) }, { processId: 'inspection', count: inspection, items: Array.from({ length: inspection }, (_, index) => ({ ...publishedOverviewItem, assignmentId: `inspection-${index}`, modelCode: 'DFD1', modelCodeKey: 'DFD1', processId: 'inspection' })) }] };
}
const emptyDetail: ProcedureManualDetailDto = {
  assignments: [], sequence: {
    mode: 'configured', source: 'primary_fallback', reason: null, machineName: 'DFD1', machineNameKey: 'DFD1',
    stepSource: 'document_expansion', steps: [], documents: [], fallbackProcedureDocument: null
  }
};

const mailRevision: AssemblyProcedureDocumentDto = {
  id: 'v3', revisionRootId: 'root', revisionNumber: 3, isRevisionHead: true,
  name: '主軸ユニット組付け', status: 'published', isActive: true,
  imageRelativePath: '', pages: [], publishedAt: '2026-10-27T16:00:00Z',
  createdAt: '2026-10-26T00:00:00Z', updatedAt: '2026-10-27T16:00:00Z'
};

function renderMailBrowser({ enabled = true, isRevisionHead = true } = {}) {
  const firstPage: AssemblyProcedureSequencePageDto = {
    source: 'assembly_procedure_document', documentId: 'v3', pageIndex: 0, pageUrl: '/test/page-first.png'
  };
  mocks.config.mockReturnValue({ data: { assemblyProcedureMail: { enabled, domain: 'example-co.co.jp' } } });
  mocks.revision.mockResolvedValue({ ...mailRevision, isRevisionHead });
  mocks.operator.mockResolvedValue({ employeeId: 'employee-id', displayName: '山田 花子', employeeCode: '12345' });
  mocks.detail.mockResolvedValue({
    assignments: [{ id: 'assignment', assemblyProcedureDocumentId: 'root', resolvedDocumentId: 'v3' }],
    sequence: {
      ...emptyDetail.sequence,
      documents: [{
        orderItemId: 'assignment', assemblyProcedureDocumentId: 'v3', title: mailRevision.name,
        pages: [firstPage, { ...firstPage, pageIndex: 1, pageUrl: '/test/page-second.png' }]
      }]
    }
  });
  const queryClient = new QueryClient();
  const ui = () => <QueryClientProvider client={queryClient}>
    <MemoryRouter initialEntries={['/?model=DFD1&process=assembly']}><ProcedureManualBrowser /></MemoryRouter>
  </QueryClientProvider>;
  const view = render(ui());
  return {
    queryClient,
    readTag() {
      mocks.nfc.mockImplementation((armed: boolean) => armed ? { uid: 'TAG-1' } : null);
      view.rerender(ui());
    },
    clearTag() {
      mocks.nfc.mockReturnValue(null);
    }
  };
}

describe('procedure-manuals', () => {
  beforeEach(() => {
  clearManualLists();
    vi.resetAllMocks();
    mocks.config.mockReturnValue({});
    localStorage.setItem('procedure-manuals-list-open', 'true');
    mocks.models.mockResolvedValue([{ modelCode: 'ｄｆｄ１', modelCodeKey: 'DFD1' }, { modelCode: 'DFD2', modelCodeKey: 'DFD2' }]);
    mocks.processes.mockResolvedValue(processes);
    mocks.allOverview.mockResolvedValue({ processes: [{ processId: 'assembly', count: 0, items: [] }, { processId: 'inspection', count: 0, items: [] }] });
    mocks.overview.mockResolvedValue({ modelCode: 'DFD1', modelCodeKey: 'DFD1', processes: [{ processId: 'assembly', count: 0, items: [] }, { processId: 'inspection', count: 0, items: [] }] });
    mocks.detail.mockResolvedValue(emptyDetail);
    mocks.documents.mockResolvedValue([
      { id: 'v2', revisionRootId: 'root', name: '公開組立手順', status: 'published', isActive: true },
      { id: 'draft', name: '下書き手順', status: 'draft', isActive: true },
      { id: 'draft-head', revisionRootId: 'root-old', name: '改版中', status: 'draft', isActive: true }
    ]);
    mocks.history.mockResolvedValue([{ id: 'old-published', revisionRootId: 'root-old', name: '改版中の旧公開手順', status: 'published', isActive: true, revisionNumber: 2 }]);
    mocks.pdfs.mockResolvedValue([{ id: 'pdf', title: '検査PDF', enabled: true }]);
    mocks.save.mockResolvedValue(undefined);
    mocks.partCandidates.mockResolvedValue([{ partNumber: 'PART-1', partNumberKey: 'PART-1', partName: null, hasManual: false }]);
    mocks.machineCandidates.mockResolvedValue({ candidates: ['ｄｆｄ９'], hasMore: false });
  });
  afterEach(() => vi.restoreAllMocks());

  it('audit: preserves the selected model and process in the workshop link after a detail failure', async () => {
    mocks.detail.mockRejectedValueOnce({ response: { data: { message: '文書なし' } } });
    localStorage.setItem('procedure-manuals-list-open', 'false');
    render(<MemoryRouter initialEntries={['/kiosk/assembly/manuals?model=DFD1&process=assembly']}>
      <ProcedureManualBrowser />
    </MemoryRouter>);
    await screen.findByRole('alert');
    expect(screen.getByRole('link', { name: '作る・直す' })).toHaveAttribute(
      'href', '/kiosk/assembly/manuals/workshop?model=DFD1&process=assembly'
    );
    expect(screen.queryByTestId('sequence-viewer')).not.toBeInTheDocument();
  });

  it('places the mail action at the end of the rail for the current published revision', async () => {
    renderMailBrowser();
    const mail = await screen.findByRole('button', { name: 'メールで送る' });
    expect(mail.closest('[role="toolbar"]')).toBeInTheDocument();
    expect(mail).toHaveClass('order-last', 'mt-auto');
    expect(mocks.revision).toHaveBeenCalledWith('v3');
  });

  it('offers mail for the publication shown by the viewer even when a draft is the revision head', async () => {
    renderMailBrowser({ isRevisionHead: false });
    expect(await screen.findByRole('button', { name: 'メールで送る' })).toBeVisible();
  });

  it('hides the mail action and skips revision lookup when mail is off', async () => {
    renderMailBrowser({ enabled: false });
    await screen.findByTestId('sequence-viewer');
    expect(screen.queryByRole('button', { name: 'メールで送る' })).not.toBeInTheDocument();
    expect(mocks.revision).not.toHaveBeenCalled();
  });

  it('reads an employee tag, previews the first page and sends exactly the mail request fields', async () => {
    let complete!: () => void;
    const post = vi.spyOn(api, 'post').mockImplementationOnce(() => new Promise(resolve => {
      complete = () => resolve({ data: { deliveryId: 'delivery-id', pageCount: 2 } });
    }));
    const browser = renderMailBrowser();
    fireEvent.click(await screen.findByRole('button', { name: 'メールで送る' }));
    expect(screen.getByText('社員タグをかざしてください')).toBeVisible();
    expect(mocks.nfc).toHaveBeenLastCalledWith(true);
    browser.readTag();
    const address = await screen.findByRole('dialog', { name: '宛先' });
    expect(mocks.operator).toHaveBeenCalledWith('TAG-1');
    expect(mocks.nfc).toHaveBeenLastCalledWith(false);
    fireEvent.click(within(address).getByRole('button', { name: 'a', exact: true }));
    fireEvent.click(within(address).getByRole('button', { name: '次へ' }));
    const confirm = screen.getByRole('dialog', { name: 'この宛先に送ります' });
    expect(within(confirm).getByText('a@example-co.co.jp')).toBeVisible();
    expect(within(confirm).getByText('社員番号 12345 山田 花子')).toBeVisible();
    expect(within(confirm).getByText('第3版(改版 2026-10-28)')).toBeVisible();
    expect(within(confirm).getByText('2 ページ')).toBeVisible();
    const thumb = within(confirm).getByRole('button', { name: 'PDF の見本を大きく見る' });
    expect(thumb.querySelector('img')).toHaveAttribute('src', expect.stringContaining('page-first.png'));
    fireEvent.click(thumb);
    expect(screen.getByRole('dialog', { name: 'PDF の見本を大きく見る' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
    fireEvent.click(screen.getByRole('button', { name: '宛先を直す' }));
    expect(within(screen.getByRole('dialog', { name: '宛先' })).getByText('a', { selector: 'span' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '次へ' }));
    fireEvent.click(screen.getByRole('button', { name: '送る', exact: true }));
    expect(screen.getByText('送っています')).toBeVisible();
    expect(post).toHaveBeenCalledExactlyOnceWith('/assembly/procedure-manuals/mail',
      { documentId: 'root', revisionId: 'v3', nfcUid: 'TAG-1', localPart: 'a' }, { timeout: 180_000 });
    await act(async () => complete());
    const done = screen.getByRole('dialog');
    expect(within(done).getByText('送りました')).toBeVisible();
    expect(within(done).getByText('a@example-co.co.jp')).toBeVisible();
    fireEvent.click(within(done).getByRole('button', { name: '閉じる' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('accepts only the mock keyboard keys and clears the address when closed', async () => {
    const browser = renderMailBrowser();
    const mail = await screen.findByRole('button', { name: 'メールで送る' });
    fireEvent.click(mail);
    browser.readTag();
    const address = within(await screen.findByRole('dialog', { name: '宛先' }));
    const next = address.getByRole('button', { name: '次へ' });
    expect(address.getAllByRole('button').slice(0, 40).map(key => key.textContent).join('')).toBe('1234567890qwertyuiopasdfghjkl⌫zxcvbnm.-_');
    expect(address.getByText('@example-co.co.jp')).toBeVisible();
    expect(next).toBeDisabled();
    for (const name of ['a', '.', '.', '9']) fireEvent.click(address.getByRole('button', { name, exact: true }));
    expect(address.getByText('a..9')).toBeVisible();
    expect(next).toBeDisabled();
    fireEvent.click(address.getByRole('button', { name: '1文字消す' }));
    expect(address.getByText('a..')).toBeVisible();
    fireEvent.click(address.getByRole('button', { name: '全部消す' }));
    expect(address.queryByText('a..')).not.toBeInTheDocument();
    fireEvent.keyDown(next, { key: '+' });
    expect(next).toBeDisabled();
    fireEvent.click(address.getByRole('button', { name: 'z', exact: true }));
    expect(address.getByText('z', { selector: 'span' })).toBeVisible();
    expect(next).toBeEnabled();
    browser.clearTag();
    fireEvent.click(address.getByRole('button', { name: 'やめる' }));
    fireEvent.click(mail);
    browser.readTag();
    const reopened = within(await screen.findByRole('dialog', { name: '宛先' }));
    expect(reopened.getByRole('button', { name: '次へ' })).toBeDisabled();
    expect(reopened.queryByText('z', { selector: 'span' })).not.toBeInTheDocument();
  });

  it.each([
    ['GMAIL_SCOPE_INSUFFICIENT', 'Gmail の送信権限がありません'],
    ['PROCEDURE_MAIL_RECORD_FAILED', 'メールは送信済みですが記録できませんでした'],
    ['PROCEDURE_MAIL_REVISION_NOT_CURRENT', '要領書を開き直してください'],
    ['PROCEDURE_MAIL_GMAIL_DEFERRED', 'Gmail は送信待機中です'],
    ['PROCEDURE_MAIL_TOO_MANY_PAGES', '要領書のページ数が送信上限を超えています'],
    ['PROCEDURE_MAIL_RENDER_TIMEOUT', 'PDF の作成が時間切れになりました'],
    ['PROCEDURE_MAIL_RESULT_UNKNOWN', '送信結果を確認できませんでした。メールが届いたか確認してください'],
    ['ECONNABORTED', '送信結果を確認できませんでした。メールが届いたか確認してください']
  ])('shows the error for %s with only a close action', async (code, message) => {
    const failure = code === 'ECONNABORTED'
      ? new AxiosError('Timed out', code)
      : Object.assign(new AxiosError(), { response: { data: { errorCode: code } } });
    const post = vi.spyOn(api, 'post').mockRejectedValueOnce(failure);
    const browser = renderMailBrowser();
    fireEvent.click(await screen.findByRole('button', { name: 'メールで送る' }));
    browser.readTag();
    const address = within(await screen.findByRole('dialog', { name: '宛先' }));
    fireEvent.click(address.getByRole('button', { name: 'a', exact: true }));
    fireEvent.click(address.getByRole('button', { name: '次へ' }));
    fireEvent.click(screen.getByRole('button', { name: '送る', exact: true }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(within(screen.getByRole('dialog')).getAllByRole('button').map(button => button.textContent)).toEqual(['閉じる']);
    expect(post).toHaveBeenCalledOnce();
  });

  it('shows five visible name columns, full names and legacy process fallbacks', async () => {
    const names = ['主軸_P-123_加工_研削_仕上げ_確認', '軸受_P-456_組立_圧入', '旧名称', '親工程の旧名称'];
    const rows = names.map((title, index) => ({ ...publishedOverviewItem, title, assignmentId: `name-${index}`, modelCode: 'DFD1', modelCodeKey: 'DFD1', processId: index === 3 ? 'parent' : 'inspection' }));
    mocks.allOverview.mockResolvedValue({ processes: [{ processId: 'inspection', items: rows }] });
    render(<MemoryRouter><ProcedureManualBrowser /></MemoryRouter>);
    const list = screen.getByRole('region', { name: '要領書一覧' });
    const row = await within(list).findByRole('button', { name: names[0] });
    const cells = Array.from(row.children).slice(0, 5);
    expect(cells.map(cell => cell.textContent)).toEqual(['主軸', 'P-123', '加工', '研削', '仕上げ 確認']);
    cells.forEach(cell => expect(cell).toHaveClass('truncate'));
    expect(cells[0]).toHaveClass('font-bold', 'text-[21px]');
    expect(cells[1]).toHaveClass('font-bold', 'font-mono');
    expect(cells[4]).toHaveClass('text-[#9fadb9]');
    expect(row).toHaveClass('min-h-[72px]');
    expect(row).toHaveAttribute('title', names[0]);
    const header = within(list).getByText('頁').parentElement!;
    expect(Array.from(header.children).map(cell => cell.textContent)).toEqual(['品名', '品番', '工程', '作業', '補足', '頁']);
    expect(header).not.toHaveClass('sr-only');
    expect(header).toHaveClass('grid-cols-[minmax(0,1fr)_190px_64px_64px_150px_48px]');
    expect(row).toHaveClass('grid-cols-[minmax(0,1fr)_190px_64px_64px_150px_48px]');
    expect(within(list).queryByText('名前', { exact: true })).not.toBeInTheDocument();
    expect(within(list).queryByText('機種・部品')).not.toBeInTheDocument();
    for (const [index, expected] of [
      [1, ['軸受', 'P-456', '組立', '圧入', '—']],
      [2, ['旧名称', 'DFD1', '組立', '検査', '—']],
      [3, ['親工程の旧名称', 'DFD1', '', '組立', '—']]
    ] as const) {
      expect(Array.from(within(list).getByTitle(names[index]).children).slice(0, 5).map(cell => cell.textContent)).toEqual(expected);
    }
  });

  function mockPartOverview() {
    mocks.processes.mockResolvedValue([...processes,
      { ...processes[0], id: 'machining', name: '加工', subjectKind: 'PART' },
      { ...processes[1], id: 'grinding', parentId: 'machining', name: '研削', subjectKind: 'PART' },
      { ...processes[1], id: 'cutting', parentId: 'machining', name: '切削', subjectKind: 'PART' }
    ]);
    const rows = ['X軸テーブル', 'X軸サドル', 'Yテーブル', 'サドル下面', 'ベッド'].map((name, index) => ({
      ...publishedOverviewItem, title: `${name}_PART-${index + 1}_加工_研削_仕上げ`, assignmentId: `facet-${index}`,
      modelCode: `PART-${index + 1}`, modelCodeKey: `PART-${index + 1}`, subjectKind: 'PART', processId: 'grinding'
    }));
    mocks.allOverview.mockResolvedValue({ processes: [
      { processId: 'grinding', items: rows },
      { processId: 'cutting', items: [{ ...rows[0], assignmentId: 'cutting-table', processId: 'cutting', title: '別名_PART-1_加工_切削' }] }
    ] });
    return rows;
  }

  it('filters by axis and name with cross-facet counts, toggles, and a process reset', async () => {
    const rows = mockPartOverview();
    render(<MemoryRouter initialEntries={['/?process=grinding']}><ProcedureManualBrowser /></MemoryRouter>);
    const facetColumn = await screen.findByRole('complementary', { name: '軸と名称で絞り込み' });
    const facets = within(facetColumn);
    const list = screen.getByRole('region', { name: '要領書一覧' });
    expect(list).toHaveClass('grid-cols-[190px_minmax(0,1fr)]', 'pr-16');
    expect(list.firstElementChild).toBe(facetColumn);
    expect(facets.getByText('5 / 5件')).toBeInTheDocument();
    expect(facets.getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['X', 'Y', 'サドル', 'テーブル', 'ベッド']);
    expect(facets.getByRole('button', { name: 'X' })).toHaveTextContent('X2');
    expect(facets.getByRole('button', { name: 'サドル' })).toHaveTextContent('サドル2');
    fireEvent.click(facets.getByRole('button', { name: 'X' }));
    expect(facets.getByRole('button', { name: 'X' })).toHaveAttribute('aria-pressed', 'true');
    expect(facets.getByText('2 / 5件')).toBeInTheDocument();
    expect(facets.getByRole('button', { name: 'サドル' })).toHaveTextContent('サドル1');
    expect(facets.getByRole('button', { name: 'ベッド' })).toBeDisabled();
    expect(within(list).queryByRole('button', { name: rows[2].title })).not.toBeInTheDocument();
    fireEvent.click(facets.getByRole('button', { name: 'サドル' }));
    expect(facets.getByText('1 / 5件')).toBeInTheDocument();
    expect(facets.getByRole('button', { name: 'X' })).toHaveTextContent('X1');
    expect(facets.getByRole('button', { name: 'Y' })).toBeDisabled();
    expect(facets.getByRole('button', { name: 'Y' })).toHaveTextContent('Y0');
    expect(within(list).getByRole('button', { name: rows[1].title })).toBeInTheDocument();
    expect(within(list).queryByRole('button', { name: rows[0].title })).not.toBeInTheDocument();
    fireEvent.click(facets.getByRole('button', { name: 'サドル' }));
    expect(facets.getByText('2 / 5件')).toBeInTheDocument();
    fireEvent.click(facets.getByRole('button', { name: '絞り込みを解除' }));
    expect(facets.getByText('5 / 5件')).toBeInTheDocument();
    expect(facets.queryByRole('button', { name: '絞り込みを解除' })).not.toBeInTheDocument();
    fireEvent.click(facets.getByRole('button', { name: 'X' }));
    fireEvent.click(facets.getByRole('button', { name: 'サドル' }));
    fireEvent.click(screen.getByRole('button', { name: '切削' }));
    expect(facets.getByText('1 / 1件')).toBeInTheDocument();
    expect(facets.queryByRole('button', { name: '絞り込みを解除' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '研削' }));
    expect(facets.getByText('5 / 5件')).toBeInTheDocument();
    expect(facets.getByRole('button', { name: 'X' })).toHaveAttribute('aria-pressed', 'false');
    expect(facets.getByRole('button', { name: 'サドル' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('shows the first known part name in viewing candidates and searches names as well as numbers', async () => {
    mockPartOverview();
    render(<MemoryRouter initialEntries={['/?process=grinding']}><ProcedureManualBrowser /></MemoryRouter>);
    const candidates = within(await screen.findByRole('region', { name: '部品候補' }));
    const candidate = candidates.getByRole('button', { name: 'PART-1' });
    expect(within(candidate).getByText('X軸テーブル')).toHaveClass('text-xl', 'font-bold');
    expect(within(candidate).getByText('PART-1')).toHaveClass('text-sm');
    expect(within(candidate).queryByText('別名')).not.toBeInTheDocument();
    const search = screen.getByRole('searchbox', { name: '部品検索' });
    expect(search).toHaveAttribute('placeholder', '品名・品番で検索');
    fireEvent.change(search, { target: { value: 'サドル' } });
    expect(candidates.getByRole('button', { name: 'PART-2' })).toHaveTextContent('X軸サドル');
    expect(candidates.queryByRole('button', { name: 'PART-1' })).not.toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'PART-3' } });
    expect(candidates.getByRole('button', { name: 'PART-3' })).toHaveTextContent('Yテーブル');
    expect(candidates.queryByRole('button', { name: 'PART-2' })).not.toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'PART-9' } });
    expect(candidates.getByRole('button', { name: 'PART-9' })).toHaveTextContent('PART-9');
  });

  it('keeps the overview full width when there are no facet buttons', async () => {
    render(<MemoryRouter><ProcedureManualBrowser /></MemoryRouter>);
    await screen.findByText('該当する要領書がありません');
    expect(screen.queryByRole('complementary', { name: '軸と名称で絞り込み' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: '要領書一覧' })).toHaveClass('grid-cols-[minmax(0,1fr)]', 'pr-16');
  });

  it('opens the list while nothing is selected, otherwise remembers the toggle and tolerates unavailable storage', async () => {
    localStorage.setItem('procedure-manuals-list-open', 'false');
    const unselected = render(<MemoryRouter><ProcedureManualBrowser /></MemoryRouter>);
    expect(screen.getByTestId('procedure-manuals-left')).toBeVisible();
    unselected.unmount();
    const modelOnly = render(<MemoryRouter initialEntries={['/?model=DFD1']}><ProcedureManualBrowser /></MemoryRouter>);
    expect(screen.getByTestId('procedure-manuals-left')).toBeVisible();
    modelOnly.unmount();
    localStorage.clear();
    const selected = ['/?model=DFD1&process=assembly'];
    const view = render(<MemoryRouter initialEntries={selected}><ProcedureManualBrowser /></MemoryRouter>);
    expect(screen.getByTestId('procedure-manuals-left')).not.toBeVisible();
    expect(screen.getByTestId('procedure-manuals-split').className).toContain('grid-cols-[minmax(0,1fr)]');
    fireEvent.click(screen.getByRole('button', { name: '一覧を開閉' }));
    expect(screen.getByTestId('procedure-manuals-left')).toBeVisible();
    expect(screen.getByTestId('procedure-manuals-split').className).toContain('grid-cols-[460px_minmax(0,1fr)]');
    expect(localStorage.getItem('procedure-manuals-list-open')).toBe('true');
    view.unmount();
    const reopened = render(<MemoryRouter initialEntries={selected}><ProcedureManualBrowser /></MemoryRouter>);
    expect(screen.getByTestId('procedure-manuals-left')).toBeVisible();
    reopened.unmount();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    render(<MemoryRouter initialEntries={selected}><ProcedureManualBrowser /></MemoryRouter>);
    expect(screen.getByTestId('procedure-manuals-left')).not.toBeVisible();
    fireEvent.click(screen.getAllByRole('button', { name: '一覧を開閉' })[0]!);
    expect(screen.getByTestId('procedure-manuals-left')).toBeVisible();
    await waitFor(() => expect(mocks.models).toHaveBeenCalled());
  });

  it('enables two pages only with the list closed and resets them when opening the list', async () => {
    mocks.detail.mockResolvedValue({ ...emptyDetail, sequence: { ...emptyDetail.sequence, documents: [{ orderItemId: 'one', title: '手順' }] } });
    render(<MemoryRouter><ProcedureManualBrowser /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'DFD1' }));
    fireEvent.click(screen.getByRole('button', { name: '組立' }));
    await screen.findByTestId('sequence-viewer');
    expect(screen.getByRole('button', { name: '2 ページ表示' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '一覧を開閉' }));
    const two = screen.getByRole('button', { name: '2 ページ表示' });
    expect(two).toBeEnabled();
    fireEvent.click(two);
    expect(two).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '一覧を開閉' }));
    expect(two).toHaveAttribute('aria-pressed', 'false');
    expect(two).toBeDisabled();
  });

  it('filters loaded models immediately from shared keyboard and tenkey state and marks matches', async () => {
    render(<MemoryRouter><ProcedureManualBrowser /></MemoryRouter>);
    await screen.findByRole('button', { name: 'DFD1' });
    fireEvent.click(within(screen.getByRole('group', { name: '機種テンキー' })).getByRole('button', { name: '1' }));
    expect(screen.getByLabelText('機種検索')).toHaveValue('1');
    expect(screen.queryByRole('button', { name: 'DFD2' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: '機種一覧' }).querySelector('mark')).toHaveTextContent('1');
    fireEvent.click(screen.getByRole('button', { name: '1文字消す' }));
    expect(screen.getByRole('button', { name: 'DFD2' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('機種検索'), { target: { value: '2' } });
    expect(screen.queryByRole('button', { name: 'DFD1' })).not.toBeInTheDocument();
    expect(mocks.models).toHaveBeenCalledOnce();
    expect(mocks.detail).not.toHaveBeenCalled();
  });

  it('inherits a part link, shows part labels and keeps part context in the workshop link', async () => {
    mocks.processes.mockResolvedValue([...processes, { id: 'cutting', parentId: 'machining', name: '切削', subjectKind: 'PART' }]);
    render(<MemoryRouter initialEntries={['/kiosk/assembly/manuals?part=PART-1&process=cutting']}><ProcedureManualBrowser /></MemoryRouter>);
    await waitFor(() => expect(mocks.detail).toHaveBeenCalledWith('PART-1', 'cutting'));
    expect(await screen.findByLabelText('部品検索')).toBeInTheDocument();
    expect(mocks.partCandidates).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: '作る・直す' })).toHaveAttribute('href', '/kiosk/assembly/manuals/workshop?part=PART-1&process=cutting');
    fireEvent.click(screen.getByRole('button', { name: '品番をスキャン' }));
    for (const key of 'next-1') fireEvent.keyDown(window, { key });
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(mocks.detail).toHaveBeenCalledWith('NEXT-1', 'cutting'));
    expect(screen.getByRole('button', { name: '切削' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('creates a first manual for an unassigned part with part labels and part return context', async () => {
    const partProcesses = [...processes, { id: 'machining', parentId: null, name: '加工', subjectKind: 'MODEL' }, { id: 'cutting', parentId: 'machining', name: '切削', subjectKind: 'PART' }] as ProcedureManualProcessDto[];
    mocks.blank.mockResolvedValue({ id: 'new-document' });
    render(<MemoryRouter><Routes><Route path="/" element={<ProcedureManualBlankDialog processes={partProcesses} modelCode=" ｐａｒｔ－① " processId="cutting" onClose={vi.fn()} />} /><Route path="/kiosk/assembly/procedure-documents/:id/edit" element={<EditorLocation />} /></Routes></MemoryRouter>);
    expect(screen.getByRole('region', { name: '部品の選択' })).toBeInTheDocument();
    expect(screen.getByLabelText('品番で検索')).toBeInTheDocument();
    expect(mocks.machineCandidates).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: '作成してエディタへ' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '作成してエディタへ' }));
    expect(await screen.findByText('新規エディタ')).toBeInTheDocument();
    expect(mocks.blank).toHaveBeenCalledWith('PART-1_加工_切削', { modelCode: 'PART-1', processId: 'cutting' });
    expect(JSON.parse(screen.getByTestId('editor-state').textContent!)).toMatchObject({ returnTo: '/kiosk/assembly/manuals/workshop?part=PART-1&process=cutting' });
  });

  it.each(['', ' ｐａｒｔ－① '])('initializes the first PART subdivision without a process (key=%s)', async modelCode => {
    mocks.blank.mockResolvedValue({ id: 'new-document' });
    const allProcesses = [...processes,
      { id: 'machining', parentId: null, name: '加工', subjectKind: 'MODEL' },
      { id: 'cutting', parentId: 'machining', name: '切削', subjectKind: 'PART' },
      { id: 'grinding', parentId: 'machining', name: '研削', subjectKind: 'PART' }
    ] as ProcedureManualProcessDto[];
    render(<MemoryRouter><ProcedureManualBlankDialog subjectKind="PART" processes={allProcesses} modelCode={modelCode} processId="" onClose={vi.fn()} /></MemoryRouter>);
    expect(screen.getByRole('button', { name: '加工' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '切削' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '研削' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('region', { name: '部品の選択' })).toBeInTheDocument();
    expect(mocks.machineCandidates).not.toHaveBeenCalled();
    const create = screen.getByRole('button', { name: '作成してエディタへ' });
    if (modelCode) {
      await waitFor(() => expect(create).toBeEnabled());
      fireEvent.click(create);
      await waitFor(() => expect(mocks.blank).toHaveBeenCalledWith('PART-1_加工_切削', { modelCode: 'PART-1', processId: 'cutting' }));
    } else {
      expect(create).toBeDisabled();
      expect(create.parentElement).toHaveTextContent('あと: 部品を選ぶ');
    }
  });

  it('shows missing selection/name beside creation and orders process, subject, supplement', async () => {
    mocks.machineCandidates.mockResolvedValue({ candidates: ['DFD1'], hasMore: false });
    render(<MemoryRouter><ProcedureManualBlankDialog processes={processes} modelCode="" processId="" onClose={vi.fn()} /></MemoryRouter>);
    const create = screen.getByRole('button', { name: '作成してエディタへ' });
    expect(create).toBeDisabled();
    expect(create.parentElement).toHaveTextContent('あと: 機種を選ぶ');
    const process = screen.getByRole('region', { name: '工程と細分の選択' });
    expect(Array.from(process.parentElement!.children).map(element => element.getAttribute('aria-label'))).toEqual(['工程と細分の選択', '機種の選択', '補足の入力']);
    fireEvent.click(await screen.findByRole('button', { name: 'DFD1' }));
    expect(create).toBeEnabled();
    expect(screen.queryByText('あと: 機種を選ぶ')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '名前を直接入力' }));
    fireEvent.change(screen.getByLabelText('要領書名'), { target: { value: '  ' } });
    expect(create).toBeDisabled();
    expect(create.parentElement).toHaveTextContent('あと: 名前を入れる');
    fireEvent.change(screen.getByLabelText('要領書名'), { target: { value: '手順' } });
    expect(create).toBeEnabled();
    expect(screen.queryByText('あと: 名前を入れる')).not.toBeInTheDocument();
    for (const button of within(screen.getByRole('dialog')).getAllByRole('button')) {
      expect(button).toHaveClass('min-h-12', 'rounded-lg', 'focus-visible:outline', 'focus-visible:outline-2', 'focus-visible:outline-[#7cc4ff]');
    }
  });

  describe('blank dialog name dictation', () => {
    const transcribe = vi.mocked(transcribeAssemblyProcedureDictation);
    let recording: ReturnType<typeof mockVoiceRecording>;

    beforeEach(() => {
      recording = mockVoiceRecording();
      vi.mocked(getAssemblyProcedureSpeechToTextAvailability).mockResolvedValue(true);
      transcribe.mockResolvedValue({ text: '  新しい要領書。  ' });
    });
    afterEach(() => vi.unstubAllGlobals());

    function openDirectName() {
      const onClose = vi.fn();
      const view = render(<MemoryRouter><ProcedureManualBlankDialog processes={processes} modelCode="" processId="" onClose={onClose} /></MemoryRouter>);
      fireEvent.click(screen.getByRole('button', { name: '名前を直接入力' }));
      const input = screen.getByRole('textbox', { name: '要領書名' });
      fireEvent.change(input, { target: { value: '元の要領書' } });
      return { input, onClose, unmount: view.unmount };
    }

    async function startRecording() {
      fireEvent.click(screen.getByRole('button', { name: '話す' }));
      await waitFor(() => expect(recording.recorder?.state).toBe('recording'));
      return screen.getByRole('button', { name: '止める' });
    }

    it('replaces the name with the trimmed transcript and restores the previous name', async () => {
      const { input } = openDirectName();
      expect(screen.getByPlaceholderText('要領書名')).toBe(input);
      expect(screen.queryByText('要領書名', { exact: true })).not.toBeInTheDocument();
      const stop = await startRecording();
      expect(stop).toHaveAttribute('aria-label', '止める');
      fireEvent.click(stop);
      expect(screen.getByText('聞き取っています…')).toHaveAttribute('role', 'status');
      expect(screen.getByRole('button', { name: '話す' })).toBeDisabled();
      const restore = await screen.findByRole('button', { name: '戻す', exact: true });
      expect(input).toHaveValue('新しい要領書');
      fireEvent.click(restore);
      expect(input).toHaveValue('元の要領書');
      expect(restore).not.toBeInTheDocument();
    });

    it('limits the transcript to 200 characters', async () => {
      transcribe.mockResolvedValue({ text: `${'名'.repeat(200)}前。` });
      const { input } = openDirectName();
      fireEvent.click(await startRecording());
      await waitFor(() => expect(input).toHaveValue('名'.repeat(200)));
    });

    it.each(['。、. ', 'service error'])('keeps the original name and shows an error for %s', async failure => {
      const serviceError = failure === 'service error';
      if (serviceError) transcribe.mockRejectedValue(new Error('offline'));
      else transcribe.mockResolvedValue({ text: failure });
      const { input } = openDirectName();
      fireEvent.click(await startRecording());
      expect(await screen.findByRole('alert')).toHaveTextContent(serviceError ? '音声認識が動いていません' : '聞き取れませんでした');
      expect(input).toHaveValue('元の要領書');
      expect(screen.queryByRole('button', { name: '戻す', exact: true })).not.toBeInTheDocument();
    });

    it('clears undo and discards recording on manual edits', async () => {
      const { input } = openDirectName();
      fireEvent.click(await startRecording());
      const restore = await screen.findByRole('button', { name: '戻す', exact: true });
      fireEvent.change(input, { target: { value: '手入力' } });
      expect(restore).not.toBeInTheDocument();

      await startRecording();
      fireEvent.change(input, { target: { value: '手入力で更新' } });
      expect(recording.recorder.state).toBe('inactive');
      expect(transcribe).toHaveBeenCalledTimes(1);
      expect(input).toHaveValue('手入力で更新');
    });

    it.each(['閉じる', '名前の組み立てに戻る', 'unmount'])('discards recording on %s', async action => {
      const { onClose, unmount } = openDirectName();
      await startRecording();
      if (action === 'unmount') unmount();
      else fireEvent.click(screen.getByRole('button', { name: action, exact: true }));
      expect(recording.recorder.state).toBe('inactive');
      expect(recording.stopTrack).toHaveBeenCalled();
      expect(transcribe).not.toHaveBeenCalled();
      if (action === '閉じる') expect(onClose).toHaveBeenCalledOnce();
    });

    it('disables voice input during creation', async () => {
      let rejectCreation!: (error: Error) => void;
      mocks.blank.mockReturnValue(new Promise((_, reject) => { rejectCreation = reject; }));
      openDirectName();
      await startRecording();
      fireEvent.click(screen.getByRole('button', { name: '作成してエディタへ' }));
      expect(screen.getByRole('button', { name: '話す' })).toBeDisabled();
      expect(recording.recorder.state).toBe('inactive');
      await act(async () => rejectCreation(new Error('failed')));
      expect(screen.getByRole('button', { name: '話す' })).toBeEnabled();
    });
  });

  it('keeps part candidates separate when the blank dialog switches from assembly to machining', async () => {
    const allProcesses = [...processes, { id: 'machining', parentId: null, name: '加工', subjectKind: 'MODEL' }, { id: 'cutting', parentId: 'machining', name: '切削', subjectKind: 'PART' }] as ProcedureManualProcessDto[];
    render(<MemoryRouter><ProcedureManualBlankDialog processes={allProcesses} modelCode="DFD1" processId="assembly" onClose={vi.fn()} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: '加工' }));
    expect(await screen.findByRole('button', { name: 'PART-1' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'DFD1' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('品番で検索')).toHaveValue('');
    expect(screen.getByRole('button', { name: '作成してエディタへ' })).toBeDisabled();
  });

  it.each([['主軸', '主軸'], ['  主_軸  ', '主 軸'], [null, null]])('uses the part name %s in a blank manual but saves only the part number', async (partName, cleanName) => {
    const partProcesses = [...processes, { id: 'machining', parentId: null, name: '加工', subjectKind: 'MODEL' }, { id: 'grinding', parentId: 'machining', name: '研削', subjectKind: 'PART' }] as ProcedureManualProcessDto[];
    mocks.partCandidates.mockResolvedValue([{ partNumber: 'P-1A3', partNumberKey: 'P-1A3', partName, hasManual: false }]);
    mocks.blank.mockResolvedValue({ id: 'new-document' });
    render(<MemoryRouter><ProcedureManualBlankDialog processes={partProcesses} modelCode="" processId="grinding" onClose={vi.fn()} /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('品番で検索'), { target: { value: '主' } });
    const tenkey = within(screen.getByRole('group', { name: '部品テンキー' }));
    fireEvent.click(tenkey.getByRole('button', { name: '1' }));
    fireEvent.click(tenkey.getByRole('button', { name: '3' }));
    const candidate = await screen.findByRole('button', { name: 'P-1A3' });
    expect(mocks.partCandidates).toHaveBeenLastCalledWith({ q: '主', digitQuery: '13', limit: 30 });
    expect(candidate).toHaveTextContent('P-1A3');
    if (partName) expect(candidate).toHaveTextContent(partName.trim());
    else expect(candidate.textContent).toBe('P-1A3');
    fireEvent.click(candidate);
    const name = [cleanName, 'P-1A3', '加工', '研削'].filter(Boolean).join('_');
    expect(screen.getByLabelText('名前のプレビュー')).toHaveTextContent(name);
    expect(candidate).toHaveClass('min-h-12', 'bg-[#f6b93b]');
    fireEvent.click(screen.getByRole('button', { name: '作成してエディタへ' }));
    await waitFor(() => expect(mocks.blank).toHaveBeenCalledWith(name, { modelCode: 'P-1A3', processId: 'grinding' }));
    expect(mocks.machineCandidates).not.toHaveBeenCalled();
  });

  it.each([true, false])('selects one scanned part and looks up its name (known=%s)', async known => {
    const partProcesses = [...processes, { id: 'machining', parentId: null, name: '加工', subjectKind: 'MODEL' }, { id: 'grinding', parentId: 'machining', name: '研削', subjectKind: 'PART' }] as ProcedureManualProcessDto[];
    mocks.partCandidates.mockImplementation(async ({ q }: { q: string }) => known && q === 'PART-1' ? [{ partNumber: 'PART-1', partNumberKey: 'PART-1', partName: '主軸', hasManual: false }] : []);
    mocks.blank.mockResolvedValue({ id: 'new-document' });
    render(<MemoryRouter><ProcedureManualBlankDialog processes={partProcesses} modelCode="" processId="grinding" onClose={vi.fn()} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: '品番をスキャン' }));
    expect(screen.getByRole('button', { name: 'スキャン中止' })).toHaveClass('bg-[#f6b93b]');
    for (const key of 'ｐａｒｔ－①') fireEvent.keyDown(window, { key });
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(screen.getByRole('button', { name: '作成してエディタへ' })).toBeEnabled());
    expect(mocks.partCandidates).toHaveBeenLastCalledWith({ q: 'PART-1', digitQuery: '', limit: 30 });
    expect(screen.getByRole('button', { name: '品番をスキャン' })).toHaveAttribute('aria-pressed', 'false');
    const name = `${known ? '主軸_' : ''}PART-1_加工_研削`;
    expect(screen.getByLabelText('名前のプレビュー')).toHaveTextContent(name);
    for (const key of 'other-123') fireEvent.keyDown(window, { key });
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(screen.getByLabelText('品番で検索')).toHaveValue('PART-1');
    fireEvent.change(screen.getByLabelText('補足'), { target: { value: '  仕上げ  ' } });
    fireEvent.click(screen.getByRole('button', { name: '作成してエディタへ' }));
    await waitFor(() => expect(mocks.blank).toHaveBeenCalledWith(`${name}_仕上げ`, { modelCode: 'PART-1', processId: 'grinding' }));
  });

  it('keeps a blank-dialog scan from reaching an armed background filter', async () => {
    const selectBackground = vi.fn();
    const partProcesses = [...processes, { id: 'machining', parentId: null, name: '加工' }, { id: 'grinding', parentId: 'machining', name: '研削', subjectKind: 'PART' }] as ProcedureManualProcessDto[];
    const background = <ProcedureManualFilterPane subjectKind="PART" processes={partProcesses} items={[]} models={[]} modelCodeKey="" processId="grinding" search="" digitQuery="" onKindChange={vi.fn()} onSearchChange={vi.fn()} onDigitQueryChange={vi.fn()} onModelSelect={selectBackground} onProcessSelect={vi.fn()} />;
    const view = render(<MemoryRouter>{background}</MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: '品番をスキャン' }));
    view.rerender(<MemoryRouter>{background}<ProcedureManualBlankDialog processes={partProcesses} modelCode="" processId="grinding" onClose={vi.fn()} /></MemoryRouter>);
    const dialog = within(screen.getByRole('dialog', { name: '白紙から作る' }));
    fireEvent.click(dialog.getByRole('button', { name: '品番をスキャン' }));
    for (const key of 'part-1') fireEvent.keyDown(window, { key });
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(dialog.getByRole('button', { name: '作成してエディタへ' })).toBeEnabled());
    expect(dialog.getByLabelText('名前のプレビュー')).toHaveTextContent('PART-1_加工_研削');
    expect(selectBackground).not.toHaveBeenCalled();
  });

  it('assigns existing documents to a normalized part using part labels', async () => {
    const saved = vi.fn();
    render(<ProcedureManualAssignmentDialog modelCode=" ｐａｒｔ－① " processId="cutting" processes={[...processes, { id: 'cutting', parentId: 'machining', name: '切削', subjectKind: 'PART' } as ProcedureManualProcessDto]} onClose={vi.fn()} onSaved={saved} />);
    expect(screen.getByLabelText('品番')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '保存' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(saved).toHaveBeenCalledWith('PART-1', 'cutting'));
    expect(mocks.save).toHaveBeenCalledWith('PART-1', 'cutting', { modelCode: ' ｐａｒｔ－① ', assignments: [] });
  });

  it('shows overview counts on process and model buttons', async () => {
    mocks.allOverview.mockResolvedValue(countOverview(3, 0));
    render(<MemoryRouter><ProcedureManualBrowser /></MemoryRouter>);
    const model = await screen.findByRole('button', { name: 'DFD1' });
    fireEvent.click(model);
    const assembly = screen.getByRole('button', { name: '組立' });
    await waitFor(() => expect(assembly).toHaveTextContent('組立3'));
    expect(mocks.allOverview).toHaveBeenCalledExactlyOnceWith(undefined, true);
    expect(mocks.overview).not.toHaveBeenCalled();
    expect(assembly.querySelector('[aria-hidden="true"]')).toHaveTextContent('3');
    expect(assembly.querySelector('[aria-hidden="true"]')).toHaveClass('font-mono');
    const inspection = screen.getByRole('button', { name: '検査' });
    expect(inspection).toHaveTextContent('検査—');
    expect(inspection).toHaveClass('text-[#9fadb9]');
    expect(inspection).toBeEnabled();
    expect(model).toHaveTextContent('DFD1');
    expect(model.querySelector('[aria-hidden="true"]')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '機種一覧' })).toHaveTextContent('DFD2');
    expect(screen.getByLabelText('機種検索')).toHaveClass('h-12', 'shrink-0', 'text-[21px]');
    expect(screen.getByRole('group', { name: '機種テンキー' }).parentElement?.parentElement).toHaveClass('grid-cols-[64px_minmax(0,1fr)]');
  });

  it('automatically selects the only process with assignments after a model click', async () => {
    mocks.allOverview.mockResolvedValue(countOverview(0, 2));
    render(<MemoryRouter><ProcedureManualBrowser /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'DFD1' }));
    await waitFor(() => expect(mocks.detail).toHaveBeenCalledExactlyOnceWith('DFD1', 'inspection'));
    expect(screen.getByRole('button', { name: '検査' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('leaves the process unselected when multiple processes have assignments', async () => {
    mocks.allOverview.mockResolvedValue(countOverview(1, 2));
    render(<MemoryRouter><ProcedureManualBrowser /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'DFD1' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '検査' })).toHaveTextContent('2'));
    expect(mocks.detail).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '組立' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: '検査' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('does not automatically select a process for an initial model URL parameter', async () => {
    mocks.allOverview.mockResolvedValue(countOverview(1, 0));
    render(<MemoryRouter initialEntries={['/kiosk/assembly/manuals?model=DFD1']}><ProcedureManualBrowser /></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole('button', { name: '組立' })).toHaveTextContent('1'));
    expect(mocks.detail).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '組立' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps a manually selected process when selecting a model with another sole process', async () => {
    mocks.allOverview.mockResolvedValue(countOverview(1, 0));
    render(<MemoryRouter><ProcedureManualBrowser /></MemoryRouter>);
    await screen.findByRole('button', { name: 'DFD1' });
    fireEvent.click(screen.getByRole('button', { name: '検査' }));
    fireEvent.change(screen.getByLabelText('機種検索'), { target: { value: 'DFD1' } });
    fireEvent.click(screen.getByRole('button', { name: 'DFD1' }));
    expect(screen.getByRole('button', { name: '検査' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(mocks.detail).toHaveBeenCalledExactlyOnceWith('DFD1', 'inspection'));
  });

  it('uses the selected model counts without requesting a draft-capable model overview', async () => {
    mocks.allOverview.mockResolvedValue(countOverview(1, 2));
    render(<MemoryRouter><ProcedureManualBrowser /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'DFD1' }));
    fireEvent.click(screen.getByRole('button', { name: 'DFD2' }));
    expect(screen.getByRole('button', { name: '組立' })).toHaveTextContent('組立—');
    expect(mocks.overview).not.toHaveBeenCalled();
    expect(mocks.detail).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '検査' }));
    await waitFor(() => expect(mocks.detail).toHaveBeenCalledWith('DFD2', 'inspection'));
  });

  it('filters by process alone and restores the full candidates when searching or clearing the process', async () => {
    mocks.allOverview.mockResolvedValue({ processes: [{ processId: 'assembly', count: 1, items: [{ ...publishedOverviewItem, modelCode: 'DFD1', modelCodeKey: 'DFD1', processId: 'assembly' }] }, { processId: 'inspection', count: 0, items: [] }] });
    render(<MemoryRouter><ProcedureManualBrowser /></MemoryRouter>);
    await screen.findByRole('button', { name: 'DFD2' });
    fireEvent.click(screen.getByRole('button', { name: '組立' }));
    expect(screen.getByRole('button', { name: '組立' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'DFD2' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'DFD1' })).toHaveTextContent('1');
    expect(mocks.detail).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('機種検索'), { target: { value: 'DFD' } });
    expect(screen.getByRole('button', { name: 'DFD2' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('機種検索'), { target: { value: '' } });
    expect(screen.queryByRole('button', { name: 'DFD2' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '組立' }));
    expect(screen.getByRole('button', { name: 'DFD2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '組立' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('requests published assignments and passes document B as the start when its row is clicked', async () => {
    const publicRow = { ...publishedOverviewItem, modelCode: 'DFD2', modelCodeKey: 'DFD2', processId: 'assembly' };
    mocks.allOverview.mockResolvedValue({ processes: [{ processId: 'assembly', count: 2, items: [{ ...publicRow, assignmentId: 'a', documentId: 'a', title: '公開文書A' }, publicRow] }] });
    mocks.detail.mockResolvedValue({ ...emptyDetail, sequence: { ...emptyDetail.sequence, documents: [{ orderItemId: 'a', assemblyProcedureDocumentId: 'a', title: '公開文書A' }, { orderItemId: 'pub', assemblyProcedureDocumentId: 'v2', title: '公開組立手順' }] } });
    render(<MemoryRouter initialEntries={['/kiosk/assembly/manuals?process=assembly']}><ProcedureManualBrowser /></MemoryRouter>);
    const list = await screen.findByRole('region', { name: '要領書一覧' });
    const row = await within(list).findByTitle('公開組立手順');
    expect(row).toHaveTextContent('DFD2');
    expect(row).toHaveTextContent('組立');
    expect(row).toHaveTextContent('3');
    expect(mocks.allOverview).toHaveBeenCalledExactlyOnceWith(undefined, true);
    expect(mocks.overview).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: '作る・直す' })).toHaveAttribute('href', '/kiosk/assembly/manuals/workshop?process=assembly');
    fireEvent.click(row);
    expect(await screen.findByTestId('sequence-viewer')).toHaveAttribute('data-initial-document-id', 'v2');
    expect(screen.getByTestId('sequence-viewer')).toHaveTextContent('公開組立手順');
    expect(mocks.detail).toHaveBeenCalledExactlyOnceWith('DFD2', 'assembly');
    expect(screen.getByRole('link', { name: '作る・直す' })).toHaveAttribute('href', '/kiosk/assembly/manuals/workshop?model=DFD2&process=assembly');
    fireEvent.click(screen.getByRole('button', { name: '組立' }));
    fireEvent.click(screen.getByRole('button', { name: '組立' }));
    expect(await screen.findByTestId('sequence-viewer')).not.toHaveAttribute('data-initial-document-id');
    fireEvent.click(screen.getByRole('button', { name: 'DFD2' }));
    fireEvent.click(await screen.findByTitle('公開組立手順'));
    expect(await screen.findByTestId('sequence-viewer')).toHaveAttribute('data-initial-document-id', 'v2');
    fireEvent.click(screen.getByRole('button', { name: 'DFD2' }));
    fireEvent.click(screen.getByRole('button', { name: 'DFD2' }));
    expect(await screen.findByTestId('sequence-viewer')).not.toHaveAttribute('data-initial-document-id');
  });

  it('searches blank candidates from the master with digits and uses explicit chip colors for both states and common supplements', async () => {
    mocks.machineCandidates.mockResolvedValue({ candidates: ['６３６２'], hasMore: false });
    render(<MemoryRouter><ProcedureManualBlankDialog processes={processes} modelCode="" processId="" onClose={vi.fn()} /></MemoryRouter>);
    expect(mocks.machineCandidates).toHaveBeenLastCalledWith({ digitQuery: '', q: '', limit: 30 });
    expect(screen.getByRole('button', { name: '作成してエディタへ' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '6' }));
    expect(mocks.machineCandidates).toHaveBeenLastCalledWith({ digitQuery: '6', q: '', limit: 30 });
    expect(screen.getByLabelText('型番で検索')).toHaveValue('');
    expect(screen.getByLabelText('数字検索')).toHaveTextContent('6');
    const candidate = await screen.findByRole('button', { name: '6362' });
    expect(screen.queryByRole('button', { name: '7000' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '6' })).toHaveLength(1);
    expect(screen.getByRole('region', { name: '機種の選択' }).querySelector('mark')).toHaveTextContent('6');
    expect(candidate).toHaveAttribute('aria-pressed', 'false');
    expect(candidate).toHaveClass('border-[#344252]');
    fireEvent.click(candidate);
    expect(candidate).toHaveAttribute('aria-pressed', 'true');
    expect(candidate).toHaveClass('border-[#f6b93b]', 'bg-[#f6b93b]', 'text-[#0b1a12]');
    expect(screen.getByLabelText('名前のプレビュー')).toHaveTextContent('6362_組立_組立');
    expect(screen.getByRole('button', { name: '作成してエディタへ' })).toBeEnabled();
    const chosen = screen.getAllByRole('button', { name: '組立' });
    chosen.forEach(button => expect(button).toHaveClass('border-[#f6b93b]', 'bg-[#f6b93b]', 'text-[#0b1a12]'));
    const inspection = screen.getByRole('button', { name: '検査' });
    expect(inspection).toHaveClass('border-[#344252]');
    expect(inspection.className).not.toContain('aria-pressed:');
    fireEvent.click(inspection);
    expect(inspection).toHaveClass('bg-[#f6b93b]');
    expect(chosen[1]).toHaveClass('border-[#344252]');
    const common = screen.getByRole('button', { name: '圧入' });
    expect(common).toHaveClass('border-[#344252]');
    fireEvent.click(common);
    expect(common).toHaveAttribute('aria-pressed', 'true');
    expect(common).toHaveClass('border-[#f6b93b]', 'bg-[#f6b93b]', 'text-[#0b1a12]');
  });

  it('sends text and digits separately and displays only normalized API candidates', async () => {
    mocks.machineCandidates.mockResolvedValue({ candidates: ['ｄｆｄ６３', ' DFD63 ', 'DFD63', 'DFD6-3'], hasMore: false });
    render(<MemoryRouter><ProcedureManualBlankDialog processes={processes} modelCode="" processId="" onClose={vi.fn()} /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('型番で検索'), { target: { value: 'ｄｆｄ' } });
    expect(mocks.machineCandidates).toHaveBeenLastCalledWith({ digitQuery: '', q: 'ｄｆｄ', limit: 30 });
    expect((await screen.findByRole('button', { name: 'DFD63' })).querySelector('mark')).toHaveTextContent('DFD');
    fireEvent.click(screen.getByRole('button', { name: '6' }));
    fireEvent.click(screen.getByRole('button', { name: '3' }));
    expect(mocks.machineCandidates).toHaveBeenLastCalledWith({ digitQuery: '63', q: 'ｄｆｄ', limit: 30 });
    const candidate = await screen.findByRole('button', { name: 'DFD63' });
    expect(candidate.querySelector('mark')).toHaveTextContent('63');
    expect(screen.getByRole('button', { name: 'DFD6-3' }).querySelector('mark')).toBeNull();
    expect(screen.queryByRole('button', { name: 'DFD' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'LOCAL63' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'DFD63' })).toHaveLength(1);
    expect(screen.getByLabelText('型番で検索')).toHaveAttribute('maxlength', '120');
    fireEvent.click(candidate);
    expect(screen.getByRole('button', { name: '作成してエディタへ' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '1文字消す' }));
    expect(mocks.machineCandidates).toHaveBeenLastCalledWith({ digitQuery: '6', q: 'ｄｆｄ', limit: 30 });
    expect(screen.getByRole('button', { name: '作成してエディタへ' })).toBeDisabled();
    await screen.findByRole('button', { name: 'DFD63' });
  });

  it.each(['success', 'failure'])('discards an older search %s after the latest response', async (outcome) => {
    let resolveOld!: (value: { candidates: string[]; hasMore: boolean }) => void;
    let rejectOld!: (error: Error) => void;
    const oldRequest = new Promise<{ candidates: string[]; hasMore: boolean }>((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
    mocks.machineCandidates.mockReturnValueOnce(oldRequest);
    render(<MemoryRouter><ProcedureManualBlankDialog processes={processes} modelCode="" processId="" onClose={vi.fn()} /></MemoryRouter>);
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('検索中…');
    fireEvent.change(screen.getByLabelText('型番で検索'), { target: { value: 'DFD9' } });
    await screen.findByRole('button', { name: 'DFD9' });
    await act(async () => {
      if (outcome === 'success') resolveOld({ candidates: ['OLD'], hasMore: true });
      else rejectOld(new Error('old search failed'));
    });
    expect(screen.getByRole('button', { name: 'DFD9' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'OLD' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('status', { name: '' })).not.toBeInTheDocument();
    expect(screen.queryByText('他にも候補があります。数字を追加してください')).not.toBeInTheDocument();
  });

  it('keeps the latest search loading when an older response arrives first', async () => {
    let resolveOld!: (value: { candidates: string[]; hasMore: boolean }) => void;
    let resolveLatest!: (value: { candidates: string[]; hasMore: boolean }) => void;
    mocks.machineCandidates
      .mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; }))
      .mockReturnValueOnce(new Promise(resolve => { resolveLatest = resolve; }));
    render(<MemoryRouter><ProcedureManualBlankDialog processes={processes} modelCode="" processId="" onClose={vi.fn()} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: '9' }));
    await act(async () => { resolveOld({ candidates: ['OLD'], hasMore: true }); });
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('検索中…');
    expect(screen.queryByRole('button', { name: 'OLD' })).not.toBeInTheDocument();
    await act(async () => { resolveLatest({ candidates: ['DFD9'], hasMore: false }); });
    expect(screen.getByRole('button', { name: 'DFD9' })).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: '' })).not.toBeInTheDocument();
  });

  it('shows more-candidate, empty and failed-search messages', async () => {
    mocks.machineCandidates
      .mockResolvedValueOnce({ candidates: ['DFD9'], hasMore: true })
      .mockResolvedValueOnce({ candidates: [], hasMore: false })
      .mockRejectedValueOnce(new Error('search failed'));
    render(<MemoryRouter><ProcedureManualBlankDialog processes={processes} modelCode="" processId="" onClose={vi.fn()} /></MemoryRouter>);
    expect(await screen.findByText('他にも候補があります。数字を追加してください')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('型番で検索'), { target: { value: 'missing' } });
    expect(await screen.findByText('該当する機種がありません')).toBeInTheDocument();
    expect(screen.queryByText('他にも候補があります。数字を追加してください')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'DFD9' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('型番で検索'), { target: { value: 'retry' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('機種を検索できませんでした');
    expect(screen.queryByText('該当する機種がありません')).not.toBeInTheDocument();
  });

  it('preserves the initial model and uses explicit readable colors in the name strip and actions', async () => {
    mocks.machineCandidates.mockResolvedValue({ candidates: [], hasMore: false });
    render(<MemoryRouter><ProcedureManualBlankDialog processes={processes} modelCode="ｄｆｄ１" processId="inspection" onClose={vi.fn()} /></MemoryRouter>);
    const dialog = screen.getByRole('dialog', { name: '白紙から作る' });
    expect(dialog.firstElementChild).toHaveClass('!bg-[#161c22]', '!text-[#eef3f6]', '!max-w-[1180px]', '!my-auto', '!border', '!border-[#344252]', '!rounded-[14px]', '!px-[26px]', '!py-6');
    expect(within(dialog).getByRole('heading', { name: '白紙から作る' })).toHaveClass('text-[#eef3f6]');
    expect(within(dialog).getByLabelText('補足')).toHaveClass('bg-white', 'text-slate-900');
    const preview = screen.getByLabelText('名前のプレビュー');
    expect(preview).toHaveTextContent('DFD1_組立_検査');
    expect(preview).toHaveClass('text-[#eef3f6]');
    const strip = preview.closest('.bg-\\[\\#1b222a\\]');
    expect(strip).toBeInTheDocument();
    expect(within(strip as HTMLElement).getByText(/保存名:/)).toHaveClass('text-[#9fadb9]');
    expect(screen.getByRole('button', { name: '名前を直接入力' })).toHaveClass('text-[#eef3f6]', 'border-[#344252]');
    expect(screen.getByRole('button', { name: '閉じる' })).toHaveClass('text-[#eef3f6]', 'border-[#344252]');
    expect(screen.getByRole('button', { name: '作成してエディタへ' })).toHaveClass('text-[#0b1a12]', 'bg-[#3ba776]');
    expect(screen.getByRole('button', { name: '作成してエディタへ' })).toBeEnabled();
    await screen.findByText('該当する機種がありません');
    expect(preview).toHaveTextContent('DFD1_組立_検査');
    fireEvent.click(screen.getByRole('button', { name: '名前を直接入力' }));
    expect(screen.getByLabelText('要領書名')).toHaveValue('DFD1_組立_検査');
    expect(screen.getByRole('button', { name: '名前の組み立てに戻る' })).toHaveClass('text-[#eef3f6]', 'border-[#344252]');
  });

  it.each([
    ['', '/kiosk/assembly/manuals/workshop'],
    ['?part=PART-1&process=cutting', '/kiosk/assembly/manuals/workshop?part=PART-1&process=cutting']
  ])('keeps viewing navigation at the top of the page toolbar without a header bar: %s', async (query, workshopPath) => {
    mocks.processes.mockResolvedValue([...processes, { id: 'cutting', parentId: 'machining', name: '切削', subjectKind: 'PART' }]);
    render(<MemoryRouter initialEntries={[`/kiosk/assembly/manuals${query}`]}><ProcedureManualBrowser /></MemoryRouter>);
    await screen.findByRole('button', { name: '切削' });
    const split = screen.getByTestId('procedure-manuals-split');
    expect(split).toHaveClass('grid-cols-[460px_minmax(0,1fr)]', 'min-h-0');
    const left = screen.getByTestId('procedure-manuals-left');
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    expect(split.previousElementSibling).toHaveClass('sr-only');
    const toolbar = screen.getByRole('toolbar', { name: 'ページ操作' });
    expect(within(toolbar).getAllByRole('link').map(link => link.getAttribute('aria-label'))).toEqual(['組立へ戻る', '作る・直す']);
    expect(within(toolbar).getByRole('link', { name: '作る・直す' })).toHaveAttribute('href', workshopPath);
    expect(within(toolbar).getByRole('link', { name: '組立へ戻る' })).toHaveAttribute('href', '/kiosk/assembly');
    expect(toolbar.firstElementChild).toBe(within(toolbar).getByRole('link', { name: '組立へ戻る' }));
    expect(within(left).queryByRole('link')).not.toBeInTheDocument();
    const pane = screen.getByRole('region', { name: query ? '部品一覧' : '機種一覧' });
    expect(pane.firstElementChild).toBe(within(pane).getByRole('group', { name: '工程で絞り込み' }));
    expect(within(pane).queryByRole('heading', { name: '工程' })).not.toBeInTheDocument();
    expect(within(pane).queryByRole('heading', { name: query ? '部品' : '機種' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '一覧を開閉' }));
    expect(left).not.toBeVisible();
    expect(screen.getAllByRole('link', { name: '作る・直す' })).toHaveLength(1);
  });

  it('creates a named blank document and navigates to its editor', async () => {
    mocks.blank.mockResolvedValue({ id: 'new-document' });
    render(<MemoryRouter><Routes><Route path="/" element={<ProcedureManualBlankDialog processes={processes} modelCode="" processId="" onClose={vi.fn()} />} /><Route path="/kiosk/assembly/procedure-documents/:id/edit" element={<EditorLocation />} /></Routes></MemoryRouter>);
    expect(screen.getByRole('button', { name: '作成してエディタへ' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '名前を直接入力' }));
    fireEvent.change(screen.getByLabelText('要領書名'), { target: { value: '  新規要領書  ' } });
    fireEvent.click(screen.getByRole('button', { name: '作成してエディタへ' }));
    expect(await screen.findByText('新規エディタ')).toBeInTheDocument();
    expect(mocks.blank).toHaveBeenCalledExactlyOnceWith('新規要領書', undefined);
  });

  it('builds the name from normalized model, master process and supplement, then assigns and opens the editor', async () => {
    const allProcesses = [...processes,
      { id: 'machining', parentId: null, name: '加工', sortOrder: 2 },
      { id: 'cutting', parentId: 'machining', name: '切削', sortOrder: 0 },
      { id: 'grinding', parentId: 'machining', name: '研削', sortOrder: 1 }
    ];
    mocks.blank.mockResolvedValue({ id: 'new-document' });
    render(<MemoryRouter><Routes><Route path="/" element={<ProcedureManualBlankDialog processes={allProcesses} modelCode="" processId="" onClose={vi.fn()} />} /><Route path="/kiosk/assembly/procedure-documents/:id/edit" element={<EditorLocation />} /></Routes></MemoryRouter>);
    const dialog = screen.getByRole('dialog', { name: '白紙から作る' });
    fireEvent.change(within(dialog).getByLabelText('型番で検索'), { target: { value: 'ｄｆｄ９' } });
    fireEvent.click(await within(dialog).findByRole('button', { name: /DFD\s*9/ }));
    expect(within(dialog).getByLabelText('名前のプレビュー')).toHaveTextContent('DFD9_組立_組立');
    fireEvent.click(within(dialog).getByRole('button', { name: '加工' }));
    expect(within(dialog).queryByRole('button', { name: '検査' })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '研削' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '圧入' }));
    expect(within(dialog).getByLabelText('名前のプレビュー')).toHaveTextContent('DFD9_加工_研削_圧入');
    fireEvent.click(within(dialog).getByRole('button', { name: '名前を直接入力' }));
    expect(within(dialog).getByLabelText('要領書名')).toHaveValue('DFD9_加工_研削_圧入');
    fireEvent.click(within(dialog).getByRole('button', { name: '名前の組み立てに戻る' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '作成してエディタへ' }));
    expect(await screen.findByText('新規エディタ')).toBeInTheDocument();
    expect(mocks.blank).toHaveBeenCalledExactlyOnceWith('DFD9_加工_研削_圧入', { modelCode: 'DFD9', processId: 'grinding' });
    expect(JSON.parse(screen.getByTestId('editor-state').textContent!)).toMatchObject({ returnTo: '/kiosk/assembly/manuals/workshop?model=DFD9&process=grinding', context: { modelCode: 'DFD9', modelCodeKey: 'DFD9', processId: 'grinding', processName: '加工 › 研削', mode: 'make' } });
  });

  it('shows model search, then processes, then the assigned sequence and missing-publication notice', async () => {
    mocks.detail.mockResolvedValue({
      ...emptyDetail,
      assignments: [{ id: 'missing', modelCode: 'DFD1', modelCodeKey: 'DFD1', processId: 'assembly', sortOrder: 1, label: '検査資料', unavailableReason: 'no_published_revision', resolvedDocumentId: null }],
      sequence: { ...emptyDetail.sequence, documents: [{ orderItemId: 'one', assemblyProcedureDocumentId: 'doc', title: '表示手順', lastApproval: { employeeName: '承認太郎', positionName: '班長', approvedAt: '2026-10-05T09:00:00Z' } }] }
    });
    render(<MemoryRouter><ProcedureManualBrowser /></MemoryRouter>);
    expect(await screen.findByRole('button', { name: 'DFD1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '組立' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('機種検索'), { target: { value: 'ｄｆｄ１' } });
    expect(screen.queryByRole('button', { name: 'DFD2' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /DFD\s*1/ }));
    fireEvent.click(await screen.findByRole('button', { name: '組立' }));
    expect(await screen.findByTestId('sequence-viewer')).toHaveTextContent('表示手順');
    expect(screen.getByTestId('sequence-viewer')).toHaveAttribute('data-layout', 'manuals');
    expect(await screen.findByRole('region', { name: '承認・動画' })).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: '工程で絞り込み' })).queryByRole('region', { name: '承認・動画' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: '機種一覧' })).queryByText('検査資料: 公開版なし')).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.getByText('検査資料: 公開版なし')).toBeInTheDocument();
    expect(mocks.detail).toHaveBeenCalledWith('DFD1', 'assembly');
    expect(screen.queryByRole('button', { name: '現在の丸数字へ' })).not.toBeInTheDocument();
    expect(await screen.findByText(/承認: 承認太郎\(班長\)/)).toBeInTheDocument();
  });

  it('shows an empty model list and keeps the workshop link available', async () => {
    mocks.models.mockResolvedValue([]);
    render(<MemoryRouter><ProcedureManualBrowser /></MemoryRouter>);
    expect(await screen.findByText('該当する機種がありません')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '作る・直す' })).toBeInTheDocument();
  });

  it('inherits the model and process query and links to the same workshop context', async () => {
    render(<MemoryRouter initialEntries={['/kiosk/assembly/manuals?model=DFD1&process=inspection']}><ProcedureManualBrowser /></MemoryRouter>);
    await waitFor(() => expect(mocks.detail).toHaveBeenCalledWith('DFD1', 'inspection'));
    expect(screen.getByRole('link', { name: '作る・直す' })).toHaveAttribute('href', '/kiosk/assembly/manuals/workshop?model=DFD1&process=inspection');
  });

  it('offers document choices before a model is entered but waits to add until model and process are ready', async () => {
    render(<ProcedureManualAssignmentDialog modelCode="" processId="assembly" processes={processes} onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByText('まだ割り当てがありません。型番を入れて文書を追加してください')).toBeInTheDocument();
    await screen.findByRole('option', { name: '公開組立手順' });
    expect(screen.getByLabelText('文書')).toBeEnabled();
    fireEvent.change(screen.getByLabelText('文書'), { target: { value: 'assembly:root' } });
    expect(screen.getByRole('button', { name: '追加' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('型番'), { target: { value: 'DFD1' } });
    await waitFor(() => expect(screen.getByRole('button', { name: '追加' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '追加' }));
    expect(screen.getByLabelText('表示名 1')).toHaveAttribute('placeholder', '表示名(任意)');
  });

  it('selects published images and PDFs, reorders them, and saves normalized model and root references', async () => {
    const saved = vi.fn();
    render(<ProcedureManualAssignmentDialog modelCode="ｄｆｄ１" processId="assembly" processes={processes} onClose={vi.fn()} onSaved={saved} />);
    const dialog = screen.getByRole('dialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '追加' })).toBeDisabled());
    await screen.findByRole('option', { name: '公開組立手順' });
    expect(screen.queryByRole('option', { name: '下書き手順' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: '改版中の旧公開手順' })).toHaveValue('assembly:root-old');
    await waitFor(() => expect(screen.getByLabelText('文書')).toBeEnabled());
    fireEvent.change(screen.getByLabelText('文書'), { target: { value: 'assembly:root' } });
    fireEvent.click(screen.getByRole('button', { name: '追加' }));
    fireEvent.change(screen.getByLabelText('文書'), { target: { value: 'pdf:pdf' } });
    fireEvent.click(screen.getByRole('button', { name: '追加' }));
    fireEvent.click(screen.getByRole('button', { name: '上へ 2' }));
    fireEvent.change(screen.getByLabelText('表示名 1'), { target: { value: '検査' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith('DFD1', 'assembly', {
      modelCode: 'ｄｆｄ１', assignments: [
        { kioskDocumentId: 'pdf', assemblyProcedureDocumentId: null, sortOrder: 0, label: '検査' },
        { kioskDocumentId: null, assemblyProcedureDocumentId: 'root', sortOrder: 1, label: null }
      ]
    }));
    expect(saved).toHaveBeenCalledWith('DFD1', 'assembly');
  });

  it.each(['PART', 'MODEL'] as const)('offers never-published drafts only for PART processes (selected=%s)', async subjectKind => {
    const allProcesses = [...processes, { ...processes[1], id: 'cutting', name: '切削', subjectKind: 'PART' as const }];
    mocks.documents.mockResolvedValue([
      { id: 'initial', revisionRootId: 'initial', revisionNumber: 1, name: '初版', status: 'draft', isActive: true, publishedAt: null },
      { id: 'legacy', name: '旧形式下書き', status: 'draft', isActive: true },
      { id: 'inactive', name: '無効下書き', status: 'draft', isActive: false },
      { id: 'v3', revisionRootId: 'root', revisionNumber: 3, supersedesDocumentId: 'v2', name: '改版中', status: 'draft', isActive: true }
    ]);
    mocks.history.mockImplementation(async (id: string) => id === 'v3' ? [{ id: 'v2', revisionRootId: 'root', name: '旧公開版', status: 'published', isActive: true }] : []);
    render(<ProcedureManualAssignmentDialog modelCode="PART-1" processId={subjectKind === 'PART' ? 'cutting' : 'assembly'} processes={allProcesses} onClose={vi.fn()} onSaved={vi.fn()} />);
    await screen.findByRole('option', { name: '旧公開版' });
    expect(screen.queryByRole('option', { name: '初版（下書き）' }) !== null).toBe(subjectKind === 'PART');
    expect(screen.queryByRole('option', { name: '旧形式下書き（下書き）' }) !== null).toBe(subjectKind === 'PART');
    expect(screen.queryByRole('option', { name: /無効下書き|改版中（下書き）/ })).not.toBeInTheDocument();
    if (subjectKind === 'PART') {
      fireEvent.change(screen.getByLabelText('文書'), { target: { value: 'assembly:initial' } });
      fireEvent.click(screen.getByRole('button', { name: '追加' }));
      fireEvent.click(screen.getByRole('button', { name: '保存' }));
      await waitFor(() => expect(mocks.save).toHaveBeenCalledWith('PART-1', 'cutting', { modelCode: 'PART-1', assignments: [{ assemblyProcedureDocumentId: 'initial', kioskDocumentId: null, sortOrder: 0, label: null }] }));
    }
  });

  it('updates draft choices when switching from a PART to a MODEL process', async () => {
    render(<ProcedureManualAssignmentDialog modelCode="PART-1" processId="cutting" processes={[...processes, { ...processes[1], id: 'cutting', name: '切削', subjectKind: 'PART' }]} onClose={vi.fn()} onSaved={vi.fn()} />);
    await screen.findByRole('option', { name: '下書き手順（下書き）' });
    fireEvent.change(screen.getByLabelText('工程'), { target: { value: 'assembly' } });
    await screen.findByRole('option', { name: '公開組立手順' });
    expect(screen.queryByRole('option', { name: '下書き手順（下書き）' })).not.toBeInTheDocument();
  });

  it('reorders and renames an automatically assigned unpublished DRAFT alongside a published document', async () => {
    mocks.detail.mockResolvedValue({ ...emptyDetail, assignments: [
      { kioskDocumentId: null, assemblyProcedureDocumentId: 'root', sortOrder: 0, label: '公開組立手順' },
      { kioskDocumentId: null, assemblyProcedureDocumentId: 'draft', sortOrder: 1, label: '自動追加の下書き', unavailableReason: 'no_published_revision' }
    ] });
    const saved = vi.fn();
    render(<ProcedureManualAssignmentDialog modelCode="DFD1" processId="assembly" processes={processes} onClose={vi.fn()} onSaved={saved} />);
    await waitFor(() => expect(screen.getByRole('button', { name: '上へ 2' })).toBeEnabled());
    expect(screen.queryByRole('option', { name: '下書き手順' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '上へ 2' }));
    fireEvent.change(screen.getByLabelText('表示名 1'), { target: { value: '下書きの表示名を変更' } });
    fireEvent.change(screen.getByLabelText('表示名 2'), { target: { value: '公開手順の表示名を変更' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(saved).toHaveBeenCalledWith('DFD1', 'assembly'));
    expect(mocks.save).toHaveBeenCalledWith('DFD1', 'assembly', { modelCode: 'DFD1', assignments: [
      { kioskDocumentId: null, assemblyProcedureDocumentId: 'draft', sortOrder: 0, label: '下書きの表示名を変更' },
      { kioskDocumentId: null, assemblyProcedureDocumentId: 'root', sortOrder: 1, label: '公開手順の表示名を変更' }
    ] });
  });

  it('keeps the dialog open and displays a permission message after a 403 save', async () => {
    mocks.save.mockRejectedValue({ isAxiosError: true, response: { status: 403 } });
    const saved = vi.fn();
    render(<ProcedureManualAssignmentDialog modelCode="DFD1" processId="assembly" processes={processes} onClose={vi.fn()} onSaved={saved} />);
    await waitFor(() => expect(screen.getByRole('button', { name: '保存' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('権限がありません');
    expect(saved).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
