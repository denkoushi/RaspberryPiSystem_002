import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { inventoryKeys } from '../api/queryKeys/itemInventory';
import { kioskWebNavigation } from '../features/kiosk/kioskWebActivation';

import { KioskLayout } from './KioskLayout';

const palletReplay = vi.hoisted(() => ({ hook: vi.fn() }));
vi.mock('../features/kiosk/photoBorrow/offline/usePhotoBorrowOutboxReplay', () => ({ usePhotoBorrowOutboxReplay: vi.fn() }));
vi.mock('../features/kiosk/pallet-visualization/offline/usePalletOutboxReplay', () => ({ usePalletOutboxReplay: palletReplay.hook }));

const replay = vi.hoisted(() => ({ flush: vi.fn(), onSent: vi.fn(), offSent: vi.fn(), invalidateQueries: vi.fn() }));
vi.mock('../features/kiosk/inventory/offline/inventoryOutboxRunner', () => ({ inventoryOutboxRunner: () => replay }));
vi.mock('@tanstack/react-query', async importOriginal => ({
  ...await importOriginal<typeof import('@tanstack/react-query')>(),
  useQueryClient: () => replay,
}));

const revealMode = vi.hoisted(() => ({ real: false }));
const acknowledgeDeployStatus = vi.fn();
const proveNfcRuntimeReady = vi.fn();
let deployStatusError = false;
let deployStatus: Record<string, unknown> | undefined;
const BUNDLE_RELEASE_SHA = 'a'.repeat(40);
const OTHER_RELEASE_SHA = 'b'.repeat(40);
const RELEASE_VERIFICATION_ID = '1'.repeat(32);
const ROLLBACK_VERIFICATION_ID = '2'.repeat(32);

vi.mock('../api/client', () => ({
  getResolvedClientKey: () => 'client-key',
  setClientKeyHeader: vi.fn()
}));

vi.mock('../api/domains/system', () => ({
  acknowledgeDeployStatus: (...args: unknown[]) => acknowledgeDeployStatus(...args)
}));

vi.mock('../api/hooks', () => ({
  useDeployStatus: () => ({ data: deployStatus, isError: deployStatusError }),
  useKioskCallTargets: () => ({ data: { selfClientId: 'kiosk-1' } }),
  useKioskConfig: () => ({ data: {} })
}));

vi.mock('../features/nfc/nfcRuntimeContract', () => ({
  resolveNfcRuntimeContract: () => ({
    policy: 'localOnly',
    streamUrls: ['ws://localhost:7071/stream'],
    statusUrl: 'http://127.0.0.1:7071/api/agent/status'
  }),
  proveNfcRuntimeReady: (...args: unknown[]) => proveNfcRuntimeReady(...args)
}));

vi.mock('../components/kiosk/KioskHeader', () => ({ KioskHeader: () => <div>kiosk-header</div> }));
vi.mock('../components/kiosk/KioskMaintenanceScreen', () => ({ KioskMaintenanceScreen: () => <div>maintenance-screen</div> }));
vi.mock('../features/kiosk/connectivity/KioskConnectivityStatus', () => ({
  KioskConnectivityStatus: ({
    hidden,
    allowInteraction,
    allowInteractionWhenLocalOperation
  }: {
    hidden: boolean;
    allowInteraction: boolean;
    allowInteractionWhenLocalOperation?: boolean;
  }) => (
    <div
      data-interactive={allowInteraction}
      data-interactive-when-local={allowInteractionWhenLocalOperation}
    >
      {hidden ? 'connectivity-hidden' : 'connectivity-status'}
    </div>
  )
}));
vi.mock('../components/KioskRedirect', () => ({ KioskRedirect: () => <div>normal-kiosk-content</div> }));
vi.mock('../features/kiosk/InventoryNfcRouter', () => ({ InventoryNfcRouter: () => null }));
vi.mock('../hooks/useKioskBottomRightHeaderReveal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useKioskBottomRightHeaderReveal')>();
  return {
    useKioskBottomRightHeaderReveal: (...args: Parameters<typeof actual.useKioskBottomRightHeaderReveal>) => revealMode.real
      ? actual.useKioskBottomRightHeaderReveal(...args)
      : {
        isVisible: true,
        close: vi.fn(),
        onHotZoneEnter: vi.fn(),
        onHeaderMouseEnter: vi.fn(),
        onHeaderMouseLeave: vi.fn()
      }
  };
});

describe('KioskLayout deploy status handling', () => {
  it.each(['/kiosk/photo', '/kiosk/photo/'])('keeps the connectivity band interactive only during local operation on %s', path => {
    deployStatus = { isMaintenance: false };
    render(<MemoryRouter initialEntries={[path]}><KioskLayout /></MemoryRouter>);
    const status = screen.getByText('connectivity-status');
    expect(status).toHaveAttribute('data-interactive', 'false');
    expect(status).toHaveAttribute('data-interactive-when-local', 'true');
  });

  it.each([['/kiosk/assembly/check-sheets', false], ['/kiosk/assembly/manuals', false], ['/kiosk/assembly/manuals/workshop', false], ['/kiosk/assembly', true]])('reserves the full height for assembly workspaces (%s)', (path, padded) => {
    deployStatus = { isMaintenance: false };
    render(<MemoryRouter initialEntries={[path]}><KioskLayout /></MemoryRouter>);
    const main = screen.getByRole('main');
    if (padded) expect(main).toHaveClass('px-4', 'py-4');
    else { expect(main).toHaveClass('overflow-hidden'); expect(main).not.toHaveClass('px-4', 'py-4'); }
  });

  beforeEach(() => {
    palletReplay.hook.mockClear();
    replay.flush.mockReset().mockResolvedValue(undefined);
    replay.onSent.mockReset().mockReturnValue(replay.offSent);
    replay.offSent.mockReset();
    replay.invalidateQueries.mockReset();
    revealMode.real = false;
    deployStatus = undefined;
    deployStatusError = false;
    acknowledgeDeployStatus.mockReset();
    acknowledgeDeployStatus.mockResolvedValue({ acknowledged: true });
    proveNfcRuntimeReady.mockReset();
    proveNfcRuntimeReady.mockResolvedValue(true);
    vi.spyOn(kioskWebNavigation, 'replace').mockImplementation(() => undefined);
    window.sessionStorage.clear();
    vi.stubEnv('VITE_RELEASE_SHA', BUNDLE_RELEASE_SHA);
  });

  it.each([
    ['/kiosk/tag', true], ['/kiosk/portal', true], ['/kiosk/inventory', true],
    ['/kiosk/production-schedule/planning-board', false], ['/kiosk/mobile-placement/shelf-master', false],
    ['/kiosk/inventory/haizen', false], ['/kiosk/purchase-order-lookup', false], ['/kiosk/viewer', false]
  ])('shows the shared offline band on %s: %s', (path, shared) => {
    deployStatus = { isMaintenance: false };
    render(<MemoryRouter initialEntries={[path]}><KioskLayout /></MemoryRouter>);
    expect(screen.getByText(shared ? 'connectivity-status' : 'connectivity-hidden')).toBeInTheDocument();
    expect(document.getElementById('planning-board-connectivity-slot') === null).toBe(path !== '/kiosk/production-schedule/planning-board');
  });

  it('keeps replay running after leaving inventory, invalidates after sending, and cleans up', async () => {
    vi.useFakeTimers();
    deployStatus = { isMaintenance: false };
    let navigate!: ReturnType<typeof useNavigate>;
    function Driver() {
      navigate = useNavigate();
      return <KioskLayout />;
    }
    const { unmount } = render(<MemoryRouter initialEntries={['/kiosk/inventory']}><Driver /></MemoryRouter>);
    expect(replay.flush).toHaveBeenCalledTimes(1);
    act(() => { navigate('/kiosk/tag'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(replay.flush).toHaveBeenCalledTimes(2);
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(replay.flush).toHaveBeenCalledTimes(3);
    replay.onSent.mock.calls[0][0]();
    expect(replay.invalidateQueries.mock.calls.map(([options]) => options.queryKey)).toEqual([
      inventoryKeys.itemsAll, inventoryKeys.tagsAll, inventoryKeys.historyAll,
    ]);
    unmount();
    await vi.advanceTimersByTimeAsync(30_000);
    window.dispatchEvent(new Event('online'));
    expect(replay.flush).toHaveBeenCalledTimes(3);
    expect(replay.offSent).toHaveBeenCalledOnce();
  });

  it('does not mount kiosk content before the initial deploy status is known', () => {
    const { rerender } = render(
      <MemoryRouter initialEntries={['/kiosk']}><KioskLayout /></MemoryRouter>
    );

    expect(screen.getByText('maintenance-screen')).toBeInTheDocument();
    expect(screen.queryByText('normal-kiosk-content')).not.toBeInTheDocument();

    deployStatus = { isMaintenance: false };
    rerender(<MemoryRouter initialEntries={['/kiosk']}><KioskLayout /></MemoryRouter>);

    expect(screen.getByText('normal-kiosk-content')).toBeInTheDocument();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each(['/kiosk/mobile-placement', '/kiosk/purchase-order-lookup'])('mounts the offline mobile shell at %s without deploy status', (path) => {
    const meta = document.createElement('meta');
    meta.name = 'mobile-app-shell-offline';
    document.head.append(meta);
    try {
      const { rerender } = render(<MemoryRouter initialEntries={[path]}><KioskLayout /></MemoryRouter>);
      expect(screen.getByText('normal-kiosk-content')).toBeInTheDocument();
      expect(screen.queryByText('maintenance-screen')).not.toBeInTheDocument();
      deployStatus = { isMaintenance: true };
      rerender(<MemoryRouter initialEntries={[path]}><KioskLayout /></MemoryRouter>);
      expect(screen.getByText('maintenance-screen')).toBeInTheDocument();
    } finally { meta.remove(); }
  });

  it.each([
    ['/kiosk/mobile-placement', true], ['/kiosk/purchase-order-lookup', true], ['/kiosk/tag', false]
  ])('handles a failed initial deploy-status API only for mobile (%s)', (path, mobile) => {
    deployStatusError = true;
    render(<MemoryRouter initialEntries={[path]}><KioskLayout /></MemoryRouter>);
    expect(screen.queryByText('normal-kiosk-content') !== null).toBe(mobile);
    expect(screen.queryByText('maintenance-screen') !== null).toBe(!mobile);
  });

  it('keeps other kiosks fail-closed even when offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    render(<MemoryRouter initialEntries={['/kiosk/tag']}><KioskLayout /></MemoryRouter>);
    expect(screen.getByText('maintenance-screen')).toBeInTheDocument();
  });

  it('keeps the normal kiosk usable while acknowledging a pre-notice once', async () => {
    deployStatus = {
      isMaintenance: false,
      runId: 'run-notice',
      preNotice: { scheduledAt: '2026-07-13T00:01:00.000Z' }
    };
    render(<MemoryRouter initialEntries={['/kiosk']}><KioskLayout /></MemoryRouter>);

    expect(screen.getByText('normal-kiosk-content')).toBeInTheDocument();
    expect(screen.getByTestId('kiosk-deploy-pre-notice')).toBeInTheDocument();
    await waitFor(() => expect(acknowledgeDeployStatus).toHaveBeenCalledWith('run-notice', 'notice'));
  });

  it('replaces normal kiosk content only after maintenance begins', async () => {
    deployStatus = { isMaintenance: true, runId: 'run-maintenance', phase: 'preparing' };
    render(<MemoryRouter initialEntries={['/kiosk']}><KioskLayout /></MemoryRouter>);

    expect(screen.getByText('maintenance-screen')).toBeInTheDocument();
    expect(screen.queryByText('normal-kiosk-content')).not.toBeInTheDocument();
    await waitFor(() => expect(acknowledgeDeployStatus).toHaveBeenCalledWith('run-maintenance', 'maintenance'));
    expect(acknowledgeDeployStatus.mock.calls.some(([, phase]) => phase === 'ready')).toBe(false);
  });

  it('acknowledges ready with the actual compiled release SHA and keeps maintenance visible', async () => {
    deployStatus = {
      isMaintenance: true,
      runId: 'run-verifying',
      phase: 'verifying',
      desiredReleaseSha: BUNDLE_RELEASE_SHA,
      verificationId: RELEASE_VERIFICATION_ID
    };
    render(<MemoryRouter initialEntries={['/kiosk']}><KioskLayout /></MemoryRouter>);

    expect(screen.getByText('maintenance-screen')).toBeInTheDocument();
    await waitFor(() => expect(acknowledgeDeployStatus).toHaveBeenCalledWith(
      'run-verifying',
      'ready',
      BUNDLE_RELEASE_SHA,
      RELEASE_VERIFICATION_ID
    ));
  });

  it('withholds ready acknowledgement while the local NFC proof is unhealthy', async () => {
    proveNfcRuntimeReady.mockResolvedValue(false);
    deployStatus = {
      isMaintenance: true,
      runId: 'run-nfc-unhealthy',
      phase: 'verifying',
      desiredReleaseSha: BUNDLE_RELEASE_SHA,
      verificationId: RELEASE_VERIFICATION_ID
    };
    render(<MemoryRouter initialEntries={['/kiosk']}><KioskLayout /></MemoryRouter>);

    await waitFor(() => expect(proveNfcRuntimeReady).toHaveBeenCalled());
    expect(
      acknowledgeDeployStatus.mock.calls.some(([, phase]) => phase === 'ready')
    ).toBe(false);
  });

  it('does not let a cached stale bundle acknowledge a newer desired release', async () => {
    deployStatus = {
      isMaintenance: true,
      runId: 'run-cached-bundle',
      phase: 'verifying',
      desiredReleaseSha: OTHER_RELEASE_SHA,
      verificationId: RELEASE_VERIFICATION_ID
    };
    render(<MemoryRouter initialEntries={['/kiosk']}><KioskLayout /></MemoryRouter>);

    expect(screen.getByText('maintenance-screen')).toBeInTheDocument();
    await waitFor(() => expect(acknowledgeDeployStatus).toHaveBeenCalledWith(
      'run-cached-bundle',
      'maintenance'
    ));
    expect(acknowledgeDeployStatus.mock.calls.some(([, phase]) => phase === 'ready')).toBe(false);
    expect(kioskWebNavigation.replace).toHaveBeenCalledOnce();
  });

  it.each([
    ['missing', undefined],
    ['malformed', 'not-a-release-sha'],
    ['uppercase', BUNDLE_RELEASE_SHA.toUpperCase()]
  ])('does not acknowledge ready from a %s compiled release identity', async (_name, compiledReleaseSha) => {
    vi.stubEnv('VITE_RELEASE_SHA', compiledReleaseSha);
    deployStatus = {
      isMaintenance: true,
      runId: `run-${_name}`,
      phase: 'verifying',
      desiredReleaseSha: BUNDLE_RELEASE_SHA,
      verificationId: RELEASE_VERIFICATION_ID
    };
    render(<MemoryRouter initialEntries={['/kiosk']}><KioskLayout /></MemoryRouter>);

    expect(screen.getByText('maintenance-screen')).toBeInTheDocument();
    await waitFor(() => expect(acknowledgeDeployStatus).toHaveBeenCalledWith(
      `run-${_name}`,
      'maintenance'
    ));
    expect(acknowledgeDeployStatus.mock.calls.some(([, phase]) => phase === 'ready')).toBe(false);
  });

  it('does not acknowledge malformed desired identity or use it as the bundle identity', async () => {
    vi.stubEnv('VITE_RELEASE_SHA', OTHER_RELEASE_SHA);
    deployStatus = {
      isMaintenance: true,
      runId: 'run-invalid-desired',
      phase: 'verifying',
      desiredReleaseSha: BUNDLE_RELEASE_SHA.toUpperCase(),
      verificationId: RELEASE_VERIFICATION_ID
    };
    render(<MemoryRouter initialEntries={['/kiosk']}><KioskLayout /></MemoryRouter>);

    expect(screen.getByText('maintenance-screen')).toBeInTheDocument();
    await waitFor(() => expect(acknowledgeDeployStatus).toHaveBeenCalledWith(
      'run-invalid-desired',
      'maintenance'
    ));
    expect(acknowledgeDeployStatus.mock.calls.some(([, phase]) => phase === 'ready')).toBe(false);
  });

  it.each([
    ['missing', undefined],
    ['malformed', 'not-a-verification-id'],
    ['uppercase', 'A'.repeat(32)]
  ])('does not acknowledge ready with a %s verification ID', async (_name, verificationId) => {
    deployStatus = {
      isMaintenance: true,
      runId: `run-verification-${_name}`,
      phase: 'verifying',
      desiredReleaseSha: BUNDLE_RELEASE_SHA,
      verificationId
    };
    render(<MemoryRouter initialEntries={['/kiosk']}><KioskLayout /></MemoryRouter>);

    expect(screen.getByText('maintenance-screen')).toBeInTheDocument();
    await waitFor(() => expect(acknowledgeDeployStatus).toHaveBeenCalledWith(
      `run-verification-${_name}`,
      'maintenance'
    ));
    expect(acknowledgeDeployStatus.mock.calls.some(([, phase]) => phase === 'ready')).toBe(false);
  });

  it('retries the same ready challenge after a transient acknowledgement failure', async () => {
    let readyAttempts = 0;
    acknowledgeDeployStatus.mockImplementation(async (_runId: string, phase: string) => {
      if (phase === 'ready' && readyAttempts++ === 0) {
        throw new Error('transient ready acknowledgement failure');
      }
      return { acknowledged: true };
    });
    deployStatus = {
      isMaintenance: true,
      runId: 'run-retry',
      phase: 'verifying',
      desiredReleaseSha: BUNDLE_RELEASE_SHA,
      verificationId: RELEASE_VERIFICATION_ID
    };
    render(<MemoryRouter initialEntries={['/kiosk']}><KioskLayout /></MemoryRouter>);

    await waitFor(() => expect(
      acknowledgeDeployStatus.mock.calls.filter(([, phase]) => phase === 'ready')
    ).toEqual([[
      'run-retry',
      'ready',
      BUNDLE_RELEASE_SHA,
      RELEASE_VERIFICATION_ID
    ]]));

    await waitFor(() => expect(
      acknowledgeDeployStatus.mock.calls.filter(([, phase]) => phase === 'ready')
    ).toEqual([
      ['run-retry', 'ready', BUNDLE_RELEASE_SHA, RELEASE_VERIFICATION_ID],
      ['run-retry', 'ready', BUNDLE_RELEASE_SHA, RELEASE_VERIFICATION_ID]
    ]), { timeout: 2500 });
  });

  it('sends one ready acknowledgement per verification cycle', async () => {
    deployStatus = {
      isMaintenance: true,
      runId: 'run-repeat',
      phase: 'verifying',
      desiredReleaseSha: BUNDLE_RELEASE_SHA,
      verificationCycle: 'release',
      verificationId: RELEASE_VERIFICATION_ID
    };
    const { rerender } = render(
      <MemoryRouter initialEntries={['/kiosk']}><KioskLayout /></MemoryRouter>
    );
    await waitFor(() => expect(
      acknowledgeDeployStatus.mock.calls.filter(([, phase]) => phase === 'ready')
    ).toHaveLength(1));

    deployStatus = { ...deployStatus };
    rerender(<MemoryRouter initialEntries={['/kiosk']}><KioskLayout /></MemoryRouter>);
    expect(acknowledgeDeployStatus.mock.calls.filter(([, phase]) => phase === 'ready')).toHaveLength(1);

    deployStatus = {
      isMaintenance: true,
      runId: 'run-repeat',
      phase: 'verifying',
      desiredReleaseSha: BUNDLE_RELEASE_SHA,
      verificationCycle: 'rollback',
      verificationId: ROLLBACK_VERIFICATION_ID
    };
    rerender(<MemoryRouter initialEntries={['/kiosk']}><KioskLayout /></MemoryRouter>);
    await waitFor(() => expect(
      acknowledgeDeployStatus.mock.calls.filter(([, phase]) => phase === 'ready')
    ).toHaveLength(2));
    expect(
      acknowledgeDeployStatus.mock.calls.filter(([, phase]) => phase === 'ready')
    ).toEqual([
      ['run-repeat', 'ready', BUNDLE_RELEASE_SHA, RELEASE_VERIFICATION_ID],
      ['run-repeat', 'ready', BUNDLE_RELEASE_SHA, ROLLBACK_VERIFICATION_ID]
    ]);
  });

  it('uses a hidden bottom dock and a handle on non-immersive call routes', () => {
    revealMode.real = true;
    deployStatus = { isMaintenance: false };
    const { container } = render(<MemoryRouter initialEntries={['/kiosk/call']}><KioskLayout /></MemoryRouter>);
    const dock = container.querySelector('header')!;
    expect(dock).toHaveClass('fixed', 'bottom-0', 'pointer-events-none', 'invisible', 'translate-y-full');
    expect(dock).toHaveAttribute('inert');
    expect(dock).toHaveAttribute('aria-hidden', 'true');
    const handle = screen.getByRole('button', { name: 'メニューを開く' });
    expect(handle).toHaveAttribute('aria-expanded', 'false');
    expect(handle).toHaveAttribute('aria-controls', dock.id);
    expect(screen.getByRole('main').parentElement).toHaveClass('min-h-dvh');
    fireEvent.click(handle);
    expect(dock).toHaveClass('visible', 'translate-y-0');
    expect(dock).not.toHaveAttribute('inert');
    expect(handle).not.toBeVisible();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(dock).toHaveAttribute('inert');
    expect(handle).toBeVisible();
  });

  it.each([
    ['/kiosk/mobile-placement/schedule-seibans', 'z-[41]'],
    ['/kiosk/mobile-placement/schedule-seibans/S001', 'z-[41]'],
    ['/kiosk/call', 'z-40']
  ])('places the handle above the standalone schedule only on its routes (%s)', (path, layer) => {
    revealMode.real = true;
    deployStatus = { isMaintenance: false };
    render(<MemoryRouter initialEntries={[path]}><KioskLayout /></MemoryRouter>);
    expect(screen.getByRole('button', { name: 'メニューを開く' })).toHaveClass(layer);
  });

  it('reveals on handle hover and closes after leave or outside pointerdown', () => {
    vi.useFakeTimers();
    revealMode.real = true;
    deployStatus = { isMaintenance: false };
    const { container } = render(<MemoryRouter initialEntries={['/kiosk/call']}><KioskLayout /></MemoryRouter>);
    const dock = container.querySelector('header')!;
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'メニューを開く' }));
    fireEvent.mouseEnter(dock);
    fireEvent.mouseLeave(dock);
    act(() => vi.advanceTimersByTime(199));
    expect(dock).toHaveClass('visible');
    act(() => vi.advanceTimersByTime(1));
    expect(dock).toHaveClass('invisible');
    fireEvent.mouseMove(window, { clientX: window.innerWidth - 2, clientY: window.innerHeight - 2 });
    expect(dock).toHaveClass('visible');
    fireEvent.pointerDown(screen.getByRole('main'));
    expect(dock).toHaveClass('invisible');
  });

  it('keeps the dock open while a dock overlay handles leave, Escape and pointerdown', () => {
    vi.useFakeTimers();
    revealMode.real = true;
    deployStatus = { isMaintenance: false };
    const { container } = render(<MemoryRouter initialEntries={['/kiosk/call']}><KioskLayout /></MemoryRouter>);
    const dock = container.querySelector('header')!;
    fireEvent.click(screen.getByRole('button', { name: 'メニューを開く' }));
    const overlayMarker = screen.getByText('kiosk-header');
    overlayMarker.setAttribute('data-kiosk-dock-overlay', 'true');
    fireEvent.mouseLeave(dock);
    act(() => vi.advanceTimersByTime(200));
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.pointerDown(document.body);
    expect(dock).toHaveClass('visible');
    overlayMarker.removeAttribute('data-kiosk-dock-overlay');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(dock).toHaveClass('invisible');
  });
});

it('keeps the portal header visible at the top without a dock handle', () => {
  deployStatus = { isMaintenance: false };
  revealMode.real = true;
  render(<MemoryRouter initialEntries={['/kiosk/portal']}><KioskLayout /></MemoryRouter>);
  const header = screen.getByRole('banner');
  expect(header).toHaveAttribute('aria-hidden', 'false');
  expect(header).not.toHaveAttribute('inert');
  expect(header).not.toHaveClass('fixed');
  expect(screen.queryByRole('button', { name: 'メニューを開く' })).not.toBeInTheDocument();
  expect(screen.getByRole('main')).toHaveClass('overflow-hidden');
  revealMode.real = false;
});

describe('pallet replay integration', () => {
  it('starts replay even before server status opens kiosk content', () => {
    deployStatus = undefined;
    render(<MemoryRouter><KioskLayout /></MemoryRouter>);
    expect(palletReplay.hook).toHaveBeenCalled();
    expect(screen.queryByText('normal-kiosk-content')).not.toBeInTheDocument();
  });
});
