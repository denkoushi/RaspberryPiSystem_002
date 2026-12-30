import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { AxiosError } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stocktakeTargetsQuery } from '../../../api/domains/stocktake';
import { api } from '../../../api/http';
import { stopHeldCameraStream } from '../../../features/barcode-scan/heldCameraStream';
import { emptyStocktakeSearchWords } from '../../../features/stocktake/stocktakeSearch';

import { resetStocktakeCountSaves } from './stocktakeCountSaves';
import { StocktakePanel } from './StocktakePanel';
import { resetStocktakePhotoUploads } from './stocktakePhotoUploads';
import { useStocktakeItemToggle } from './useStocktakeItemToggle';

import type { HaizenOverviewRow } from '../../../api/domains/mobile-placement';
import type { StocktakeTargetDto } from '@raspi-system/slip-match-core';

vi.mock('../../../api/http', () => ({ api: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() } }));
vi.mock('../../../components/common/ProtectedImage', () => ({
  ProtectedImage: ({ path, alt }: { path: string; alt: string }) => <img src={path} alt={alt} />
}));
vi.mock('../../../features/barcode-scan', () => ({
  BARCODE_FORMAT_PRESET_ALL_COMMON: [],
  KIOSK_STANDARD_BARCODE_SCAN_SESSION: {},
  BarcodeScanModal: ({ open, onSuccess }: { open: boolean; onSuccess: (raw: string) => void }) =>
    open ? <button onClick={() => onSuccess('0012345601')}>読み取り成功</button> : null
}));

const now = '2026-12-05T01:45:00.000Z';
const part: StocktakeTargetDto = {
  id: 'record', partName: 'スライドガイド', machineName: 'RS-200', fseiban: 'A123456', fhincd: 'SG-0412',
  quantity: 4, countedQuantity: 2, listed: true, sortOrder: 0, shelfCodeRaw: 'A-1', shelfName: 'A-1', shelfLinkedAt: now,
  photos: [], transferOrderBarcodeRaw: null, actualSlipRaw: 'A123456-SG-0412',
  transferSlipMatch: null, actualSlipMatch: true, slipMatch: true, slipLinkedAt: now, updatedAt: now
};
const unknown: StocktakeTargetDto = {
  ...part, fseiban: null, fhincd: null, partName: null, machineName: null, countedQuantity: null,
  listed: false, shelfCodeRaw: null, shelfName: null, shelfLinkedAt: null,
  actualSlipRaw: null, actualSlipMatch: null, slipMatch: null, slipLinkedAt: null
};
const shelves = [{ shelfCodeRaw: 'A-1', isStructured: false }, { shelfCodeRaw: 'B-2', isStructured: false }];
const root = '/mobile-placement/stocktake/targets';
const getUserMedia = vi.fn();
const stop = vi.fn();
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

function mount(targets: StocktakeTargetDto[], placements: HaizenOverviewRow[] = [], mailDomain: string | null = null) {
  const client = new QueryClient();
  client.setQueryData(stocktakeTargetsQuery.queryKey, { targets, completed: 0, mailDomain });
  client.setQueryData(['kiosk-viewer', 'server'], { placements: { rows: placements }, shelves: { shelves } });
  function Panel() {
    const query = useQuery({ ...stocktakeTargetsQuery, enabled: false });
    const item = useStocktakeItemToggle(query.data?.targets, () => {});
    return <StocktakePanel {...query.data!} words={emptyStocktakeSearchWords} searchOpen={false} items={[]} shelfName={code => code} item={item} enabled onToggleEnabled={() => {}} onWords={() => {}} onCloseSearch={() => {}} />;
  }
  return render(<QueryClientProvider client={client}><Panel /></QueryClientProvider>);
}

beforeEach(() => {
  vi.resetAllMocks();
  resetStocktakePhotoUploads();
  resetStocktakeCountSaves();
  getUserMedia.mockImplementation(async () => {
    const track = { readyState: 'live', muted: false, stop: vi.fn(() => { stop(); track.readyState = 'ended'; }) };
    return { getTracks: () => [track], getVideoTracks: () => [track] };
  });
  vi.stubGlobal('navigator', { onLine: true, mediaDevices: { getUserMedia } });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(960);
  vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(1280);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,mock-image');
});
afterEach(() => { cleanup(); resetStocktakeCountSaves(); stopHeldCameraStream(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('閲覧タブレットの棚卸記録', () => {
  it('同じ棚で枝番だけ違う品目は、棚卸対象の切り替えが終わるまで操作を共有する', async () => {
    const row: HaizenOverviewRow = {
      id: 'placement', source: 'branch', shelfCodeRaw: 'A-1', manufacturingOrderBarcodeRaw: '1234567',
      branchNo: 1, fseiban: part.fseiban, fhincd: 'MD005044132', fhinmei: part.partName, machineName: part.machineName,
      verified: false, dueDate: null, sendOutDate: null, updatedAt: now
    };
    const alias = { ...row, fhincd: 'MD005044132-002' };
    const client = new QueryClient();
    const { result } = renderHook(() => useStocktakeItemToggle([], vi.fn()), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    });
    vi.mocked(api.post).mockResolvedValue({ data: { ...part, fhincd: row.fhincd } });
    let pending!: Promise<void>;
    act(() => { pending = result.current.toggle(row); });
    expect(result.current.canToggle(alias)).toBe(false);
    expect(result.current.canToggle({ ...alias, shelfCodeRaw: 'B-2' })).toBe(true);
    await act(async () => { await Promise.all([pending, result.current.toggle(alias)]); });
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(result.current.canToggle(alias)).toBe(true);
  });

  it('票なしで記録を作り、棚のキーボードから即保存する', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: unknown });
    vi.mocked(api.put).mockResolvedValue({ data: { ...unknown, shelfCodeRaw: 'B-2', shelfName: 'B-2' } });
    mount([]);
    click('票なしで記録');
    const picker = await screen.findByRole('region', { name: '棚を選ぶ' });
    expect(api.post).toHaveBeenCalledWith(root, {}, { timeout: 30_000 });
    expect(within(picker).queryByRole('button', { name: 'C', exact: true })).not.toBeInTheDocument();
    click('B');
    expect(within(picker).getByRole('button', { name: '1' })).toBeDisabled();
    expect(within(picker).getByRole('button', { name: '2' })).toBeEnabled();
    click('B-2');
    await waitFor(() => expect(api.put).toHaveBeenCalledWith(root + '/record/shelf', { shelfCodeRaw: 'B-2' }, { timeout: 10_000 }));
    expect(screen.getByRole('heading', { name: '部品未定' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '部品を決める' })).toBeEnabled();
    expect(screen.queryByText('別の棚')).not.toBeInTheDocument();
  });

  it('一覧から開いた記録では票と照合結果を表示せず、＋−と数字入力を即保存する', async () => {
    vi.mocked(api.put).mockResolvedValueOnce({ data: { ...part, countedQuantity: 3 } })
      .mockResolvedValueOnce({ data: part }).mockResolvedValueOnce({ data: { ...part, countedQuantity: 42 } });
    mount([part]);
    click(/スライドガイド/);
    expect(screen.getByRole('heading', { name: 'スライドガイド' })).toBeInTheDocument();
    expect(screen.queryByText(part.actualSlipRaw!)).not.toBeInTheDocument();
    expect(screen.queryByText(/^(票|移動票|現品票)$|一致|合っています/)).not.toBeInTheDocument();
    click('1つ増やす');
    await waitFor(() => expect(screen.getByRole('button', { name: '個数を入れる' })).toHaveTextContent('3'));
    click('1つ減らす');
    await waitFor(() => expect(screen.getByRole('button', { name: '個数を入れる' })).toHaveTextContent('2'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'この記録を消す' })).toBeEnabled());
    click('個数を入れる');
    fireEvent.change(screen.getByRole('spinbutton', { name: '個数' }), { target: { value: '42' } });
    click('保存');
    await waitFor(() => expect(screen.getByRole('button', { name: '個数を入れる' })).toHaveTextContent('42'));
    for (const [index, count] of [3, 2, 42].entries()) {
      expect(api.put).toHaveBeenNthCalledWith(index + 1, root + '/record/count', { countedQuantity: count }, { timeout: 10_000 });
    }
  });

  it('＋を保存の返りを待たずに続けて押すと数字はすぐ変わり、保存は最新の値でまとめる', async () => {
    let finish!: (value: unknown) => void;
    vi.mocked(api.put).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({ data: { ...part, countedQuantity: 6 } });
    mount([part]);
    click(/スライドガイド/);
    for (const shown of ['3', '4', '5', '6']) {
      click('1つ増やす');
      expect(screen.getByRole('button', { name: '個数を入れる' })).toHaveTextContent(shown);
    }
    finish({ data: { ...part, countedQuantity: 3 } });
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(2));
    expect(api.put).toHaveBeenNthCalledWith(1, root + '/record/count', { countedQuantity: 3 }, { timeout: 10_000 });
    expect(api.put).toHaveBeenLastCalledWith(root + '/record/count', { countedQuantity: 6 }, { timeout: 10_000 });
    await waitFor(() => expect(screen.getByRole('button', { name: 'この記録を消す' })).toBeEnabled());
    expect(screen.getByRole('button', { name: '個数を入れる' })).toHaveTextContent('6');
  });

  it('keeps PDF blocked when an older count succeeds after a newer offline edit', async () => {
    const connection = Object.assign(new EventTarget(), { type: 'wifi' });
    vi.stubGlobal('navigator', { ...navigator, onLine: true, connection });
    let finish!: (value: unknown) => void;
    vi.mocked(api.put).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({ data: { ...part, countedQuantity: 5 } });
    mount([{ ...part, countedQuantity: 3 }], [], 'example.com');
    click(/スライドガイド/);
    click('1つ増やす');
    connection.type = 'none';
    click('1つ増やす');
    expect(screen.getByRole('alert')).toHaveTextContent('オフラインです');
    connection.type = 'wifi';
    finish({ data: { ...part, countedQuantity: 4 } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'この記録を消す' })).toBeEnabled());
    expect(api.put).toHaveBeenCalledOnce();
    click('一覧');
    expect(screen.getByRole('button', { name: 'PDF をメール' })).toBeDisabled();
    click(/スライドガイド/);
    click('1つ増やす');
    await waitFor(() => expect(screen.getByRole('button', { name: 'この記録を消す' })).toBeEnabled());
    expect(api.put).toHaveBeenLastCalledWith(root + '/record/count', { countedQuantity: 5 }, { timeout: 10_000 });
    click('一覧');
    expect(screen.getByRole('button', { name: 'PDF をメール' })).toBeEnabled();
  });

  it('リンクが none なら個数を送らずオフラインを表示する', () => {
    vi.stubGlobal('navigator', { ...navigator, onLine: true, connection: Object.assign(new EventTarget(), { type: 'none' }) });
    mount([part]);
    click(/スライドガイド/);
    click('1つ増やす');
    expect(screen.getByRole('alert')).toHaveTextContent('オフラインです');
    expect(api.put).not.toHaveBeenCalled();
  });

  it('個数の保存に失敗すると数字はサーバーの値に戻り、エラーを出す', async () => {
    vi.mocked(api.put).mockRejectedValueOnce(Object.assign(new AxiosError(), { response: { status: 500 } }));
    mount([part]);
    click(/スライドガイド/);
    click('1つ増やす');
    expect(screen.getByRole('button', { name: '個数を入れる' })).toHaveTextContent('3');
    expect(await screen.findByRole('alert')).toHaveTextContent('個数を保存できません');
    expect(screen.getByRole('button', { name: '個数を入れる' })).toHaveTextContent('2');
  });

  it('続けて押した途中の保存が通り、次の保存に失敗すると数字は通った値に戻る', async () => {
    let finish!: (value: unknown) => void;
    vi.mocked(api.put).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockRejectedValueOnce(Object.assign(new AxiosError(), { response: { status: 500 } }));
    mount([part]);
    click(/スライドガイド/);
    click('1つ増やす');
    click('1つ増やす');
    expect(screen.getByRole('button', { name: '個数を入れる' })).toHaveTextContent('4');
    finish({ data: { ...part, countedQuantity: 3 } });
    expect(await screen.findByRole('alert')).toHaveTextContent('個数を保存できません');
    expect(screen.getByRole('button', { name: '個数を入れる' })).toHaveTextContent('3');
  });

  it('個数の保存中は「この記録を消す」を押せない', async () => {
    let finish!: (value: unknown) => void;
    vi.mocked(api.put).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    mount([part]);
    click(/スライドガイド/);
    click('1つ増やす');
    expect(screen.getByRole('button', { name: 'この記録を消す' })).toBeDisabled();
    finish({ data: { ...part, countedQuantity: 3 } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'この記録を消す' })).toBeEnabled());
  });

  it('品番のタッチキーで候補を絞り、行を押して部品を決める', async () => {
    const placement: HaizenOverviewRow = {
      id: 'placement', source: 'branch', shelfCodeRaw: 'A-1', manufacturingOrderBarcodeRaw: '1234567',
      branchNo: 1, fseiban: part.fseiban, fhincd: part.fhincd, fhinmei: part.partName, machineName: part.machineName,
      verified: false, dueDate: null, sendOutDate: null, updatedAt: now
    };
    vi.mocked(api.get).mockImplementation(async url => ({ data: url.endsWith('/targets')
      ? { mailDomain: null, targets: [{ ...unknown, ...part }, { ...part, id: 'duplicate' }], completed: 0 } : [] }));
    vi.mocked(api.put).mockResolvedValue({ data: part });
    mount([unknown, { ...part, id: 'duplicate' }, { ...part, id: 'target-only', fhincd: 'BR-01', partName: 'ブラケット' }], [placement]);
    click(/^部品未定 /);
    click('部品を決める');
    const picker = screen.getByRole('region', { name: '部品を決める' });
    expect(within(picker).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(picker).getByRole('button', { name: '票を読む' })).toBeEnabled();
    click('品番');
    click('英数');
    expect(within(picker).getAllByRole('button', { name: /スライドガイド/ })).toHaveLength(1);
    expect(within(picker).getByRole('button', { name: /ブラケット/ })).toBeInTheDocument();
    expect(api.get).not.toHaveBeenCalledWith('/mobile-placement/stocktake/parts/search', expect.anything());
    click('S');
    await waitFor(() => expect(within(picker).getByRole('button', { name: 'A' })).toBeDisabled());
    expect(within(picker).getByRole('button', { name: 'G' })).toBeEnabled();
    fireEvent.click(within(picker).getByRole('button', { name: /スライドガイド/ }));
    await screen.findByRole('heading', { name: 'スライドガイド' });
    expect(api.put).toHaveBeenCalledWith(root + '/record/part', { fseiban: part.fseiban, fhincd: part.fhincd }, { timeout: 10_000 });
  });

  it('生産日程の部品を最初にまとめて取り、品番と製番のタッチキーを候補の次の文字だけに絞る', async () => {
    const scheduled = [
      { fseiban: 'Z789012', fhincd: 'GT-03', partName: 'ギヤ', machineName: 'GT-300' },
      { fseiban: 'Z700001', fhincd: 'BR-55', partName: 'ブラケット', machineName: 'GT-300' }
    ];
    vi.mocked(api.get).mockImplementation(async url => ({ data: url === '/mobile-placement/stocktake/parts' ? scheduled : [] }));
    mount([unknown]);
    click(/^部品未定 /);
    click('部品を決める');
    const picker = screen.getByRole('region', { name: '部品を決める' });
    click('品番');
    click('英数');
    await waitFor(() => expect(within(picker).getByRole('button', { name: 'Q' })).toBeDisabled());
    expect(within(picker).getByRole('button', { name: 'G' })).toBeEnabled();
    expect(within(picker).getByRole('button', { name: /ギヤ/ })).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/mobile-placement/stocktake/parts', { signal: expect.any(AbortSignal), timeout: 8_000 });
    click('G');
    expect(within(picker).getByRole('button', { name: 'T' })).toBeEnabled();
    expect(within(picker).getByRole('button', { name: 'R' })).toBeDisabled();
    expect(api.get).not.toHaveBeenCalledWith('/mobile-placement/stocktake/parts/search', expect.anything());
    click('クリア');
    click('製番');
    click('Z');
    click('7');
    click('0');
    expect(within(picker).getByRole('button', { name: '8' })).toBeDisabled();
    expect(within(picker).getByRole('button', { name: '0' })).toBeEnabled();
  });

  it('品名のタッチキーで生産日程にだけある部品を探して選べる', async () => {
    const scheduled = { fseiban: 'Z789012', fhincd: 'GT-03', partName: 'ギヤ', machineName: 'GT-300' };
    vi.mocked(api.get).mockImplementation(async (_url, config) => ({ data: config?.params.q === 'ギ' ? [scheduled] : [] }));
    vi.mocked(api.put).mockResolvedValue({ data: { ...unknown, ...scheduled } });
    mount([unknown]);
    click(/^部品未定 /);
    click('部品を決める');
    click('品名');
    expect(screen.getByRole('button', { name: 'き', exact: true })).toBeEnabled();
    click('き');
    click('゛');
    fireEvent.click(await screen.findByRole('button', { name: /ギヤ/ }));
    await screen.findByRole('heading', { name: 'ギヤ' });
    expect(api.get).toHaveBeenCalledWith('/mobile-placement/stocktake/parts/search', { params: { q: 'ギ' }, signal: expect.any(AbortSignal) });
    expect(api.put).toHaveBeenCalledWith(root + '/record/part', { fseiban: scheduled.fseiban, fhincd: scheduled.fhincd }, { timeout: 10_000 });
  });

  it('撮影中に閉じても写真が残り、空き枠を撮って3枚になると閉じる', async () => {
    for (const slot of [2, 3, 1]) {
      vi.mocked(api.put).mockResolvedValueOnce({ data: { photo: { slot, updatedAt: now }, updatedAt: now } });
    }
    mount([part]);
    click(/スライドガイド/);
    click('写真2を撮る');
    let camera = screen.getByRole('dialog', { name: '写真を撮る' });
    expect(within(camera).getByRole('button', { name: '写真2を撮る' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(within(camera).getByRole('button', { name: '撮る' })).toBeEnabled());
    click('撮る');
    await waitFor(() => expect(within(camera).getByRole('button', { name: '写真3を撮る' })).toHaveAttribute('aria-pressed', 'true'));
    click('閉じる');
    expect(screen.getByRole('button', { name: '写真2を撮り直す' })).toBeInTheDocument();
    click('写真3を撮る');
    camera = screen.getByRole('dialog', { name: '写真を撮る' });
    await waitFor(() => expect(within(camera).getByRole('button', { name: '撮る' })).toBeEnabled());
    click('撮る');
    await waitFor(() => expect(within(camera).getByRole('button', { name: '写真1を撮る' })).toHaveAttribute('aria-pressed', 'true'));
    click('撮る');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.put).toHaveBeenCalledTimes(3);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
  });

  it('送信を待たずに次の写真を撮れ、撮った写真はその場で枠に出し、失敗した枠だけ空に戻す', async () => {
    let finish!: (value: unknown) => void;
    vi.mocked(api.put).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockRejectedValueOnce(Object.assign(new AxiosError(), { response: { status: 500 } }));
    mount([part]);
    click(/スライドガイド/);
    click('写真1を撮る');
    const camera = screen.getByRole('dialog', { name: '写真を撮る' });
    await waitFor(() => expect(within(camera).getByRole('button', { name: '撮る' })).toBeEnabled());
    click('撮る');
    expect(within(camera).getByRole('button', { name: '写真2を撮る' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(camera).getByRole('button', { name: '撮る' })).toBeEnabled();
    expect(within(camera).getByRole('img', { name: '写真1' })).toHaveAttribute('src', 'data:image/jpeg;base64,mock-image');
    click('撮る');
    expect(within(camera).getByRole('button', { name: '写真3を撮る' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    finish({ data: { photo: { slot: 1, updatedAt: now }, updatedAt: now } });
    expect(await within(camera).findByRole('alert')).toHaveTextContent('写真2を保存できません');
    expect(api.put).toHaveBeenNthCalledWith(2, root + '/record/photos/2', expect.anything(), { timeout: 30_000 });
    expect(within(camera).getByRole('button', { name: '写真1を撮り直す' })).toBeInTheDocument();
    expect(within(camera).getByRole('button', { name: '写真2を撮る' })).toBeInTheDocument();
    expect(api.get).not.toHaveBeenCalled();
  });

  it('送信中に一覧へ戻って開き直しても撮った写真が残り、失敗は一覧にも出す', async () => {
    let fail!: (reason: unknown) => void;
    vi.mocked(api.put).mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    mount([part]);
    click(/スライドガイド/);
    click('写真1を撮る');
    const camera = screen.getByRole('dialog', { name: '写真を撮る' });
    await waitFor(() => expect(within(camera).getByRole('button', { name: '撮る' })).toBeEnabled());
    click('撮る');
    click('閉じる');
    click('一覧');
    click(/スライドガイド/);
    expect(screen.getByRole('img', { name: '写真1' })).toHaveAttribute('src', 'data:image/jpeg;base64,mock-image');
    expect(screen.getByRole('button', { name: 'この記録を消す' })).toBeDisabled();
    click('一覧');
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    fail(Object.assign(new AxiosError(), { response: { status: 500 } }));
    expect(await screen.findByRole('alert')).toHaveTextContent('写真1を保存できません');
    expect(screen.getByRole('button', { name: '票なしで記録' })).toBeInTheDocument();
  });

  it('既存記録が一覧になければ取り直し、既存の票を上書きせずに開く', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({ data: { part, kind: 'actual', targetIds: [part.id] } })
      .mockResolvedValueOnce({ data: { targets: [part], completed: 0, mailDomain: null } });
    vi.mocked(api.put).mockResolvedValue({ data: part });
    mount([]);
    click('票を読む');
    click('読み取り成功');
    await screen.findByRole('heading', { name: 'スライドガイド' });
    expect(api.get).toHaveBeenNthCalledWith(1, '/mobile-placement/stocktake/parts/by-slip', { params: { raw: '0012345601' }, timeout: 8_000 });
    expect(api.get).toHaveBeenNthCalledWith(2, root, { signal: expect.any(AbortSignal), timeout: 8_000 });
    expect(api.put).toHaveBeenCalledWith(root + '/record/slip', { kind: 'actual', raw: '0012345601', onlyIfEmpty: true }, { timeout: 10_000 });
  });

  it('部品を決める画面で票の照合に失敗すると、エラーを表示して保存しない', async () => {
    vi.mocked(api.get).mockRejectedValue(Object.assign(new AxiosError(), { response: { status: 409, data: { message: '票から部品を特定できません' } } }));
    mount([unknown]);
    click(/^部品未定 /);
    click('部品を決める');
    click('票を読む');
    click('読み取り成功');
    expect(await screen.findByRole('alert')).toHaveTextContent('票から部品を特定できません');
    expect(api.put).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('次の票で部品が見つからなければエラーを表示し、新規記録を作らない', async () => {
    vi.mocked(api.get).mockRejectedValue(Object.assign(new AxiosError(), { response: { status: 404 } }));
    mount([part]);
    click(/スライドガイド/);
    click('次の票を読む');
    click('読み取り成功');
    expect(await screen.findByRole('alert')).toHaveTextContent('票を読み取れません');
    expect(api.post).not.toHaveBeenCalled();
    expect(api.put).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'スライドガイド' })).toBeInTheDocument();
  });
});
