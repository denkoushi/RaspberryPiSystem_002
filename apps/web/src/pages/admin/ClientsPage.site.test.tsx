import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mutateAsync = vi.fn(async () => ({}));
const createSiteAsync = vi.fn(async () => ({}));
const saveNetwork = vi.fn(async () => 'device');
const assignRadio = vi.fn();
const removeRadio = vi.fn();
const unassigned = { bssid: 'aa:bb:cc:dd:ee:ff', ssid: 'other', band: null, lastSeenAt: '2026-12-18T03:00:00Z' };
const unassignedRadios: (typeof unassigned)[] = [];
const otherDevice = {
  id: 'second', role: null, maker: null, model: null, spec: null, included: true,
  auto: { maker: null, model: 'AX10', spec: null }, clients: [], radios: []
};
const otherDevices: (typeof otherDevice)[] = [];
const authUser = { role: 'ADMIN' };

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: authUser })
}));

vi.mock('../../api/hooks', () => ({
  useNetworkDevices: () => ({
    query: { data: { devices: [{
      id: 'device', role: 'ルーター', maker: '手入力', model: null, spec: null,
      included: true, clients: ['robodrill01'],
      auto: { maker: 'TP-Link', model: 'Archer AX55', spec: 'Wi-Fi 6 AX3000' },
      radios: [
        { bssid: '02:10:20:30:40:01', ssid: 'Shop_5G', band: '5GHz', clients: ['robodrill01'] },
        { bssid: '02:10:20:30:40:02', ssid: 'Shop', band: '2.4GHz', clients: [] }
      ]
    }, ...otherDevices], unassignedRadios } },
    assign: { mutate: assignRadio, isPending: false, reset: vi.fn() },
    removeRadio: { mutate: removeRadio, isPending: false, reset: vi.fn() },
    save: { mutateAsync: saveNetwork, isPending: false },
    remove: { isPending: false }
  }),
  useClients: () => ({
    isError: false,
    isLoading: false,
    data: [
      {
        id: 'mac',
        name: 'Mac',
        location: null,
        siteKey: null,
        canProxyOtherDevices: true,
        procedureBoardEnabled: true,
        planningBoardOfflineEnabled: true,
        localOperationEnabled: false,
        kioskInitialRoute: 'assembly',
        createdAt: '2026-09-26T00:00:00Z',
        updatedAt: '2026-09-26T00:00:00Z'
      },
      {
        id: 'kiosk',
        name: 'raspi4-sessaku-01',
        location: '第2工場 - Sessaku-01',
        siteKey: '第2工場',
        canProxyOtherDevices: false,
        procedureBoardEnabled: null,
        planningBoardOfflineEnabled: false,
        localOperationEnabled: true,
        statusClientId: 'raspi4-sessaku-01',
        createdAt: '2026-09-26T00:00:00Z',
        updatedAt: '2026-09-26T00:00:00Z'
      }
    ]
  }),
  useClientStatuses: () => ({
    isError: false,
    isLoading: false,
    data: [
      {
        clientId: 'raspi4-sessaku-01',
        hostname: 'sessaku-01-host',
        ipAddress: '100.64.0.10',
        cpuUsage: 12,
        memoryUsage: 40,
        diskUsage: 30,
        temperature: 50,
        uptimeSeconds: 7200,
        lastSeen: '2026-10-02T03:00:00Z',
        stale: false,
        latestLogs: [{ level: 'ERROR', message: 'NFCリーダー切断', createdAt: '2026-10-02T02:59:00Z' }],
        peripherals: [
          { agent: 'nfc', state: 'connected', alertOpen: false },
          { agent: 'barcode', state: 'disconnected', alertOpen: false, acknowledged: true },
          { agent: 'torque', state: 'standby', alertOpen: false }
        ],
        inventory: {
          body: 'Raspberry Pi 4 Model B',
          cpu: 'Cortex-A72 4コア 1.8GHz',
          memory: '4GB',
          storage: 'SD32G',
          storageType: 'microSD',
          capacity: '32GB'
        }
      },
      {
        clientId: 'raspi5-server',
        hostname: 'raspi5-server',
        ipAddress: '100.64.0.1',
        cpuUsage: 20,
        memoryUsage: 50,
        diskUsage: 60,
        temperature: 55,
        uptimeSeconds: 3600,
        lastSeen: '2026-10-02T03:00:00Z',
        stale: false,
        latestLogs: [],
        peripherals: [
          { agent: 'nfc', state: 'disconnected', alertOpen: true },
          { agent: 'barcode', state: 'disconnected', alertOpen: true, stale: true },
          { agent: 'torque', state: 'disconnected', alertOpen: false }
        ],
        inventory: { body: null, cpu: null, memory: null, storage: null, storageType: null, capacity: null }
      }
    ]
  }),
  useClientLogs: () => ({ data: [], isError: false, isLoading: false }),
  useClientMutations: () => ({ update: { mutateAsync, isPending: false } }),
  useSites: () => ({ isError: false, data: [{ key: '第2工場', displayName: '第2工場', sortOrder: 0 }] }),
  useCreateSite: () => ({ mutateAsync: createSiteAsync, isPending: false })
}));

vi.mock('../../api/domains/clients', () => ({ getClientApiKey: vi.fn() }));

import { getClientApiKey } from '../../api/domains/clients';

import { ClientsPage } from './ClientsPage';

const settings = () => within(screen.getByRole('region', { name: '端末の設定' }));

describe('ClientsPage', () => {
  beforeEach(() => {
    vi.mocked(getClientApiKey).mockReset().mockResolvedValue('fixture-requested-key');
    mutateAsync.mockClear();
    assignRadio.mockClear();
    removeRadio.mockClear();
    otherDevices.length = 0;
    unassignedRadios.length = 0;
    createSiteAsync.mockClear();
    authUser.role = 'ADMIN';
  });

  it('電波を機械の下に並べ、自動取得した欄にも手入力できる', async () => {
    render(<ClientsPage />);
    fireEvent.click(screen.getByRole('tab', { name: 'ネットワーク機器' }));
    const editor = within(screen.getByRole('complementary'));
    expect(screen.getAllByText('1台')).toHaveLength(2);
    expect(screen.getByRole('row', { name: /Shop_5G 5GHz 1台/ })).toBeInTheDocument();
    const row = within(screen.getByRole('row', { name: /Shop 2.4GHz -/ }));
    expect(row.getAllByRole('cell')[1]).toHaveTextContent('2.4GHz');
    expect(row.getByRole('combobox')).toHaveValue('device');
    expect(screen.queryByText('どの機械か決まっていない電波')).not.toBeInTheDocument();
    expect(screen.getByText('手入力')).toBeInTheDocument();
    expect(editor.getByText('robodrill01')).toBeInTheDocument();
    expect(editor.getByLabelText('メーカー')).toHaveValue('手入力');
    expect(editor.getByPlaceholderText('Archer AX55')).toHaveValue('');
    expect(editor.getAllByRole('textbox')).toHaveLength(4);
    expect(editor.getByRole('button', { name: '削除' })).toBeInTheDocument();
    fireEvent.change(editor.getByLabelText('型番'), { target: { value: 'AX55' } });
    fireEvent.change(editor.getByLabelText('役割'), { target: { value: '親機' } });
    fireEvent.click(editor.getByRole('switch', { name: '台帳に載せる' }));
    fireEvent.click(editor.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(saveNetwork).toHaveBeenCalledWith({
      id: 'device', payload: { role: '親機', model: 'AX55', included: false }
    }));
  });

  it.each([['device', { deviceId: 'device' }], ['new', { newDevice: true }]] as const)(
    '未割当の電波で機械を選ぶとすぐ割り当てる %s', (value, payload) => {
      unassignedRadios.push(unassigned);
      render(<ClientsPage />);
      fireEvent.click(screen.getByRole('tab', { name: 'ネットワーク機器' }));
      expect(screen.getByRole('heading', { name: 'どの機械か決まっていない電波' })).toBeInTheDocument();
      const select = screen.getByRole('combobox', { name: 'other の機械' });
      expect(screen.getByText(unassigned.bssid)).toBeInTheDocument();
      expect(within(select).getByRole('option', { name: 'ルーター (Archer AX55)' })).toBeInTheDocument();
      expect(within(select).getByRole('option', { name: '新しい機械' })).toBeInTheDocument();
      expect(within(select).queryByRole('option', { name: '決まっていない' })).not.toBeInTheDocument();
      fireEvent.change(select, { target: { value } });
      expect(assignRadio).toHaveBeenCalledWith({ bssid: unassigned.bssid, payload }, expect.any(Object));
    }
  );

  it('割当済みの電波を別の機械に移すか未割当に戻せる', () => {
    otherDevices.push(otherDevice);
    render(<ClientsPage />);
    fireEvent.click(screen.getByRole('tab', { name: 'ネットワーク機器' }));
    const select = screen.getByRole('combobox', { name: 'Shop の機械' });
    const bssid = '02:10:20:30:40:02';
    expect(within(select).getByRole('option', { name: '決まっていない' })).toHaveValue('');
    for (const deviceId of ['second', null]) {
      fireEvent.change(select, { target: { value: deviceId ?? '' } });
      expect(assignRadio).toHaveBeenLastCalledWith({ bssid, payload: { deviceId } }, expect.any(Object));
    }
  });

  it('新しい機械を作るとその機械を編集できる', () => {
    assignRadio.mockImplementationOnce((_, { onSuccess }) => {
      otherDevices.push(otherDevice);
      onSuccess(otherDevice.id);
    });
    render(<ClientsPage />);
    fireEvent.click(screen.getByRole('tab', { name: 'ネットワーク機器' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Shop の機械' }), { target: { value: 'new' } });
    expect(within(screen.getByRole('complementary')).getByRole('heading', { name: 'AX10' })).toBeInTheDocument();
  });

  it('割当の有無にかかわらず確認した電波だけを消す', () => {
    unassignedRadios.push(unassigned);
    render(<ClientsPage />);
    fireEvent.click(screen.getByRole('tab', { name: 'ネットワーク機器' }));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    try {
      const erase = (ssid: string) => fireEvent.change(screen.getByRole('combobox', { name: `${ssid} の機械` }), { target: { value: 'delete' } });
      erase('other');
      expect(removeRadio).not.toHaveBeenCalled();
      erase('other');
      erase('Shop');
      expect(removeRadio.mock.calls).toEqual([[unassigned.bssid], ['02:10:20:30:40:02']]);
      expect(assignRadio).not.toHaveBeenCalled();
    } finally {
      confirm.mockRestore();
    }
  });

  it('手動追加は4欄を入力でき、削除できる', async () => {
    render(<ClientsPage />);
    fireEvent.click(screen.getByRole('tab', { name: 'ネットワーク機器' }));
    fireEvent.click(screen.getByRole('button', { name: '追加' }));
    const editor = within(screen.getByRole('complementary'));
    expect(editor.getAllByRole('textbox')).toHaveLength(4);
    expect(editor.getByRole('button', { name: '削除' })).toBeInTheDocument();
    fireEvent.change(editor.getByLabelText('型番'), { target: { value: 'RT-1' } });
    fireEvent.click(editor.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(saveNetwork).toHaveBeenCalledWith({ id: undefined, payload: { model: 'RT-1' } }));
  });

  it('fetches and copies the key only after ADMIN requests it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<ClientsPage />);
    expect(settings().getByText('APIキー')).toBeInTheDocument();
    expect(settings().queryByText('fixture-requested-key')).not.toBeInTheDocument();
    expect(settings().queryByRole('button', { name: 'コピー' })).not.toBeInTheDocument();
    expect(getClientApiKey).not.toHaveBeenCalled();
    fireEvent.click(settings().getByRole('button', { name: 'キーを表示' }));
    expect(await settings().findByText('fixture-requested-key', { selector: 'code' })).toBeInTheDocument();
    expect(getClientApiKey).toHaveBeenCalledExactlyOnceWith('mac');
    fireEvent.click(settings().getByRole('button', { name: 'コピー' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('fixture-requested-key'));
    expect(await settings().findByRole('button', { name: 'コピー済み' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /raspi4-sessaku-01/ }));
    expect(settings().queryByText('fixture-requested-key')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Mac/ }));
    expect(settings().getByRole('button', { name: 'キーを表示' })).toBeInTheDocument();
    expect(settings().queryByText('fixture-requested-key')).not.toBeInTheDocument();
  });

  it('hides the key section from MANAGER', () => {
    authUser.role = 'MANAGER';
    render(<ClientsPage />);
    expect(settings().queryByText('APIキー')).not.toBeInTheDocument();
    expect(settings().queryByRole('button', { name: 'キーを表示' })).not.toBeInTheDocument();
    expect(getClientApiKey).not.toHaveBeenCalled();
  });

  it('shows a key fetch error and allows retry', async () => {
    vi.mocked(getClientApiKey).mockRejectedValueOnce(new Error('failed'));
    render(<ClientsPage />);
    fireEvent.click(settings().getByRole('button', { name: 'キーを表示' }));
    expect(await settings().findByText('キーの取得に失敗しました。')).toHaveClass('text-red-600');
    fireEvent.click(settings().getByRole('button', { name: 'キーを表示' }));
    expect(await settings().findByText('fixture-requested-key')).toBeInTheDocument();
  });

  it('discards a pending key response after switching devices', async () => {
    let resolveKey!: (key: string) => void;
    vi.mocked(getClientApiKey).mockReturnValueOnce(new Promise(resolve => { resolveKey = resolve; }));
    render(<ClientsPage />);
    fireEvent.click(settings().getByRole('button', { name: 'キーを表示' }));
    fireEvent.click(screen.getByRole('button', { name: /raspi4-sessaku-01/ }));
    resolveKey('old-device-key');
    await waitFor(() => expect(settings().getByRole('button', { name: 'キーを表示' })).toBeEnabled());
    expect(settings().queryByText('old-device-key')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Mac/ }));
    expect(settings().queryByText('old-device-key')).not.toBeInTheDocument();
  });

  it('lets only ADMIN switch proxy operation', () => {
    const { unmount } = render(<ClientsPage />);
    expect(settings().getByRole('switch', { name: '他端末の代理操作を許可' })).toBeEnabled();
    unmount();
    authUser.role = 'MANAGER';
    render(<ClientsPage />);
    expect(settings().getByRole('switch', { name: '他端末の代理操作を許可' })).toBeDisabled();
  });

  it.each(['ADMIN', 'MANAGER'])('allows %s to change the signage flag', async (role) => {
    authUser.role = role;
    render(<ClientsPage />);
    fireEvent.click(settings().getByRole('switch', { name: 'サイネージを許可' }));
    fireEvent.click(settings().getByRole('button', { name: '保存' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({
      id: 'mac', payload: expect.objectContaining({ isSignage: true })
    }));
  });

  it('marks a device without a site and warns in its settings', () => {
    render(<ClientsPage />);
    expect(screen.getByRole('button', { name: /拠点未設定/ })).toHaveTextContent('1');
    expect(settings().getByText('未設定だと製番ボードなどを開けません')).toBeInTheDocument();
  });

  it('keeps the save button on screen and saves a changed start screen', async () => {
    render(<ClientsPage />);
    const save = settings().getByRole('button', { name: '保存' });
    expect(save).toBeDisabled();
    fireEvent.change(settings().getByLabelText('起動先'), { target: { value: 'inventory_haizen' } });
    expect(settings().getByRole('status')).toHaveTextContent('起動先: 組立 → 在庫＞配膳の場所');
    fireEvent.click(save);
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync).toHaveBeenCalledWith({
      id: 'mac',
      payload: expect.objectContaining({ kioskInitialRoute: 'inventory_haizen', name: 'Mac' })
    });
    expect(await settings().findByText('保存しました')).toBeInTheDocument();
  });

  it('saves the chosen site and proxy capability for a device', async () => {
    render(<ClientsPage />);
    fireEvent.change(settings().getByLabelText('拠点'), { target: { value: '第2工場' } });
    fireEvent.click(settings().getByRole('button', { name: '保存' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync).toHaveBeenCalledWith({
      id: 'mac',
      payload: expect.objectContaining({ siteKey: '第2工場', canProxyOtherDevices: true })
    });
  });

  it('defaults the scan mode to shelf and saves grinding arrival with change highlighting', async () => {
    render(<ClientsPage />);
    const scanMode = settings().getByLabelText('スキャン用途');
    const save = settings().getByRole('button', { name: '保存' });
    expect(scanMode).toHaveValue('shelf');
    expect(save).toBeDisabled();
    fireEvent.change(scanMode, { target: { value: 'grinding_arrival' } });
    expect(scanMode).toHaveClass('border-emerald-600', 'bg-emerald-50');
    expect(settings().getByRole('status')).toHaveTextContent('スキャン用途: 棚 → 研削の着');
    fireEvent.click(save);
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledExactlyOnceWith({
      id: 'mac',
      payload: expect.objectContaining({ haizenScanMode: 'grinding_arrival' })
    }));
  });

  it('keeps an unsaved edit when another device is opened', () => {
    render(<ClientsPage />);
    fireEvent.click(settings().getByRole('switch', { name: 'Zero2W配膳エッジ端末として扱う' }));
    fireEvent.click(screen.getByRole('button', { name: /raspi4-sessaku-01/ }));
    expect(settings().getByRole('button', { name: '保存' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Mac.*未保存/ }));
    expect(settings().getByRole('switch', { name: 'Zero2W配膳エッジ端末として扱う' })).toBeChecked();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it('shows, preserves and submits the procedure board capability', async () => {
    render(<ClientsPage />);
    expect(settings().getByRole('switch', { name: '手順づくりを許可' })).toBeChecked();
    fireEvent.change(settings().getByLabelText('起動先'), { target: { value: 'borrow_tag' } });
    fireEvent.click(settings().getByRole('button', { name: '保存' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ id: 'mac', payload: expect.objectContaining({ procedureBoardEnabled: true }) }));
    fireEvent.click(settings().getByRole('switch', { name: '手順づくりを許可' }));
    fireEvent.click(screen.getByRole('button', { name: /raspi4-sessaku-01/ }));
    expect(settings().getByRole('switch', { name: '手順づくりを許可' })).not.toBeChecked();
    expect(settings().getByRole('button', { name: '保存' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Mac.*未保存/ }));
    expect(settings().getByRole('switch', { name: '手順づくりを許可' })).not.toBeChecked();
    fireEvent.click(settings().getByRole('button', { name: '保存' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenLastCalledWith({ id: 'mac', payload: expect.objectContaining({ procedureBoardEnabled: false }) }));
  });

  it('shows, preserves and submits the planning board offline capability', async () => {
    render(<ClientsPage />);
    expect(screen.getByTitle('圏外表示')).toHaveTextContent(/^圏外$/);
    expect(screen.getByTitle('ローカル運用')).toHaveTextContent(/^ローカル$/);
    expect(settings().getByRole('switch', { name: '圏外表示を許可' })).toBeChecked();
    expect(settings().getByRole('switch', { name: 'ローカル運用を許可' })).not.toBeChecked();
    fireEvent.change(settings().getByLabelText('起動先'), { target: { value: 'borrow_tag' } });
    fireEvent.click(settings().getByRole('button', { name: '保存' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ id: 'mac', payload: expect.objectContaining({ planningBoardOfflineEnabled: true, localOperationEnabled: false }) }));
    fireEvent.click(settings().getByRole('switch', { name: 'ローカル運用を許可' }));
    expect(settings().getByRole('switch', { name: '圏外表示を許可' })).toBeChecked();
    fireEvent.click(settings().getByRole('switch', { name: '圏外表示を許可' }));
    fireEvent.click(screen.getByRole('button', { name: /raspi4-sessaku-01/ }));
    expect(settings().getByRole('switch', { name: '圏外表示を許可' })).not.toBeChecked();
    expect(settings().getByRole('button', { name: '保存' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Mac.*未保存/ }));
    expect(settings().getByRole('switch', { name: 'ローカル運用を許可' })).toBeChecked();
    fireEvent.click(settings().getByRole('button', { name: '保存' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenLastCalledWith({ id: 'mac', payload: expect.objectContaining({ planningBoardOfflineEnabled: false, localOperationEnabled: true }) }));
  });

  it('joins the status report to its device and lists reports without a device', () => {
    render(<ClientsPage />);
    expect(screen.getByRole('button', { name: /エラーあり/ })).toHaveTextContent('2');
    fireEvent.click(screen.getByRole('button', { name: /raspi4-sessaku-01/ }));
    expect(settings().getByText('オンライン')).toBeInTheDocument();
    expect(settings().getByText('NFCリーダー切断')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /raspi5-server/ }));
    expect(settings().getByText('台帳にない端末です（稼働状況のみ）。')).toBeInTheDocument();
    expect(settings().queryByRole('button', { name: '保存' })).not.toBeInTheDocument();
  });

  it('shows the reported model and storage only for a device that reported them', () => {
    render(<ClientsPage />);
    fireEvent.click(screen.getByRole('button', { name: /raspi4-sessaku-01/ }));
    expect(settings().getByText('本体').nextSibling).toHaveTextContent('Raspberry Pi 4 Model B');
    expect(settings().getByText('ストレージ').nextSibling).toHaveTextContent('SD32G');
    expect(settings().getByText('種類').nextSibling).toHaveTextContent('microSD');
    expect(settings().getByText('容量').nextSibling).toHaveTextContent('32GB');
    fireEvent.click(screen.getByRole('button', { name: /raspi5-server/ }));
    expect(settings().queryByText('本体')).not.toBeInTheDocument();
  });

  it('shows one chip per peripheral with its state and counts open disconnections as errors', () => {
    render(<ClientsPage />);
    expect(screen.getByRole('columnheader', { name: '機器' })).toBeInTheDocument();
    expect(screen.getByTitle('つながっている')).toHaveTextContent('NFC');
    expect(screen.getByTitle('外れている(確認済み)')).toHaveTextContent('バーコード');
    expect(screen.getByTitle('待機中(使用権なし)')).toHaveTextContent('トルク');
    expect(screen.getByTitle('外れている')).toHaveTextContent('NFC');
    expect(screen.getByTitle('応答なし')).toHaveTextContent('バーコード');
    expect(screen.getByTitle('つながっていない')).toHaveTextContent('トルク');
  });

  it('rejects a site name containing the location delimiter before calling the API', async () => {
    render(<ClientsPage />);
    fireEvent.click(screen.getByRole('tab', { name: '拠点' }));
    fireEvent.change(screen.getByLabelText('新しい拠点名'), { target: { value: 'A - B' } });
    fireEvent.click(screen.getByRole('button', { name: '拠点を追加' }));
    expect(await screen.findByText('拠点名に「 - 」は使えません。')).toBeInTheDocument();
    expect(createSiteAsync).not.toHaveBeenCalled();
  });
});
