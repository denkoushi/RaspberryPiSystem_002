import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { mocks, photo, pressShelfWord, setupMaterialShelfTests, text } from './procedure-material-shelf-test-fixtures';
import { ProcedureManualWorkshop } from './ProcedureManualWorkshop';
import { ProcedureMaterialShelfDialog } from './ProcedureMaterialShelfDialog';

describe('procedure material shelf candidates and photos', () => {
  setupMaterialShelfTests();

  it('disables knowledge text and imports only the latest selected photo in replacement mode', async () => {
    mocks.knowledge.mockResolvedValue({ enabled: true, items: [
      { candidateKey: 'knowledge:text', kind: 'TEXT', title: '文章候補', preview: '文章', sourceLabel: 'Chat 投稿', alreadyImported: false },
      { candidateKey: 'knowledge:first', kind: 'PHOTO', imageId: 'first', title: '写真候補1', preview: '', sourceLabel: 'Chat 投稿', alreadyImported: false },
      { candidateKey: 'knowledge:second', kind: 'PHOTO', imageId: 'second', title: '写真候補2', preview: '', sourceLabel: 'Chat 投稿', alreadyImported: false }
    ] });
    render(<ProcedureMaterialShelfDialog mode="replace" onClose={vi.fn()} onSelect={vi.fn()} />);
    await screen.findAllByRole('checkbox', { name: 'DFD1 組立' });
    fireEvent.click(screen.getByRole('tab', { name: 'ナレッジから' }));
    expect(await screen.findByRole('checkbox', { name: '文章候補' })).toBeDisabled();
    const first = screen.getByRole('checkbox', { name: '写真候補1' });
    const second = screen.getByRole('checkbox', { name: '写真候補2' });
    fireEvent.click(first);
    fireEvent.click(second);
    expect(first).not.toBeChecked();
    expect(second).toBeChecked();
    expect(screen.getByRole('status', { name: '選択中の素材' })).toHaveTextContent('1 件を選択中');
    fireEvent.click(screen.getByRole('button', { name: '棚に取り込む' }));
    await waitFor(() => expect(mocks.importKnowledge).toHaveBeenCalledExactlyOnceWith(['knowledge:second']));
    await waitFor(() => expect(screen.getByRole('tab', { name: /^未配置/ })).toHaveAttribute('aria-selected', 'true'));
  });
  it('lists, searches, selects knowledge text/photo and imports them into unplaced materials', async () => {
    const candidates = [
      { candidateKey: 'knowledge:text', kind: 'TEXT', title: 'Chat 素材', summary: '整理した要約', preview: '投稿本文', sourceLabel: 'Chat 投稿', alreadyImported: false },
      { candidateKey: 'knowledge:photo', kind: 'PHOTO', imageId: 'image-1', title: '手順写真', preview: '写真の説明', sourceLabel: '手順書: 組立', alreadyImported: false },
      { candidateKey: 'knowledge:old', kind: 'TEXT', title: '古い素材', preview: '保存済み', sourceLabel: 'Chat 投稿', alreadyImported: true },
    ];
    mocks.knowledge.mockResolvedValue({ enabled: true, items: candidates });
    mocks.list.mockResolvedValueOnce([]).mockResolvedValue([{ ...text, origin: 'KNOWLEDGE', text: '取り込んだ本文' }]);
    const onSelect = vi.fn();
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} onSelect={onSelect} />);
    await screen.findByText('見つかりません');
    fireEvent.click(screen.getByRole('tab', { name: /^ナレッジから/ }));
    expect(await screen.findByText('投稿本文')).toBeInTheDocument();
    expect(screen.getByText('整理した要約')).toBeInTheDocument();
    expect(await screen.findByRole('img', { name: '手順写真' })).toBeInTheDocument();
    expect(mocks.knowledgeThumbnail).toHaveBeenCalledWith('image-1');
    expect(screen.getByText('手順書: 組立')).toBeInTheDocument();
    expect(screen.getByText('写真の説明')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '古い素材' })).toBeDisabled();
    expect(screen.getByText(/取込済み/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '棚に取り込む' })).not.toBeInTheDocument();
    await screen.findByRole('checkbox', { name: 'Chat 素材' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chat 素材' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '手順写真' }));
    fireEvent.click(screen.getByRole('button', { name: '棚に取り込む' }));
    expect(await screen.findByText('取り込んだ本文')).toBeInTheDocument();
    expect(mocks.importKnowledge).toHaveBeenCalledExactlyOnceWith(['knowledge:text', 'knowledge:photo']);
    expect(screen.getByRole('tab', { name: /^未配置/ })).toHaveAttribute('aria-selected', 'true');
    expect(within(screen.getByLabelText('素材一覧')).getByText('ナレッジ')).toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '現在ページに配置' })).not.toBeInTheDocument();
  });
  it('lists and searches processing photos, imports multiple selections and shows provenance in the shelf', async () => {
    const candidates = [
      { candidateKey: 'work:first', partNumber: 'DFD1', shootingTarget: '外径', step: 1, memo: '公開メモ', assetId: 'asset-1', alreadyImported: false },
      { candidateKey: 'work:second', partNumber: 'DFD1', shootingTarget: '内径', step: 2, memo: '', assetId: 'asset-2', alreadyImported: false },
      { candidateKey: 'work:old', partNumber: 'DFD2', shootingTarget: '外径', step: 3, memo: '以前の写真', assetId: 'asset-3', alreadyImported: true },
    ];
    mocks.workInstructions.mockResolvedValue({ items: candidates });
    const material = { ...photo, origin: 'WORK_INSTRUCTION', subjectHint: 'DFD1 外径 手順1', workInstructionRef: {
      rowId: 'row', sourceVersionId: 'version', step: 1, assetId: 'asset-1', partNumber: 'DFD1', shootingTarget: '外径', memo: '保存メモ' } };
    mocks.list.mockResolvedValueOnce([]).mockResolvedValue([material]);
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} onSelect={vi.fn()} />);
    await screen.findByText('見つかりません');
    fireEvent.click(screen.getByRole('tab', { name: '加工の写真' }));
    expect(await screen.findByText('公開メモ')).toBeInTheDocument();
    expect(await screen.findByRole('img', { name: 'DFD1 外径 手順 1' })).toBeInTheDocument();
    expect(mocks.workInstructionThumbnail).toHaveBeenCalledWith('asset-1');
    expect(mocks.knowledgeThumbnail).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^DFD2/ }));
    expect(screen.getByRole('checkbox', { name: 'DFD2 外径 手順 3' })).toBeDisabled();
    expect(screen.getByText(/取込済み/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '棚に取り込む' })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'DFD1 外径 手順 1' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'DFD1 内径 手順 2' }));
    fireEvent.click(screen.getByRole('button', { name: '棚に取り込む' }));
    expect(await screen.findByText('保存メモ')).toBeInTheDocument();
    expect(mocks.importWorkInstructions).toHaveBeenCalledExactlyOnceWith([
      { candidateKey: 'work:first', partNumber: 'DFD1', shootingTarget: '外径' },
      { candidateKey: 'work:second', partNumber: 'DFD1', shootingTarget: '内径' },
    ]);
    expect(screen.getByRole('tab', { name: /^未配置/ })).toHaveAttribute('aria-selected', 'true');
    expect(within(screen.getByLabelText('素材一覧')).getByText('加工')).toBeInTheDocument();
    expect(await screen.findByText('DFD1 外径 · 手順 1')).toBeInTheDocument();
    expect(mocks.list.mock.calls.slice(3).map(([request]) => request)).toEqual([{ state: 'unplaced', q: '', limit: 500 }]);
  });
  it('caps processing-photo selection at 50 even when selecting imports for replacement', async () => {
    mocks.list.mockResolvedValue([]);
    mocks.workInstructions.mockResolvedValue({ items: Array.from({ length: 51 }, (_, index) => ({
      candidateKey: `work:${index}`, partNumber: 'DFD1', shootingTarget: '外径', step: index + 1, memo: '', assetId: `asset-${index}`, alreadyImported: false,
    })) });
    render(<ProcedureMaterialShelfDialog mode="replace" onClose={vi.fn()} onSelect={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: '加工の写真' }));
    const checks = await screen.findAllByRole('checkbox');
    for (const check of checks.slice(0, 50)) fireEvent.click(check);
    expect(checks[50]).toBeDisabled();
    expect(checks[0]).toBeEnabled();
    expect(screen.getByRole('status', { name: '選択中の素材' })).toHaveTextContent('50 件を選択中');
    fireEvent.click(checks[0]);
    expect(checks[50]).toBeEnabled();
  });
  it('shows processing-photo import failures and write permission errors without switching tabs', async () => {
    mocks.list.mockResolvedValue([]);
    mocks.workInstructions.mockResolvedValue({ items: [{ candidateKey: 'work:first', partNumber: 'DFD1', shootingTarget: '外径', step: 1, memo: '', assetId: 'asset', alreadyImported: false }] });
    mocks.importWorkInstructions.mockResolvedValueOnce({ imported: 0, duplicate: 0, failed: [{ candidateKey: 'work:first', reason: '写真がありません' }] })
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 403 } });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: '加工の写真' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'DFD1 外径 手順 1' }));
    fireEvent.click(screen.getByRole('button', { name: '棚に取り込む' }));
    expect(await screen.findByText('写真がありません')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '加工の写真' })).toHaveAttribute('aria-selected', 'true');
    expect(mocks.workInstructions).toHaveBeenCalledOnce();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'DFD1 外径 手順 1' }));
    fireEvent.click(screen.getByRole('button', { name: '棚に取り込む' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('権限がありません');
  });
  it('shows a short disabled message in the knowledge tab without image requests', async () => {
    mocks.list.mockResolvedValue([]);
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /^ナレッジから/ }));
    expect(await screen.findByText('ナレッジ機能は無効です')).toBeInTheDocument();
    expect(mocks.knowledgeThumbnail).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '棚に取り込む' })).not.toBeInTheDocument();
  });
  it('fetches only visible knowledge photos and retains their URLs on tab switch', async () => {
    const observers: Array<{ notify: () => void }> = [];
    vi.stubGlobal('IntersectionObserver', class {
      observe = vi.fn(); disconnect = vi.fn();
      constructor(callback: IntersectionObserverCallback) {
        observers.push({ notify: () => callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) });
      }
    });
    mocks.list.mockResolvedValue([]);
    mocks.knowledge.mockResolvedValue({ enabled: true, items: ['first', 'offscreen'].map((id) => ({ candidateKey: id, kind: 'PHOTO', imageId: id, title: id, preview: '', sourceLabel: 'Chat 投稿', alreadyImported: false })) });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /^ナレッジから/ }));
    await waitFor(() => expect(observers).toHaveLength(2));
    expect(mocks.knowledgeThumbnail).not.toHaveBeenCalled();
    act(() => observers[0]!.notify());
    await screen.findByRole('img', { name: 'first' });
    expect(mocks.knowledgeThumbnail).toHaveBeenCalledExactlyOnceWith('first');
    fireEvent.click(screen.getByRole('tab', { name: /^未配置/ }));
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });
  it('switches 6/4/3 columns and remembers the terminal size, including unavailable storage', async () => {
    const view = render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await screen.findByText(/締付手順/);
    expect(screen.getByRole('list')).toHaveStyle({ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' });
    fireEvent.click(screen.getByRole('button', { name: '小' }));
    expect(screen.getByRole('list')).toHaveStyle({ gridTemplateColumns: 'repeat(6, minmax(0, 1fr))' });
    fireEvent.click(screen.getByRole('button', { name: '大' }));
    expect(screen.getByRole('list')).toHaveStyle({ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' });
    view.unmount();
    const next = render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: '大' })).toHaveAttribute('aria-pressed', 'true');
    next.unmount();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: '中' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '小' }));
    expect(screen.getByRole('button', { name: '小' })).toHaveAttribute('aria-pressed', 'true');
    vi.restoreAllMocks();
  });
  it('places multiple materials in selection order and retains only unplaced selections after a failure', async () => {
    let finishFirst: () => void = () => undefined;
    const onSelect = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { finishFirst = resolve; })).mockRejectedValueOnce(new Error('写真の配置に失敗')).mockResolvedValueOnce(undefined);
    const onClose = vi.fn();
    render(<ProcedureMaterialShelfDialog onClose={onClose} onSelect={onSelect} />);
    const checks = await screen.findAllByRole('checkbox', { name: 'DFD1 組立' });
    fireEvent.click(checks[0]); fireEvent.click(checks[1]);
    expect(screen.getByRole('status', { name: '選択中の素材' })).toHaveTextContent('2 件を選択中');
    fireEvent.click(screen.getByRole('button', { name: '現在ページに配置' }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(text);
    await act(async () => finishFirst());
    expect(await screen.findByRole('alert')).toHaveTextContent('写真の配置に失敗');
    expect(onSelect).toHaveBeenNthCalledWith(2, photo);
    expect(screen.getByRole('status', { name: '選択中の素材' })).toHaveTextContent('1 件を選択中');
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '現在ページに配置' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onSelect).toHaveBeenNthCalledWith(3, photo);
  });
  it('fetches the original only on zoom, then closes only the lightbox on Escape', async () => {
    const onClose = vi.fn();
    render(<ProcedureMaterialShelfDialog onClose={onClose} />);
    const zoom = await screen.findByRole('button', { name: '手順.pngを原寸表示' });
    await waitFor(() => expect(zoom).toBeEnabled());
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.thumbnail).toHaveBeenCalledOnce();
    fireEvent.click(zoom);
    const lightbox = screen.getByRole('dialog', { name: '素材の原寸表示' });
    expect(within(lightbox).getByRole('status')).toHaveTextContent('読込中…');
    await within(lightbox).findByRole('img');
    expect(within(lightbox).getByRole('img')).toHaveAttribute('src', 'blob:photo');
    expect(within(lightbox).getByRole('img')).toHaveClass('max-w-none');
    expect(mocks.file).toHaveBeenCalledOnce();
    fireEvent.click(within(lightbox).getByRole('button', { name: '閉じる' }));
    expect(screen.queryByRole('dialog', { name: '素材の原寸表示' })).not.toBeInTheDocument();
    fireEvent.click(zoom);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '素材の原寸表示' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: '素材' })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
  it.each(['material', 'knowledge', 'work'] as const)('reuses %s thumbnails across bundles, search and tabs, fetching originals only on zoom', async (source) => {
    mocks.list.mockResolvedValue([photo]);
    mocks.knowledge.mockResolvedValue({ enabled: true, items: [{ candidateKey: 'knowledge:photo', kind: 'PHOTO', imageId: 'image-1', title: 'DFD1 写真', preview: '', sourceLabel: 'Chat 投稿', alreadyImported: false }] });
    mocks.workInstructions.mockResolvedValue({ items: [{ candidateKey: 'work:photo', partNumber: 'DFD1', shootingTarget: '外径', step: 1, memo: '', assetId: 'asset-1', alreadyImported: false }] });
    const tab = source === 'material' ? /^未配置/ : source === 'knowledge' ? /^ナレッジから/ : /^加工の写真/;
    const title = source === 'material' ? '手順.png' : source === 'knowledge' ? 'DFD1 写真' : 'DFD1 外径 手順 1';
    const thumbnail = source === 'material' ? mocks.thumbnail : source === 'knowledge' ? mocks.knowledgeThumbnail : mocks.workInstructionThumbnail;
    const original = source === 'material' ? mocks.file : source === 'knowledge' ? mocks.knowledgeImage : mocks.workInstructionImage;
    const view = render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await screen.findByRole('img', { name: '手順.png' });
    fireEvent.click(screen.getByRole('tab', { name: tab }));
    await screen.findByRole('img', { name: title });
    if (source !== 'knowledge') {
      fireEvent.click(screen.getByRole('button', { name: /^DFD1/, expanded: true }));
      expect(screen.queryByRole('img', { name: title })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /^DFD1/, expanded: false }));
      await screen.findByRole('img', { name: title });
    }
    await pressShelfWord('すべて', 'DFD1');
    fireEvent.click(screen.getByRole('tab', { name: tab }));
    await screen.findByRole('img', { name: title });
    fireEvent.click(screen.getByRole('tab', { name: source === 'material' ? /^ナレッジから/ : /^未配置/ }));
    await waitFor(() => expect(screen.queryByRole('img', { name: title })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('tab', { name: tab }));
    await screen.findByRole('img', { name: title });
    expect(thumbnail).toHaveBeenCalledOnce(); expect(original).not.toHaveBeenCalled();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: `${title}を原寸表示` }));
    const lightbox = screen.getByRole('dialog', { name: '素材の原寸表示' });
    await within(lightbox).findByRole('img');
    expect(original).toHaveBeenCalledOnce();
    view.unmount(); expect(URL.revokeObjectURL).toHaveBeenCalled();
  });
  it('shows original-image failures and ignores a response after closing the lightbox', async () => {
    mocks.file.mockRejectedValueOnce(new Error('failed'));
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await screen.findByRole('img', { name: '手順.png' });
    fireEvent.click(screen.getByRole('button', { name: '手順.pngを原寸表示' }));
    const lightbox = screen.getByRole('dialog', { name: '素材の原寸表示' });
    expect(await within(lightbox).findByRole('alert')).toHaveTextContent('写真を取得できません');
    fireEvent.click(within(lightbox).getByRole('button', { name: '閉じる' }));
    let finish!: (blob: Blob) => void;
    mocks.file.mockImplementationOnce(() => new Promise<Blob>((resolve) => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: '手順.pngを原寸表示' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    const count = vi.mocked(URL.createObjectURL).mock.calls.length;
    await act(async () => { finish(new Blob(['original'])); });
    expect(URL.createObjectURL).toHaveBeenCalledTimes(count);
    expect(screen.queryByRole('dialog', { name: '素材の原寸表示' })).not.toBeInTheDocument();
  });
  it('shows write permission errors near the action controls', async () => {
    mocks.ingest.mockRejectedValue({ isAxiosError: true, response: { status: 403 } });
    localStorage.setItem('procedure-manuals-list-open', 'true'); render(<MemoryRouter><ProcedureManualWorkshop /></MemoryRouter>); fireEvent.click(screen.getByRole('button', { name: /^素材/ }));
    await screen.findByRole('button', { name: '今すぐ取り込む' });
    fireEvent.click(screen.getByRole('button', { name: '今すぐ取り込む' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('権限がありません');
  });
});
