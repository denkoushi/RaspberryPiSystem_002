import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { useShelfResources } from './procedure-material-shelf-search';
import { mocks, photo, setupMaterialShelfTests, text } from './procedure-material-shelf-test-fixtures';
import { ProcedureManualWorkshop } from './ProcedureManualWorkshop';
import { ProcedureMaterialShelfDialog } from './ProcedureMaterialShelfDialog';

describe('procedure material shelf bundles and ingestion', () => {
  setupMaterialShelfTests();

  it('searches all five tabs with the shared keyboard and keeps the query when it closes', async () => {
    mocks.list.mockImplementation(async ({ state, origin }) => [{
      ...photo, id: origin ?? state, origin: origin ?? 'GMAIL', subjectHint: origin ? 'アプリの写真' : state === 'placed' ? '配置済み写真' : 'メールの写真',
      partNumber: 'P-1', partName: '部品', machineNames: origin ? ['ＤＢ'] : [' ｄａ ', 'DB'],
    }]);
    mocks.knowledge.mockResolvedValue({ enabled: true, items: [{
      candidateKey: 'knowledge:candidate', kind: 'TEXT', title: 'ナレッジ候補', body: '取付の手順', preview: '取付の手順',
      sourceLabel: 'Chat', machineNames: ['DA'], alreadyImported: false,
    }] });
    mocks.workInstructions.mockResolvedValue({ items: [{
      candidateKey: 'work:candidate', partNumber: 'P-1', shootingTarget: '外径', step: 1, memo: 'カバーを付ける',
      assetId: 'asset', machineNames: ['DA'], alreadyImported: false,
    }] });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '検索' }));
    expect(screen.getByRole('button', { name: '機種名' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(screen.getByRole('button', { name: 'D', exact: true })).toBeEnabled());
    expect(screen.getByRole('button', { name: 'Z', exact: true })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'D', exact: true }));
    expect(screen.getByRole('tab', { name: /^すべて\s*5$/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: 'B', exact: true })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'A', exact: true }));
    expect(screen.getByRole('tab', { name: /^すべて\s*4$/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^アプリから\s*0$/ })).toBeInTheDocument();
    const list = within(screen.getByLabelText('素材一覧'));
    for (const label of ['未配置', '配置済み', 'ナレッジから', '加工の写真']) expect(list.getByText(label)).toBeInTheDocument();
    const mail = list.getByRole('checkbox', { name: 'メールの写真' }).closest('li')!;
    expect(mail).toHaveTextContent('P-1 部品');
    expect(mail).toHaveTextContent('DA / DB');
    fireEvent.click(screen.getByRole('button', { name: '本文' }));
    fireEvent.click(screen.getByRole('button', { name: 'か', exact: true }));
    expect(screen.getByRole('tab', { name: /^すべて\s*1$/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'キーボードを閉じる' }));
    expect(screen.getByRole('button', { name: '機種名 DA・本文 か' })).toHaveAttribute('aria-expanded', 'false');
    expect(list.getByText('加工の写真')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '横断検索を消す' }));
    expect(screen.queryByRole('tab', { name: /^すべて/ })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^未配置/ })).toHaveAttribute('aria-selected', 'true');
  });
  it('pages through a photo card and places every member in attachment order', async () => {
    const photos = [1, 2, 3].map(photoIndex => ({
      ...photo, id: `app-${photoIndex}`, origin: 'APP', appRef: { photoIndex },
      gmailMessageId: 'app-mail', subjectHint: 'アプリの写真', originalFileName: `写真${photoIndex}.png`, machineNames: ['DA'],
    }));
    const placed = new Set<string>();
    mocks.list.mockImplementation(async ({ state, origin }) => state === 'placed'
      ? photos.filter(({ id }) => placed.has(id)).map(item => ({ ...item, placedAt: '2026-10-06T04:00:00Z' }))
      : origin === 'APP' ? [...photos].reverse().filter(({ id }) => !placed.has(id)) : []);
    const onSelect = vi.fn(async ({ id }: { id: string }) => { placed.add(id); });
    const onClose = vi.fn();
    render(<ProcedureMaterialShelfDialog onClose={onClose} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: '検索' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'D', exact: true })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'D', exact: true }));
    expect(screen.getByRole('tab', { name: /^アプリから\s*1$/ })).toBeInTheDocument();
    const check = screen.getByRole('checkbox', { name: 'アプリの写真' });
    const card = within(check.closest('li')!);
    expect(check).toHaveClass('h-[22px]', 'w-[22px]');
    expect(card.getByText('1/3')).toBeInTheDocument();
    fireEvent.click(card.getByRole('button', { name: '次の写真' }));
    expect(card.getByText('2/3')).toBeInTheDocument();
    expect(check).not.toBeChecked();
    const strip = (await card.findByRole('img', { name: '写真2.png' })).parentElement!.parentElement!.parentElement!;
    Object.defineProperty(strip, 'clientWidth', { value: 200 });
    fireEvent.scroll(strip, { target: { scrollLeft: 400 } });
    expect(card.getByText('3/3')).toBeInTheDocument();
    expect(check).not.toBeChecked();
    fireEvent.click(await card.findByRole('img', { name: '写真3.png' }));
    expect(check).toBeChecked();
    fireEvent.click(card.getByRole('button', { name: '写真3.pngを原寸表示' }));
    expect(check).toBeChecked();
    const lightbox = screen.getByRole('dialog', { name: '素材の原寸表示' });
    await within(lightbox).findByRole('img');
    fireEvent.click(within(lightbox).getByRole('button', { name: '閉じる' }));
    fireEvent.click(card.getByText('アプリの写真'));
    expect(check).not.toBeChecked();
    fireEvent.click(card.getByText('アプリの写真'));
    expect(screen.getByRole('status', { name: '選択中の素材' })).toHaveTextContent('3 件を選択中');
    fireEvent.click(screen.getByRole('button', { name: '現在ページに配置' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onSelect.mock.calls.map(([{ id }]) => id)).toEqual(photos.map(({ id }) => id));
    await waitFor(() => expect(screen.getByRole('tab', { name: /^配置済み\s*1$/ })).toBeInTheDocument());
    expect(screen.getByRole('tab', { name: /^アプリから\s*0$/ })).toBeInTheDocument();
    expect(mocks.list.mock.calls.slice(3).map(([request]) => request)).toEqual([
      { state: 'unplaced', origin: 'APP', q: '', limit: 500 }, { state: 'placed', q: '', limit: 500 },
    ]);
    expect(mocks.knowledge).toHaveBeenCalledOnce();
    expect(mocks.workInstructions).toHaveBeenCalledOnce();
  });
  it('prefetches processing candidates before opening and retains photos until the owning screen unmounts', async () => {
    function Owner() {
      const resources = useShelfResources();
      const [open, setOpen] = useState(false);
      return <><button onClick={() => setOpen(value => !value)}>toggle shelf</button>{open ? <ProcedureMaterialShelfDialog resources={resources} onClose={() => setOpen(false)} /> : null}</>;
    }
    const view = render(<Owner />);
    await waitFor(() => expect(mocks.workInstructions).toHaveBeenCalledOnce());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('toggle shelf'));
    await waitFor(() => expect(mocks.thumbnail).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByAltText('手順.png')).toHaveAttribute('src', 'blob:photo'));
    fireEvent.click(screen.getByText('toggle shelf'));
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('toggle shelf'));
    await screen.findByAltText('手順.png');
    expect(mocks.thumbnail).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('tab', { name: /^加工の写真/ }));
    await waitFor(() => expect(screen.queryByText('読込中…')).not.toBeInTheDocument());
    expect(mocks.workInstructions).toHaveBeenCalledTimes(2);
    view.unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:photo');
  });
  it('places app photos from their dedicated mail bundle and moves them to placed results', async () => {
    const appPhoto = { ...photo, id: 'app-photo', origin: 'APP', category: '保守', note: '7125 test', location: '工場',
      nameId: null, employeeName: null, gmailMessageId: 'app-mail', subjectHint: '保守・7125 test' };
    let placed = false;
    mocks.list.mockImplementation(async ({ state, origin }) => state === 'placed' ? placed ? [{ ...appPhoto, placedAt: '2026-10-19T04:00:00Z' }] : []
      : origin === 'APP' ? placed ? [] : [appPhoto] : []);
    const onSelect = vi.fn(async () => { placed = true; });
    const onClose = vi.fn();
    render(<ProcedureMaterialShelfDialog onClose={onClose} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('tab', { name: 'アプリから' }));
    const bundle = await screen.findByRole('button', { name: /保守・7125 test 工場 · アプリ/ });
    expect(mocks.list).toHaveBeenCalledWith({ state: 'unplaced', origin: 'APP', q: '', limit: 500 });
    expect(mocks.splits).not.toHaveBeenCalled();
    fireEvent.click(within(bundle).getByRole('button', { name: '束を全部選ぶ' }));
    fireEvent.click(screen.getByRole('button', { name: '現在ページに配置' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(appPhoto);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '配置済み' }));
    expect(await screen.findByRole('checkbox', { name: '保守・7125 test' })).toBeInTheDocument();
  });
  it.each(['place', 'replace'] as const)('hides employee APP materials before editor %s counts and bundles', async mode => {
    const appPhoto = { ...photo, id: 'public', origin: 'APP', nameId: '', gmailMessageId: 'app-mail', subjectHint: '公開素材' };
    mocks.list.mockResolvedValue([
      appPhoto,
      { ...appPhoto, id: 'employee', nameId: '007125', subjectHint: '社員専用素材' },
      { ...appPhoto, id: 'invalid', nameId: 'unknown', subjectHint: '不正な社員番号素材' },
    ]);
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} onSelect={vi.fn()} mode={mode} />);
    fireEvent.click(screen.getByRole('tab', { name: 'アプリから' }));
    expect(await screen.findByRole('checkbox', { name: '公開素材' })).toBeEnabled();
    expect(screen.queryByRole('checkbox', { name: '社員専用素材' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: '不正な社員番号素材' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'アプリから (1)' })).toBeInTheDocument();
    expect(screen.getByLabelText('一致件数')).toHaveTextContent('1 件');
    expect(screen.getByRole('button', { name: /アプリの素材.*1 件/ })).toBeInTheDocument();
    fireEvent.click(within(screen.getByLabelText('素材の絞り込み')).getByRole('button', { name: '写真' }));
    expect(screen.getByRole('tab', { name: /^アプリから/ })).toHaveTextContent('1');
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  });
  it('copies the app note from its bundle so it can be pasted into a text box', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const appPhoto = { ...photo, id: 'app-photo', origin: 'APP', category: '検査', note: '  ボルトを対角に締める\nトルク 25N·m  ', gmailMessageId: 'app-mail', subjectHint: '検査・ボルトを対角に締める' };
    mocks.list.mockImplementation(async ({ state, origin }) => state === 'unplaced' && origin === 'APP' ? [appPhoto] : []);
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} onSelect={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: 'アプリから' }));
    const bundle = await screen.findByRole('button', { name: /^検査・/ });
    fireEvent.click(within(bundle).getByRole('button', { name: 'メモをコピー' }));
    expect(writeText).toHaveBeenCalledExactlyOnceWith('ボルトを対角に締める\nトルク 25N·m');
    expect(await within(bundle).findByRole('button', { name: 'コピーしました' })).toBeInTheDocument();
    expect(bundle).toHaveAttribute('aria-expanded', 'true');
  });
  it('shows no note copy button on mail bundles', async () => {
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} onSelect={vi.fn()} />);
    await screen.findAllByRole('checkbox', { name: 'DFD1 組立' });
    expect(screen.queryByRole('button', { name: 'メモをコピー' })).not.toBeInTheDocument();
  });
  it('discards and restores employee app photos in the workshop while preserving mail bundles with photo filters', async () => {
    const appPhoto = { ...photo, id: 'app-photo', origin: 'APP', nameId: '007125', category: '保守', note: '7125 test', gmailMessageId: 'app-mail', subjectHint: '保守・7125 test' };
    let discarded = false;
    mocks.list.mockImplementation(async ({ state, origin }) => state === 'discarded' ? discarded ? [{ ...appPhoto, discardedAt: '2026-10-19T04:00:00Z' }] : []
      : origin === 'APP' ? discarded ? [] : [appPhoto] : []);
    mocks.discard.mockImplementation(async () => { discarded = true; });
    mocks.restore.mockImplementation(async () => { discarded = false; });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: 'アプリから' }));
    await screen.findByRole('checkbox');
    fireEvent.click(within(screen.getByLabelText('素材の絞り込み')).getByRole('button', { name: '写真' }));
    expect(screen.getByRole('button', { name: /保守・7125 test 007125 · アプリ/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '捨てる' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '素材を捨てる' })).getByRole('button', { name: '捨てる' }));
    await screen.findByText('1 件を捨てました');
    expect(mocks.discard).toHaveBeenCalledExactlyOnceWith('app-photo');
    await waitFor(() => expect(screen.queryByRole('checkbox')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '捨てた素材' }));
    fireEvent.click(await screen.findByRole('button', { name: '戻す' }));
    await waitFor(() => expect(mocks.restore).toHaveBeenCalledExactlyOnceWith('app-photo'));
    await waitFor(() => expect(screen.getByRole('tab', { name: /^アプリから/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('tab', { name: /^アプリから/ }));
    expect(await screen.findByRole('checkbox')).toBeEnabled();
  });
  const splitPages = () => Array.from({ length: 4 }, (_, index) => ({ ...photo, id: `p${index + 1}`,
    subjectHint: `ページ (p${index + 1}/4)`, gmailMessageId: 'same-mail', gmailDedupeKey: `pdf:p${index + 1}` }));
  const splitResult = { status: 'ok', boundaries: [{ beforeId: 'p3', afterId: 'p2', probability: 0.9 }] };
  it('shows a suggestion without splitting, then selects exactly the section pages and can undo', async () => {
    const pages = splitPages();
    mocks.createDocument.mockResolvedValue({ id: 'document', name: 'ページ' });
    mocks.list.mockResolvedValue([{ ...photo, id: 'pdf', kind: 'PDF', subjectHint: 'ページ', gmailDedupeKey: 'pdf' }, ...pages]);
    mocks.splits.mockResolvedValue(splitResult);
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    expect(await screen.findByText('ここで分けますか')).toBeInTheDocument();
    expect(mocks.splits).toHaveBeenCalledExactlyOnceWith(['pdf', 'p1', 'p2', 'p3', 'p4']);
    expect(screen.queryByText('書類 1')).not.toBeInTheDocument();
    const marker = screen.getByText('ここで分けますか').closest('li')!;
    expect(marker).toHaveClass('col-span-full', 'border-dashed', 'border-[#e2b44c]');
    expect(marker.previousElementSibling).toContainElement(screen.getByRole('checkbox', { name: pages[1].subjectHint }));
    expect(marker.nextElementSibling).toContainElement(screen.getByRole('checkbox', { name: pages[2].subjectHint }));
    fireEvent.click(screen.getByRole('button', { name: '分ける' }));
    expect(screen.getByText('書類 1')).toBeInTheDocument(); expect(screen.getByText('書類 2')).toBeInTheDocument();
    const select = screen.getAllByRole('button', { name: 'この 2 枚を選ぶ' });
    fireEvent.click(select[0]);
    expect(screen.getAllByRole('checkbox', { checked: true }).map(item => item.getAttribute('aria-label'))).toEqual(pages.slice(0, 2).map(item => item.subjectHint));
    expect(screen.getByRole('checkbox', { name: 'ページ' })).not.toBeChecked();
    fireEvent.click(select[0]); expect(screen.queryAllByRole('checkbox', { checked: true })).toHaveLength(0);
    fireEvent.click(select[1]);
    expect(screen.getAllByRole('checkbox', { checked: true }).map(item => item.getAttribute('aria-label'))).toEqual(pages.slice(2).map(item => item.subjectHint));
    fireEvent.click(screen.getByRole('button', { name: '分けるのをやめる' }));
    expect(screen.queryByText('書類 1')).not.toBeInTheDocument();
    expect(screen.getByText('ここで分けますか')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '要領書を作る' }));
    await waitFor(() => expect(mocks.createDocument).toHaveBeenCalledWith('pdf'));
  });
  it('dismisses a marker and retains that choice without another request on reopen', async () => {
    mocks.list.mockResolvedValue(splitPages()); mocks.splits.mockResolvedValue(splitResult);
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: '分けない' }));
    expect(screen.queryByText('ここで分けますか')).not.toBeInTheDocument();
    const bundle = screen.getByRole('button', { name: /ページ メール/ });
    fireEvent.click(bundle); fireEvent.click(bundle);
    expect(screen.queryByText('ここで分けますか')).not.toBeInTheDocument();
    expect(mocks.splits).toHaveBeenCalledOnce();
  });
  it('shows the judging chip until suggestions arrive', async () => {
    mocks.list.mockResolvedValue(splitPages());
    let resolve!: (value: unknown) => void;
    mocks.splits.mockReturnValue(new Promise(done => { resolve = done; }));
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    expect(await screen.findByText('区切りを確認中')).toBeInTheDocument();
    await act(async () => resolve(splitResult));
    expect(screen.queryByText('区切りを確認中')).not.toBeInTheDocument();
    expect(screen.getByText('ここで分けますか')).toBeInTheDocument();
  });
  it.each(['disabled', 'unavailable', 'error'])('silently leaves the original bundle on %s', async status => {
    mocks.list.mockResolvedValue(splitPages());
    if (status === 'error') mocks.splits.mockRejectedValue(new Error('unavailable'));
    else mocks.splits.mockResolvedValue({ status, boundaries: [] });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await waitFor(() => expect(mocks.splits).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByText('区切りを確認中')).not.toBeInTheDocument());
    expect(screen.queryByText('ここで分けますか')).not.toBeInTheDocument();
    expect(screen.queryByText('書類 1')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(4);
    expect(screen.queryByRole('button', { name: '次の写真' })).not.toBeInTheDocument();
  });
  it('overlaps API batches for a bundle over 60 items without losing the boundary between batches', async () => {
    const pages = Array.from({ length: 61 }, (_, index) => ({ ...photo, id: `p${index + 1}`,
      subjectHint: `ページ (p${index + 1}/61)`, gmailDedupeKey: `pdf:p${index + 1}` }));
    mocks.list.mockResolvedValue(pages);
    mocks.splits.mockResolvedValueOnce({ status: 'ok', boundaries: [] })
      .mockResolvedValueOnce({ status: 'ok', boundaries: [{ beforeId: 'p61', afterId: 'p60', probability: 0.7 }] });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    expect(await screen.findByText('ここで分けますか')).toBeInTheDocument();
    expect(mocks.splits).toHaveBeenNthCalledWith(1, pages.slice(0, 60).map(page => page.id));
    expect(mocks.splits).toHaveBeenNthCalledWith(2, ['p60', 'p61']);
    fireEvent.click(screen.getByRole('button', { name: '分ける' }));
    expect(screen.getByRole('button', { name: 'この 60 枚を選ぶ' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'この 1 枚を選ぶ' })).toBeInTheDocument();
  });
  it('requests only opened bundles and reuses results after switching tabs', async () => {
    const pages = splitPages();
    mocks.list.mockResolvedValue([...pages, ...pages.map(page => ({ ...page, id: `${page.id}-other`, subjectHint: `別の束 ${page.subjectHint}` }))]);
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await waitFor(() => expect(mocks.splits).toHaveBeenCalledExactlyOnceWith(pages.map(page => page.id)));
    fireEvent.click(screen.getByRole('button', { name: /別の束 ページ メール/ }));
    await waitFor(() => expect(mocks.splits).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('tab', { name: '配置済み' }));
    await screen.findAllByRole('button', { name: /ページ メール/ });
    expect(mocks.splits).toHaveBeenCalledTimes(2);
  });
  it.each(['browse', 'place', 'replace'] as const)('shows a PDF card and creates a document in %s mode', async (mode) => {
    mocks.list.mockResolvedValue([{ ...photo, id: 'pdf', kind: 'PDF', subjectHint: null, originalFileName: '原本.pdf' }]);
    mocks.createDocument.mockResolvedValue({ id: 'created-document', name: '原本' });
    const onSelect = mode === 'browse' ? undefined : vi.fn();
    const onCreatedDocument = vi.fn();
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} onSelect={onSelect} mode={mode === 'replace' ? 'replace' : 'place'} onCreatedDocument={onCreatedDocument} />);
    expect(await screen.findByText('PDF')).toBeInTheDocument();
    expect(screen.getByText('原本.pdf')).toBeInTheDocument();
    const checkbox = screen.getByRole('checkbox', { name: '原本.pdf' });
    if (mode === 'browse') expect(checkbox).toBeEnabled();
    else expect(checkbox).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '要領書を作る' }));
    expect(await screen.findByText('要領書『原本』を作成しました')).toBeInTheDocument();
    expect(mocks.createDocument).toHaveBeenCalledExactlyOnceWith('pdf');
    expect(onCreatedDocument).toHaveBeenCalledExactlyOnceWith('created-document');
    expect(mocks.file).not.toHaveBeenCalled();
    if (onSelect) expect(onSelect).not.toHaveBeenCalled();
  });
  it('shows create errors and disables creation for placed or discarded PDFs', async () => {
    mocks.list.mockImplementation(async ({ state, origin }) => origin ? [] : [
      { ...photo, id: 'pdf', kind: 'PDF',
        ...(state === 'placed' ? { documentId: 'created', placedAt: '2026-10-07T06:00:00Z' } : {}),
        ...(state === 'discarded' ? { discardedAt: '2026-10-07T06:00:00Z' } : {}) },
    ]);
    mocks.createDocument.mockRejectedValue(new Error('failed'));
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: '要領書を作る' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('failed');
    fireEvent.click(screen.getByRole('tab', { name: '配置済み' }));
    expect(await screen.findByRole('button', { name: '要領書を作る' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '配置を取り消す' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '捨てた素材' }));
    expect(await screen.findByRole('button', { name: '要領書を作る' })).toBeDisabled();
  });
  it('opens the shelf from the workshop and reloads only the mail list after mail ingestion', async () => {
    localStorage.setItem('procedure-manuals-list-open', 'true'); render(<MemoryRouter><ProcedureManualWorkshop /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /^素材/ }));
    expect(screen.getByRole('dialog', { name: '素材' })).toBeInTheDocument();
    expect(await screen.findByText(/締付手順/)).toHaveTextContent('三行目');
    expect(await screen.findByRole('img', { name: '手順.png' })).toHaveAttribute('src', 'blob:photo');
    expect(screen.getAllByText('DFD1 組立')).toHaveLength(3);
    expect(mocks.list).toHaveBeenCalledWith({ state: 'unplaced', q: '', limit: 500 });
    fireEvent.click(screen.getByRole('button', { name: '今すぐ取り込む' }));
    expect(await screen.findByText('見つけた 2 通・取込 2件・チェックシート 1件・保存済み 0件・スキップ 1通・再試行 0通・再試行待ち 0通・除外添付 1件')).toBeInTheDocument(); expect(screen.getByText('本文が空で、対応する写真がありません')).toBeInTheDocument();
    expect(screen.queryByText('受信トレイに未読の対象メールがありません')).not.toBeInTheDocument();
    expect(mocks.ingest).toHaveBeenCalledOnce();
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(4));
    expect(mocks.list).toHaveBeenLastCalledWith({ state: 'unplaced', q: '', limit: 500 });
    expect(mocks.knowledge).toHaveBeenCalledOnce();
    expect(mocks.workInstructions).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: '現在ページに配置' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '閉じる' })); expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });
  it('keeps bundle expansion while editing the semantic draft and resets it after switching tabs', async () => {
    mocks.list.mockResolvedValue([
      { ...text, subjectHint: 'DFD1 組立' },
      { ...photo, subjectHint: 'DFD2 組立' },
      { ...photo, id: 'other', subjectHint: '検査' },
    ]);
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    const first = await screen.findByRole('button', { name: /^DFD1 組立/ });
    const second = screen.getByRole('button', { name: /^DFD2 組立/ });
    expect(first).toHaveAttribute('aria-expanded', 'true');
    expect(second).toHaveAttribute('aria-expanded', 'false');
    expect(mocks.file).not.toHaveBeenCalled();
    fireEvent.click(second);
    expect(second).toHaveAttribute('aria-expanded', 'true');
    await screen.findByRole('img', { name: '手順.png' });
    fireEvent.click(first);
    expect(first).toHaveAttribute('aria-expanded', 'false');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'DFD' } });
    expect(await screen.findByRole('button', { name: /^DFD1 組立/ })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: /^DFD2 組立/ })).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('tab', { name: '配置済み' }));
    expect(await screen.findByRole('button', { name: /^DFD1 組立/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /^DFD2 組立/ })).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(screen.getByRole('tab', { name: /^未配置/ }));
    expect(await screen.findByRole('button', { name: /^DFD1 組立/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /^DFD2 組立/ })).toHaveAttribute('aria-expanded', 'false');
  });
  it.each(['unplaced', 'placed'] as const)('adds and removes only selectable cards in a %s bundle without affecting other bundles or expansion', async (tab) => {
    mocks.list.mockResolvedValue([text, photo, { ...photo, id: 'pdf', kind: 'PDF' }, { ...text, id: 'other', subjectHint: '別の束' }]);
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} onSelect={vi.fn()} />);
    await screen.findByRole('button', { name: /^DFD1 組立/ });
    if (tab === 'placed') {
      fireEvent.click(screen.getByRole('tab', { name: '配置済み' }));
      await screen.findByRole('button', { name: /^DFD1 組立/ });
    }
    const otherHeader = await screen.findByRole('button', { name: /^別の束/ });
    fireEvent.click(otherHeader);
    fireEvent.click(screen.getByRole('checkbox', { name: '別の束' }));
    const header = screen.getByRole('button', { name: /^DFD1 組立/ });
    const pick = within(header).getByRole('button', { name: '束を全部選ぶ' });
    fireEvent.click(pick);
    expect(header).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('status', { name: '選択中の素材' })).toHaveTextContent('3 件を選択中');
    const checks = screen.getAllByRole('checkbox', { name: 'DFD1 組立' });
    expect(checks.filter((check) => (check as HTMLInputElement).checked)).toHaveLength(2);
    expect(checks[2]).toBeDisabled();
    fireEvent.click(pick);
    expect(screen.getByRole('status', { name: '選択中の素材' })).toHaveTextContent('1 件を選択中');
    expect(screen.getByRole('checkbox', { name: '別の束' })).toBeChecked();
  });
  it('bulk-selects processing photos within the import limit and excludes imported candidates', async () => {
    mocks.workInstructions.mockResolvedValue({ items: Array.from({ length: 52 }, (_, index) => ({
      candidateKey: `work:${index}`, partNumber: 'DFD1', shootingTarget: '外径', step: index + 1, memo: '', assetId: `asset-${index}`, alreadyImported: index === 0,
    })) });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: '加工の写真' }));
    const header = await screen.findByRole('button', { name: /^DFD1 撮影対象/ });
    expect(mocks.workInstructions).toHaveBeenCalledWith({ q: '', limit: 1000 });
    const pick = within(header).getByRole('button', { name: '束を全部選ぶ' });
    fireEvent.click(pick);
    expect(screen.getByRole('status', { name: '選択中の素材' })).toHaveTextContent('50 件を選択中');
    expect(screen.getByRole('checkbox', { name: 'DFD1 外径 手順 1' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'DFD1 外径 手順 52' })).toBeDisabled();
    fireEvent.click(pick);
    expect(screen.getByRole('status', { name: '選択中の素材' })).toHaveTextContent('0 件を選択中');
  });
  it('hides bundle selection in replacement mode on material and processing tabs', async () => {
    mocks.workInstructions.mockResolvedValue({ items: [{ candidateKey: 'work:1', partNumber: 'DFD1', shootingTarget: '外径', step: 1, memo: '', assetId: 'asset', alreadyImported: false }] });
    render(<ProcedureMaterialShelfDialog mode="replace" onClose={vi.fn()} onSelect={vi.fn()} />);
    await screen.findAllByRole('checkbox');
    expect(screen.queryByRole('button', { name: '束を全部選ぶ' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '加工の写真' }));
    await screen.findByRole('checkbox', { name: 'DFD1 外径 手順 1' });
    expect(screen.queryByRole('button', { name: '束を全部選ぶ' })).not.toBeInTheDocument();
  });
  it('tabs to a closed replacement bundle through the focus trap and toggles it with Enter and Space', async () => {
    const offsetParent = vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) { return this.closest('[hidden]') ? null : this.parentElement; });
    try {
      mocks.list.mockResolvedValue([text, { ...photo, subjectHint: '写真' }]);
      render(<ProcedureMaterialShelfDialog mode="replace" onClose={vi.fn()} onSelect={vi.fn()} />);
      const header = await screen.findByRole('button', { name: /^写真/, expanded: false });
      expect(header).toHaveAttribute('aria-expanded', 'false');
      expect(header).toHaveAttribute('tabindex', '0');
      const first = screen.getByRole('button', { name: '検索' });
      first.focus();
      fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
      expect(header).toHaveFocus();
      fireEvent.keyDown(header, { key: 'Enter' });
      expect(header).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('checkbox', { name: '写真' })).toBeInTheDocument();
      fireEvent.keyDown(header, { key: ' ' });
      expect(header).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('checkbox', { name: '写真' })).not.toBeInTheDocument();
      fireEvent.keyDown(header, { key: 'Tab' });
      expect(first).toHaveFocus();
      fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
      fireEvent.keyDown(header, { key: ' ' });
      expect(header).toHaveAttribute('aria-expanded', 'true');
      fireEvent.keyDown(header, { key: 'Enter' });
      expect(header).toHaveAttribute('aria-expanded', 'false');
    } finally {
      offsetParent.mockRestore();
    }
  });
  it('keeps expansion independent for file bases and the literal missing-hint label', async () => {
    mocks.list.mockResolvedValue([text, { ...photo, subjectHint: 'ヒントなし' }, { ...photo, id: 'missing', subjectHint: null }]);
    render(<ProcedureMaterialShelfDialog mode="replace" onClose={vi.fn()} onSelect={vi.fn()} />);
    const headers = await screen.findAllByRole('button', { name: /^(ヒントなし|手順)/ });
    expect(headers).toHaveLength(2);
    fireEvent.click(headers[0]);
    expect(headers[0]).toHaveAttribute('aria-expanded', 'true');
    expect(headers[1]).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(headers[1]);
    fireEvent.click(headers[0]);
    expect(headers[0]).toHaveAttribute('aria-expanded', 'false');
    expect(headers[1]).toHaveAttribute('aria-expanded', 'true');
  });
  it('shows each attachment warning below its message reason and leaves empty warnings blank', async () => {
    const reason = '本文が空で、対応する写真・動画がありません';
    const unsupported = 'ハンドル2.png (image/x-png): 対応外の添付';
    const oversized = '写真.jpg: 10 MB超過';
    const otherReason = '送信元のドメインが許可されていません';
    mocks.ingest.mockResolvedValue({ scanned: 2, processed: 2, saved: 0, checkSheets: 0, duplicate: 0, skipped: 2, retryable: 0, deferred: 0, skippedAttachments: 2, errors: [], messages: [
      { messageId: 'unsupported', reason, warnings: [unsupported, oversized] },
      { messageId: 'sender', reason: otherReason, warnings: [] },
    ] });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '今すぐ取り込む' }));
    const reasonLine = await screen.findByText(reason);
    expect(reasonLine.nextElementSibling).toHaveTextContent(unsupported);
    expect(reasonLine.nextElementSibling?.nextElementSibling).toHaveTextContent(oversized);
    expect(screen.getByText(unsupported).tagName).toBe('P');
    expect(screen.getByText(oversized).tagName).toBe('P');
    const otherReasonLine = screen.getByText(otherReason);
    expect(otherReasonLine.nextElementSibling).toBeNull();
    expect(otherReasonLine.parentElement).not.toHaveTextContent(unsupported);
  });
  it('shows warnings for saved messages without a reason', async () => {
    const warning = '手順.heic (image/heic): 対応外の添付';
    mocks.ingest.mockResolvedValue({ scanned: 1, processed: 1, saved: 1, checkSheets: 0, duplicate: 0, skipped: 0, retryable: 0, deferred: 0, skippedAttachments: 1, errors: [], messages: [
      { messageId: 'saved', status: 'saved', warnings: [warning] },
    ] });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '今すぐ取り込む' }));
    expect(await screen.findByText(warning)).toBeInTheDocument();
  });
  it('shows a no-unread-mail message when ingestion finds no messages', async () => {
    mocks.ingest.mockResolvedValue({ scanned: 0, processed: 0, saved: 0, checkSheets: 0, duplicate: 0, skipped: 0, retryable: 0, deferred: 0, skippedAttachments: 0, errors: [], messages: [] });
    render(<ProcedureMaterialShelfDialog isOpen onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '今すぐ取り込む' }));
    expect(await screen.findByText('受信トレイに未読の対象メールがありません')).toBeInTheDocument();
    expect(screen.getByText('見つけた 0 通・取込 0件・チェックシート 0件・保存済み 0件・スキップ 0通・再試行 0通・再試行待ち 0通・除外添付 0件')).toBeInTheDocument();
  });
  it('shows deferred counts without a no-unread-mail message when messages were found', async () => {
    mocks.ingest.mockResolvedValue({ scanned: 2, processed: 0, saved: 0, checkSheets: 0, duplicate: 0, skipped: 0, retryable: 0, deferred: 2, skippedAttachments: 0, errors: [], messages: [] });
    render(<ProcedureMaterialShelfDialog isOpen onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '今すぐ取り込む' }));
    expect(await screen.findByText('見つけた 2 通・取込 0件・チェックシート 0件・保存済み 0件・スキップ 0通・再試行 0通・再試行待ち 2通・除外添付 0件')).toBeInTheDocument();
    expect(screen.queryByText('受信トレイに未読の対象メールがありません')).not.toBeInTheDocument();
  });
  it('fetches only visible photos once, disconnects on shelf close and revokes URLs on screen departure', async () => {
    const observers: Array<{ notify: (visible: boolean) => void; observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> = [];
    vi.stubGlobal('IntersectionObserver', class {
      observe = vi.fn();
      disconnect = vi.fn();
      constructor(callback: IntersectionObserverCallback) {
        observers.push({ notify: (visible) => callback([{ isIntersecting: visible } as IntersectionObserverEntry], this as unknown as IntersectionObserver), observe: this.observe, disconnect: this.disconnect });
      }
    });
    mocks.list.mockResolvedValue([photo, { ...photo, id: 'offscreen', originalFileName: '範囲外.png' }]);
    localStorage.setItem('procedure-manuals-list-open', 'true'); const view = render(<MemoryRouter><ProcedureManualWorkshop /></MemoryRouter>); fireEvent.click(screen.getByRole('button', { name: /^素材/ }));
    await waitFor(() => expect(observers).toHaveLength(2));
    expect(observers[0]!.observe).toHaveBeenCalledOnce();
    expect(mocks.thumbnail).not.toHaveBeenCalled();
    act(() => { observers[0]!.notify(false); });
    expect(mocks.thumbnail).not.toHaveBeenCalled();
    act(() => { observers[0]!.notify(true); observers[0]!.notify(true); });
    expect(await screen.findByRole('img', { name: '手順.png' })).toBeInTheDocument();
    expect(mocks.thumbnail).toHaveBeenCalledExactlyOnceWith('photo');
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
    expect(observers.every((observer) => observer.disconnect.mock.calls.length > 0)).toBe(true);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    view.unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:photo');
  });
  it('does not create an object URL if a photo response arrives after screen departure', async () => {
    let resolve: (blob: Blob) => void = () => undefined;
    mocks.thumbnail.mockReturnValue(new Promise<Blob>((done) => { resolve = done; }));
    mocks.list.mockResolvedValue([photo]);
    localStorage.setItem('procedure-manuals-list-open', 'true'); const view = render(<MemoryRouter><ProcedureManualWorkshop /></MemoryRouter>); fireEvent.click(screen.getByRole('button', { name: /^素材/ }));
    await waitFor(() => expect(mocks.thumbnail).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
    view.unmount();
    await act(async () => { resolve(new Blob(['photo'])); });
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});
