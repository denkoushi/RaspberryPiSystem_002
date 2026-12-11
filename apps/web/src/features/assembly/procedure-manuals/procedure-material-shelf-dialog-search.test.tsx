import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { enterQuery, mocks, photo, pressShelfWord, setupMaterialShelfTests, text } from './procedure-material-shelf-test-fixtures';
import { ProcedureMaterialShelfDialog } from './ProcedureMaterialShelfDialog';

describe('procedure material shelf search', () => {
  setupMaterialShelfTests();

  it('calls semantic search only on click, shows loading, preserves API order and filters the returned items', async () => {
    let resolve!: (result: unknown) => void;
    mocks.semantic.mockReturnValue(new Promise((done) => { resolve = done; }));
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await enterQuery('  締付  ');
    expect(mocks.semantic).not.toHaveBeenCalled();
    const button = screen.getByRole('button', { name: '意味で探す' });
    expect(button.querySelector('[aria-hidden="true"]')).toHaveTextContent('✦');
    fireEvent.click(button);
    expect(mocks.semantic).toHaveBeenCalledExactlyOnceWith({ q: '締付', state: 'unplaced' });
    expect(button).toBeDisabled();
    const list = screen.getByLabelText('素材一覧');
    expect(within(list).getByRole('status')).toHaveTextContent('✦ 探しています…');
    expect(within(list).queryByRole('checkbox')).not.toBeInTheDocument();
    await act(async () => resolve({ available: true, mode: 'semantic', items: [
      { ...text, id: 'near', subjectHint: '近い文章', receivedAt: '2026-10-01T00:00:00Z', gmailMessageId: 'same' },
      { ...photo, id: 'far', subjectHint: '次の写真', receivedAt: '2026-10-06T00:00:00Z', gmailMessageId: 'same' },
    ] }));
    expect(within(list).getAllByRole('checkbox').map((item) => item.getAttribute('aria-label'))).toEqual(['近い文章', '次の写真']);
    expect(within(list).queryByRole('button', { name: /束を全部選ぶ/ })).not.toBeInTheDocument();
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(button).toHaveClass('h-11', 'bg-[#e2b44c]', 'text-[#1f1703]');
    expect(screen.getByRole('status', { name: '一致件数' })).toHaveTextContent('2 件✦ 近い順');
    expect(screen.getByRole('tab', { name: /^未配置/ })).toHaveTextContent('2');
    fireEvent.click(within(screen.getByLabelText('素材の絞り込み')).getByRole('button', { name: '写真' }));
    expect(within(list).getAllByRole('checkbox').map((item) => item.getAttribute('aria-label'))).toEqual(['次の写真']);
    expect(mocks.semantic).toHaveBeenCalledOnce();
  });
  it('returns to the shelf on a second click and keeps submitted results while the draft changes', async () => {
    mocks.semantic.mockResolvedValue({ available: true, mode: 'semantic', items: [{ ...photo, subjectHint: '関連写真' }] });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await enterQuery();
    const button = screen.getByRole('button', { name: '意味で探す' });
    fireEvent.click(button);
    await screen.findByRole('checkbox', { name: '関連写真' });
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getAllByRole('checkbox', { name: 'DFD1 組立' })).toHaveLength(2);
    expect(mocks.semantic).toHaveBeenCalledOnce();
    fireEvent.click(button);
    await screen.findByRole('checkbox', { name: '関連写真' });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '組立' } });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('checkbox', { name: '関連写真' })).toBeInTheDocument();
    expect(mocks.semantic).toHaveBeenCalledTimes(2);
    fireEvent.click(button);
    await waitFor(() => expect(mocks.semantic).toHaveBeenLastCalledWith({ q: '組立', state: 'unplaced' }));
  });
  it.each([
    ['unavailable', null, '意味で探すは今使えません'],
    ['network', new Error('network'), '意味で探すは今使えません'],
    ['rate limit', { isAxiosError: true, response: { status: 429 } }, '少し待ってからもう一度押してください'],
  ])('keeps lexical results and shows an alert on %s', async (_, error, message) => {
    if (error) mocks.semantic.mockRejectedValue(error);
    else mocks.semantic.mockResolvedValue({ available: false, mode: 'unavailable', items: [] });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await enterQuery();
    fireEvent.click(screen.getByRole('button', { name: '意味で探す' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getAllByRole('checkbox', { name: 'DFD1 組立' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: '意味で探す' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('status', { name: '一致件数' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '組立' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('submits the completed IME draft only when the semantic button is pressed', async () => {
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    const button = screen.getByRole('button', { name: '意味で探す' });
    const input = screen.getByRole('searchbox');
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: '手順' } });
    expect(button).toBeDisabled();
    fireEvent.compositionEnd(input);
    expect(button).toBeEnabled();
    expect(mocks.semantic).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(mocks.semantic).toHaveBeenCalledExactlyOnceWith({ q: '手順', state: 'unplaced' });
    await waitFor(() => expect(button).toBeEnabled());
  });
  it('disables semantic search for short queries, busy operations and unsupported tabs', async () => {
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    const button = screen.getByRole('button', { name: '意味で探す' });
    expect(button).toBeDisabled();
    await screen.findAllByRole('checkbox', { name: 'DFD1 組立' });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: ' 締 ' } });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    await enterQuery();
    for (const name of [/^ナレッジから/, /^加工の写真/]) {
      fireEvent.click(screen.getByRole('tab', { name }));
      expect(button).toBeDisabled();
    }
    fireEvent.click(screen.getByRole('button', { name: '捨てた素材' }));
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole('tab', { name: /^未配置/ }));
    mocks.ingest.mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: '今すぐ取り込む' }));
    expect(button).toBeDisabled();
    expect(mocks.semantic).not.toHaveBeenCalled();
  });

  it('allows semantic search from the toolbar when the shelf is empty', async () => {
    mocks.list.mockResolvedValue([]);
    mocks.semantic.mockResolvedValue({ available: true, mode: 'semantic', items: [photo] });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await screen.findByText('見つかりません');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '締付' } });
    fireEvent.click(screen.getByRole('button', { name: '意味で探す' }));
    await screen.findByRole('checkbox', { name: 'DFD1 組立' });
    expect(mocks.semantic).toHaveBeenCalledExactlyOnceWith({ q: '締付', state: 'unplaced' });
  });
  it('marks only semantic-only cards, using the same visible text targets as highlighting', async () => {
    mocks.semantic.mockResolvedValue({ available: true, mode: 'semantic', items: [
      { ...photo, id: 'meaning', subjectHint: '関連写真', originalFileName: '締付.jpg' },
      { ...photo, id: 'title', subjectHint: '締付写真' },
      { ...photo, id: 'part', subjectHint: '品名一致', partName: '締付部品' },
      { ...text, id: 'body', subjectHint: '本文一致' },
      { ...photo, id: 'work', subjectHint: '加工一致', origin: 'WORK_INSTRUCTION', workInstructionRef: { partNumber: 'MH-1', shootingTarget: '外径', step: 1, memo: '締付' } },
      { ...photo, id: 'attachment', subjectHint: 'メール本文一致', gmailMessageId: 'mail' },
      { ...text, id: 'mail', subjectHint: 'メール本文', gmailMessageId: 'mail' },
    ] });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await enterQuery();
    fireEvent.click(screen.getByRole('button', { name: '意味で探す' }));
    const meaning = await screen.findByRole('checkbox', { name: '関連写真' });
    expect(within(meaning.closest('li')!).getByText('意味')).toHaveTextContent('✦ 意味');
    for (const name of ['締付写真', '品名一致', '本文一致', '加工一致', 'メール本文一致', 'メール本文']) {
      expect(within(screen.getByRole('checkbox', { name }).closest('li')!).queryByText('意味')).not.toBeInTheDocument();
    }
  });
  it('treats a lexical fallback as unpressed without semantic badges or a rank label', async () => {
    mocks.semantic.mockResolvedValue({ available: true, mode: 'lexical', items: [{ ...photo, subjectHint: '言葉の一致' }] });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await enterQuery();
    fireEvent.click(screen.getByRole('button', { name: '意味で探す' }));
    await screen.findByRole('checkbox', { name: '言葉の一致' });
    expect(screen.getByRole('button', { name: '意味で探す' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText('意味')).not.toBeInTheDocument();
    expect(screen.queryByText('✦ 近い順')).not.toBeInTheDocument();
  });
  it('resets across material tabs without refetching semantic results and retains selection for placement', async () => {
    const related = { ...photo, id: 'related', subjectHint: '関連写真' };
    mocks.semantic.mockResolvedValue({ available: true, mode: 'semantic', items: [related] });
    const onSelect = vi.fn().mockResolvedValue(undefined);
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} onSelect={onSelect} />);
    await enterQuery();
    fireEvent.click(screen.getByRole('button', { name: '意味で探す' }));
    await screen.findByRole('checkbox', { name: '関連写真' });
    fireEvent.click(screen.getByRole('tab', { name: /^配置済み/ }));
    expect(screen.getByRole('button', { name: '意味で探す' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('checkbox', { name: '関連写真' })).not.toBeInTheDocument();
    expect(mocks.semantic).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '意味で探す' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: '関連写真' }));
    expect(mocks.semantic).toHaveBeenLastCalledWith({ q: '締付', state: 'placed' });
    fireEvent.click(screen.getByRole('button', { name: '現在ページに配置' }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledExactlyOnceWith(related));
  });
  it('discards a stale response after a tab change while allowing a newer search', async () => {
    let resolve!: (result: unknown) => void;
    mocks.semantic.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    mocks.semantic.mockResolvedValue({ available: true, mode: 'semantic', items: [{ ...photo, subjectHint: '新しい結果' }] });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await enterQuery();
    fireEvent.click(screen.getByRole('button', { name: '意味で探す' }));
    fireEvent.click(screen.getByRole('tab', { name: /^配置済み/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: '意味で探す' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '意味で探す' }));
    await screen.findByRole('checkbox', { name: '新しい結果' });
    await act(async () => resolve({ available: true, mode: 'semantic', items: [{ ...photo, subjectHint: '古い結果' }] }));
    expect(screen.queryByRole('checkbox', { name: '古い結果' })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '新しい結果' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '意味で探す' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('loads each tab once and leaves lists and requests alone when editing the semantic draft', async () => {
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await screen.findAllByRole('checkbox', { name: 'DFD1 組立' });
    const input = screen.getByRole('searchbox', { name: '意味で探す言葉' });
    expect(input).not.toHaveAttribute('placeholder');
    fireEvent.change(input, { target: { value: '一致しない言葉' } });
    expect(screen.getAllByRole('checkbox', { name: 'DFD1 組立' })).toHaveLength(2);
    for (const name of [/^配置済み/, /^ナレッジから/, /^加工の写真/, /^未配置/]) {
      fireEvent.click(screen.getByRole('tab', { name }));
      expect(input).toHaveValue('一致しない言葉');
    }
    expect(mocks.list.mock.calls.map(([request]) => request)).toEqual([
      { state: 'unplaced', q: '', limit: 500 },
      { state: 'unplaced', origin: 'APP', q: '', limit: 500 },
      { state: 'placed', q: '', limit: 500 },
    ]);
    expect(mocks.knowledge).toHaveBeenCalledExactlyOnceWith({ q: '', limit: 100 });
    expect(mocks.workInstructions).toHaveBeenCalledExactlyOnceWith({ q: '', limit: 1000 });
    expect(mocks.semantic).not.toHaveBeenCalled();
  });
  it('filters loaded lists and tab counts with multiple sources and kinds, and shows only supported chips', async () => {
    const recent = new Date(Date.now() - 60000).toISOString();
    mocks.list.mockResolvedValue([
      { ...text, receivedAt: recent }, { ...photo, receivedAt: recent },
      { ...photo, id: 'processing', origin: 'WORK_INSTRUCTION', receivedAt: recent },
      { ...photo, id: 'old', kind: 'PDF', receivedAt: new Date(Date.now() - 40 * 86400000).toISOString() },
    ]);
    mocks.knowledge.mockResolvedValue({ enabled: true, items: [{ candidateKey: 'knowledge:text', kind: 'TEXT', title: '知識', preview: '本文', sourceLabel: 'Chat', alreadyImported: false }] });
    mocks.workInstructions.mockResolvedValue({ items: [{ candidateKey: 'work:1', partNumber: 'MH-1', shootingTarget: '外径', step: 1, memo: '', assetId: 'asset', alreadyImported: false }] });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await screen.findAllByRole('checkbox', { name: 'DFD1 組立' });
    const chips = screen.getByLabelText('素材の絞り込み');
    fireEvent.click(within(chips).getByRole('button', { name: '写真' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: /^加工の写真\s*1$/ })).toBeInTheDocument());
    expect(screen.getByRole('status', { name: '一致件数' })).toHaveTextContent('2 件');
    expect(screen.getByRole('tab', { name: /^未配置\s*2$/ })).toBeInTheDocument();
    fireEvent.click(within(chips).getByRole('button', { name: 'メール' }));
    expect(screen.getByRole('status', { name: '一致件数' })).toHaveTextContent('1 件');
    fireEvent.click(within(chips).getByRole('button', { name: '加工' }));
    expect(screen.getByRole('status', { name: '一致件数' })).toHaveTextContent('2 件');
    fireEvent.click(within(chips).getByRole('button', { name: '文章' }));
    expect(screen.getByRole('status', { name: '一致件数' })).toHaveTextContent('3 件');
    fireEvent.click(within(chips).getByRole('button', { name: '7日' }));
    fireEvent.click(within(chips).getByRole('button', { name: '30日' }));
    expect(within(chips).getByRole('button', { name: '7日' })).toHaveAttribute('aria-pressed', 'false');
    expect(within(chips).getByRole('button', { name: '30日' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(chips).getByRole('button', { name: '絞り込みを外す' }));
    expect(screen.getByRole('status', { name: '一致件数' })).toHaveTextContent('4 件');
    expect(within(chips).queryByRole('button', { name: '絞り込みを外す' })).not.toBeInTheDocument();
    fireEvent.click(within(chips).getByRole('button', { name: '7日' }));
    expect(screen.getByRole('status', { name: '一致件数' })).toHaveTextContent('3 件');
    expect(mocks.list).toHaveBeenCalledTimes(3); expect(mocks.knowledge).toHaveBeenCalledOnce(); expect(mocks.workInstructions).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('tab', { name: /^ナレッジから/ }));
    expect(within(chips).queryByRole('button', { name: '7日' })).not.toBeInTheDocument();
    expect(within(chips).queryByRole('button', { name: 'PDF' })).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: '一致件数' })).toHaveTextContent('1 件');
    fireEvent.click(screen.getByRole('tab', { name: /^加工の写真/ }));
    expect(within(chips).queryByRole('button', { name: '7日' })).not.toBeInTheDocument();
    expect(within(chips).queryByRole('button', { name: '文章' })).not.toBeInTheDocument();
    expect(within(chips).queryByRole('button', { name: 'PDF' })).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: '一致件数' })).toHaveTextContent('1 件');
  });
  it('highlights full-width search in titles and existing excerpts without bundles', async () => {
    mocks.workInstructions.mockResolvedValue({ items: [{ candidateKey: 'work:1', partNumber: 'MH-4521', shootingTarget: '外径', step: 1, memo: 'mh-4521 のメモ', assetId: 'asset', alreadyImported: false }] });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await pressShelfWord('すべて', 'MH-4521');
    fireEvent.click(screen.getByRole('tab', { name: /^加工の写真/ }));
    const checkbox = await screen.findByRole('checkbox', { name: 'MH-4521 外径 手順 1' });
    const card = checkbox.closest('li')!;
    expect(card.querySelectorAll('mark')).toHaveLength(3);
    expect([...card.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['MH-4521', 'MH-4521', 'mh-4521']);
    expect(screen.queryByRole('button', { name: '束を全部選ぶ' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '横断検索を消す' }));
    expect(await screen.findByRole('button', { name: /^MH-4521 撮影対象/ })).toBeInTheDocument();
  });
  it('shows a full highlighted part name on processing candidates and snapshot materials', async () => {
    const partName = '軸受ホルダー';
    mocks.list.mockImplementation(async ({ state, origin }) => state === 'unplaced' && !origin ? [{ ...photo, partName, origin: 'WORK_INSTRUCTION', workInstructionRef: { partNumber: 'DFD1', shootingTarget: '外径', step: 1, memo: '' } }] : []);
    mocks.workInstructions.mockResolvedValue({ items: [{ candidateKey: 'work:1', partNumber: 'DFD1', partName, shootingTarget: '外径', step: 1, memo: '', assetId: 'asset', alreadyImported: false }] });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await pressShelfWord('品名', 'ほる');
    const material = (await screen.findByRole('checkbox', { name: 'DFD1 組立' })).closest('li')!;
    await waitFor(() => expect(material.querySelector('b mark')).toHaveTextContent('ホル'));
    expect(material.querySelector('b')).toHaveTextContent('DFD1 軸受ホルダー');
    fireEvent.click(screen.getByRole('tab', { name: /^加工の写真/ }));
    const candidate = (await screen.findByRole('checkbox', { name: 'DFD1 外径 手順 1' })).closest('li')!;
    expect(candidate.querySelector('b mark')).toHaveTextContent('ホル');
    expect(candidate.querySelector('b')).toHaveTextContent('DFD1 軸受ホルダー');
  });
  it('includes PDF originals and email page images in PDF counts while retaining pages under photos', async () => {
    mocks.list.mockResolvedValue([
      { ...photo, id: 'pdf', kind: 'PDF', subjectHint: '原本' },
      { ...photo, id: 'page', originalFileName: '原本 p2.JPG', subjectHint: 'ページ' },
      { ...photo, subjectHint: '通常写真' },
    ]);
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('tab', { name: '未配置 (3)' })).toBeInTheDocument());
    const chips = screen.getByLabelText('素材の絞り込み');
    fireEvent.click(within(chips).getByRole('button', { name: 'PDF' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: /^未配置\s*2$/ })).toBeInTheDocument());
    expect(screen.getByRole('status', { name: '一致件数' })).toHaveTextContent('2 件');
    expect(screen.getByRole('checkbox', { name: '原本' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'ページ' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: '通常写真' })).not.toBeInTheDocument();
    fireEvent.click(within(chips).getByRole('button', { name: 'PDF' }));
    fireEvent.click(within(chips).getByRole('button', { name: '写真' }));
    expect(screen.getByRole('status', { name: '一致件数' })).toHaveTextContent('2 件');
    expect(screen.getByRole('checkbox', { name: 'ページ' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '通常写真' })).toBeInTheDocument();
  });
  it('shows a highlighted body match beyond the opening lines and on photos/PDFs from the same listed email', async () => {
    const body = `${'冒頭の文章\n'.repeat(8)}${'前の文'.repeat(12)} mh-4521 を締める。後の文${'続き'.repeat(30)}`;
    mocks.list.mockImplementation(async ({ state, origin }) => state === 'unplaced' && !origin ? [
      { ...text, subjectHint: '本文', gmailMessageId: 'mail-1', text: body },
      { ...photo, subjectHint: '写真', gmailMessageId: 'mail-1' },
      { ...photo, id: 'pdf', kind: 'PDF', subjectHint: 'PDF', gmailMessageId: 'mail-1' },
      { ...photo, id: 'other', subjectHint: '別メール', gmailMessageId: 'mail-2' },
      { ...photo, id: 'null', subjectHint: 'メールなし', gmailMessageId: null },
    ] : []);
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await pressShelfWord('すべて', 'MH-4521');
    for (const title of ['本文', '写真', 'PDF']) {
      await waitFor(() => expect(screen.getByRole('checkbox', { name: title }).closest('li')!.querySelector('mark')).toHaveTextContent('mh-4521'));
      const card = screen.getByRole('checkbox', { name: title }).closest('li')!;
      expect(card).toHaveTextContent('前の文 mh-4521 を締める。後の文');
      expect(card).toHaveTextContent('冒頭の文章');
      expect(card.querySelector('p.truncate')).toBeNull();
    }
    for (const title of ['別メール', 'メールなし']) expect(screen.queryByRole('checkbox', { name: title })).not.toBeInTheDocument();
    const paper = screen.getAllByRole('checkbox', { name: '本文' })[0].closest('li')!.querySelector('[class*="bg-[#fdfcf7]"]');
    expect(paper?.textContent).toBe(body);
    expect(paper).not.toHaveClass('overflow-hidden');
    fireEvent.click(screen.getByRole('button', { name: '横断検索を消す' }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: '本文' }).closest('li')).toHaveTextContent('冒頭の文章'));
    expect(screen.getByRole('dialog').querySelector('p.truncate')).toBeNull();
  });
  it('retains a card selection after clearing the keyboard from All and places its saved DTO', async () => {
    const material = { ...photo, partNumber: 'P-1', partName: 'シャフト' };
    mocks.list.mockImplementation(async ({ state, origin }) => state === 'unplaced' && !origin ? [material] : []);
    const onSelect = vi.fn().mockResolvedValue(undefined);
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} onSelect={onSelect} />);
    await pressShelfWord('品名', 'しやふと');
    fireEvent.click(screen.getByRole('checkbox', { name: 'DFD1 組立' }));
    fireEvent.click(screen.getByRole('button', { name: 'クリア' }));
    expect(screen.getByRole('tab', { name: /^未配置/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('checkbox', { name: 'DFD1 組立' })).toBeChecked();
    expect(screen.getByRole('status', { name: '選択中の素材' })).toHaveTextContent('1 件を選択中');
    fireEvent.click(screen.getByRole('button', { name: '現在ページに配置' }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledExactlyOnceWith(material));
  });
  it('imports processing selections that disappear from the current search and reloads only affected tabs', async () => {
    const candidate = { candidateKey: 'work:1', partNumber: 'MH-1', shootingTarget: '外径', step: 1, memo: '', assetId: 'asset', alreadyImported: false };
    mocks.workInstructions.mockResolvedValue({ items: [candidate] });
    mocks.importWorkInstructions.mockResolvedValue({ imported: 1, duplicate: 0, failed: [{ candidateKey: 'other', reason: '別候補' }] });
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await pressShelfWord('品番', 'MH');
    fireEvent.click(screen.getByRole('checkbox', { name: 'MH-1 外径 手順 1' }));
    fireEvent.click(screen.getByRole('tab', { name: /^未配置/ }));
    await screen.findByText('見つかりません');
    fireEvent.click(screen.getByRole('button', { name: '棚に取り込む' }));
    await waitFor(() => expect(mocks.importWorkInstructions).toHaveBeenCalledExactlyOnceWith([{ candidateKey: 'work:1', partNumber: 'MH-1', shootingTarget: '外径' }]));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(4));
    expect(mocks.list).toHaveBeenLastCalledWith({ state: 'unplaced', q: '', limit: 500 });
    expect(mocks.workInstructions).toHaveBeenCalledTimes(2);
    expect(mocks.knowledge).toHaveBeenCalledOnce();
    expect(screen.getByRole('status', { name: '選択中の素材' })).toHaveTextContent('0 件を選択中');
  });
  it('keeps successful tabs usable when another tab fails, omits its count and retries it on revisit', async () => {
    mocks.knowledge.mockRejectedValue(new Error('候補の取得失敗'));
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await screen.findAllByRole('checkbox', { name: 'DFD1 組立' });
    await pressShelfWord('すべて', 'DFD1');
    expect(screen.getByRole('tab', { name: /^未配置\s*2$/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '横断検索を消す' }));
    expect(screen.getByRole('tab', { name: 'ナレッジから' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'ナレッジから' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('候補の取得失敗');
    fireEvent.click(screen.getByRole('tab', { name: /^配置済み/ }));
    expect(await screen.findAllByRole('checkbox')).toHaveLength(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    mocks.knowledge.mockResolvedValue({ enabled: true, items: [] });
    fireEvent.click(screen.getByRole('tab', { name: /^ナレッジから/ }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(mocks.knowledge.mock.calls.length).toBeGreaterThan(1);
  });
  it.each([
    ['ブラケット', 'ふ゛らけつと'],
    ['シャフト', 'しやふと'],
  ])('types to the end and highlights %s using the kana keys', async (partName, keys) => {
    mocks.list.mockImplementation(async ({ state, origin }) => state === 'unplaced' && !origin ? [{ ...text, partName }] : []);
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await pressShelfWord('品名', keys);
    const card = screen.getByRole('checkbox', { name: 'DFD1 組立' }).closest('li');
    expect(card?.querySelector('mark')).toHaveTextContent(partName);
  });

  it('renders the first 100 All hits, adds more at the end, and resets when the word changes', async () => {
    const items = Array.from({ length: 103 }, (_, index) => ({ ...text, id: `item-${index}`, subjectHint: `素材 ${index}`, machineNames: ['DA'] }));
    mocks.list.mockImplementation(async ({ state, origin }) => state === 'unplaced' && !origin ? items : []);
    render(<ProcedureMaterialShelfDialog onClose={vi.fn()} />);
    await pressShelfWord('機種名', 'D');
    const list = screen.getByLabelText('素材一覧');
    expect(screen.getByRole('tab', { name: /^すべて\s*103$/ })).toBeInTheDocument();
    expect(within(list).getAllByRole('checkbox')).toHaveLength(100);
    expect(within(list).queryByRole('checkbox', { name: '素材 100', exact: true })).not.toBeInTheDocument();
    Object.defineProperties(list, { scrollHeight: { value: 2000 }, clientHeight: { value: 500 } });
    fireEvent.scroll(list, { target: { scrollTop: 1499 } });
    expect(within(list).getAllByRole('checkbox')).toHaveLength(103);
    fireEvent.click(screen.getByRole('button', { name: 'A', exact: true }));
    expect(within(list).getAllByRole('checkbox')).toHaveLength(100);
    expect(list.scrollTop).toBe(0);
    expect(mocks.list).toHaveBeenCalledTimes(3);
  });

});
