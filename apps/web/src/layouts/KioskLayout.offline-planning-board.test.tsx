import { render, screen } from '@testing-library/react';
import { useContext, useLayoutEffect } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';

import { api } from '../api/client';
import { getResolvedClientKey } from '../api/http';
import { DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG } from '../features/kiosk/grindingPlanningBoard/offline/planningBoardOfflineConfig';
import { PlanningBoardDeployConfirmed, usePlanningBoardOffline } from '../features/kiosk/grindingPlanningBoard/offline/planningBoardOfflineContext';
import { PlanningBoardOfflineProvider } from '../features/kiosk/grindingPlanningBoard/offline/PlanningBoardOfflineProvider';

import { KioskLayout } from './KioskLayout';

const board = '/kiosk/production-schedule/planning-board';
const config = { ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true, localOperationEnabled: true };
const status: { data?: { isMaintenance: boolean }; isError: boolean } = { isError: false };
vi.mock('../api/http', async original => ({ ...await original<typeof import('../api/http')>(), getResolvedClientKey: vi.fn(() => 'ssd') }));
vi.mock('../api/hooks', () => ({
  useDeployStatus: () => status, useKioskConfig: () => ({}), useKioskCallTargets: () => ({})
}));
vi.mock('../features/kiosk/grindingPlanningBoard/offline/usePlanningBoardOfflineConfig', () => ({ usePlanningBoardOfflineConfig: () => config }));
vi.mock('../features/kiosk/useKioskSessionBootstrap', () => ({ useKioskSessionBootstrap: vi.fn() }));
vi.mock('../features/kiosk/useKioskSeamlessWebUpdate', () => ({ useKioskSeamlessWebUpdate: vi.fn() }));
vi.mock('../features/kiosk/inventory/offline/useInventoryOutboxReplay', () => ({ useInventoryOutboxReplay: vi.fn() }));
vi.mock('../features/kiosk/loan/offline/useLoanOutboxReplay', () => ({ useLoanOutboxReplay: vi.fn() }));
vi.mock('../features/kiosk/photoBorrow/offline/usePhotoBorrowOutboxReplay', () => ({ usePhotoBorrowOutboxReplay: vi.fn() }));
vi.mock('../features/kiosk/pallet-visualization/offline/usePalletOutboxReplay', () => ({ usePalletOutboxReplay: vi.fn() }));
vi.mock('../features/kiosk/InventoryNfcRouter', () => ({ InventoryNfcRouter: () => null }));
vi.mock('../components/KioskRedirect', () => ({ KioskRedirect: () => null }));
vi.mock('../components/kiosk/KioskHeader', () => ({ KioskHeader: () => <span>header</span> }));
vi.mock('../components/kiosk/KioskMaintenanceScreen', () => ({ KioskMaintenanceScreen: () => <span>maintenance</span> }));

function Child() {
  const deployStatusConfirmed = useContext(PlanningBoardDeployConfirmed);
  const { enabled } = usePlanningBoardOffline();
  return <span>{enabled && (deployStatusConfirmed ? 'confirmed' : 'unconfirmed')}</span>;
}

function mount(path = board, enabled = true) {
  localStorage.setItem('kiosk.local-operation.enabled:ssd', String(enabled));
  render(<MemoryRouter initialEntries={[path]}><Routes><Route element={<KioskLayout />}>
    <Route path="*" element={<PlanningBoardOfflineProvider config={config}><Child /></PlanningBoardOfflineProvider>} />
  </Route></Routes></MemoryRouter>);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(getResolvedClientKey).mockReturnValue('ssd');
  localStorage.clear();
  document.querySelector('meta[name="kiosk-planning-board-offline"]')?.remove();
  status.data = undefined;
  status.isError = false;
});

it.each(['offline', 'meta', 'error'])('mounts the board with unknown status on %s', mode => {
  if (mode === 'offline') vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  if (mode === 'meta') document.head.insertAdjacentHTML('beforeend', '<meta name="kiosk-planning-board-offline" content="1">');
  status.isError = mode === 'error';
  mount(board + '/');
  expect(screen.getByText('unconfirmed')).toBeInTheDocument();
  expect(screen.getByText('header')).toBeInTheDocument();
  expect(document.getElementById('planning-board-connectivity-slot')).toBeInTheDocument();
  expect(screen.queryByTestId('kiosk-input-lock')).toBeNull();
});

it.each([[board, false], ['/kiosk/production-schedule', true], [board + '-other', true]] as const)(
  'fails closed on %s enabled=%s', (path, enabled) => {
    status.isError = true;
    mount(path, enabled);
    expect(screen.getByText('maintenance')).toBeInTheDocument();
  });

it.each(['client-key-ssd', 'client-key-other'])('rechecks the resolved terminal after redirect for %s', key => {
  vi.mocked(getResolvedClientKey).mockReturnValue(key);
  localStorage.setItem('kiosk.local-operation.enabled:client-key-ssd', 'true');
  status.isError = true;
  mount(board + '?clientKey=' + key + '&_appRef=1');
  expect(screen.getByText(key === 'client-key-ssd' ? 'unconfirmed' : 'maintenance')).toBeInTheDocument();
});

it('honors explicit maintenance even offline', () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  status.data = { isMaintenance: true };
  mount();
  expect(screen.getByText('maintenance')).toBeInTheDocument();
});

it('keeps the same gate closed after a successful board refresh until deployment is confirmed', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    status: 200, data: { dailyHoursByResource: {}, runsThroughBreaksResources: [] }
  });
  let gate!: ReturnType<typeof usePlanningBoardOffline>['gate'];
  function Reader() {
    const offline = usePlanningBoardOffline();
    gate = offline.gate;
    const { registerRead } = offline;
    useLayoutEffect(() => registerRead('board', { read: async () => ({}), commit: vi.fn() }), [registerRead]);
    return <span>{offline.snapshot.phase}</span>;
  }
  const tree = (confirmed: boolean) => <PlanningBoardDeployConfirmed.Provider value={confirmed}>
    <PlanningBoardOfflineProvider config={config}><Reader /></PlanningBoardOfflineProvider>
  </PlanningBoardDeployConfirmed.Provider>;
  const view = render(tree(false));
  await screen.findByText('online');
  const original = gate;
  expect(original.canWrite()).toBe(false);
  view.rerender(tree(true));
  expect(original.canWrite()).toBe(true);
  view.rerender(tree(false));
  expect(original.canWrite()).toBe(false);
});

it('shows the offline band without locking photo controls', () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  status.data = { isMaintenance: false };
  mount('/kiosk/photo');
  expect(screen.getByText('圏外')).toBeInTheDocument();
  expect(screen.queryByTestId('kiosk-input-lock')).toBeNull();
});
