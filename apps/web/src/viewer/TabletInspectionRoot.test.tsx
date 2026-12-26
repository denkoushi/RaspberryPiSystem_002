import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { TabletInspectionScreens } from './TabletInspectionRoot';

import type { ReactNode } from 'react';
import type { NavigateFunction } from 'react-router-dom';

const { loadApp, register } = vi.hoisted(() => ({ loadApp: vi.fn(), register: vi.fn() }));
vi.mock('../App', () => { loadApp(); return { default: () => <div>app-content</div> }; });
vi.mock('../components/hermes/HermesPageContext', () => ({ HermesPageContextProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock('../components/hermes/HermesFloatingChat', () => ({ HermesFloatingChat: () => <div>hermes</div> }));
vi.mock('../features/kiosk/screen-watch/KioskScreenWatchHost', () => ({ KioskScreenWatchHost: () => <div>watch</div> }));
vi.mock('../features/mobile-app-shell/registerMobileAppShell', async importOriginal => ({
  ...await importOriginal<typeof import('../features/mobile-app-shell/registerMobileAppShell')>(),
  registerMobileAppShell: register
}));
vi.mock('../features/part-measurement/inspection-drawing/TabletInspectionDrawingLibrary', () => ({ TabletInspectionDrawingLibraryRoute: () => <div>library</div> }));
vi.mock('../lib/ui-telemetry', () => ({ uiTelemetry: { trackPageView: vi.fn() } }));
vi.mock('../pages/kiosk/TabletInspectionDrawingCreatePage', () => ({ default: () => <div>editor</div> }));
vi.mock('../pages/kiosk/self-inspection-tablet/TabletSelfInspectionRoutes', () => ({ default: () => <div>inspection</div> }));

let navigate: NavigateFunction;
function Navigator() { navigate = useNavigate(); return null; }
const mount = (path: string) => render(<MemoryRouter initialEntries={[path]}><Navigator /><TabletInspectionScreens /></MemoryRouter>);
beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it.each([
  ['/kiosk/viewer/self-inspection', 'inspection', false],
  ['/kiosk/viewer/self-inspection/sessions/s', 'inspection', false],
  ['/kiosk/viewer/inspection-drawing', 'library', true],
  ['/kiosk/viewer/inspection-drawing/editor/t', 'editor', false]
])('%s を App を読まずに開く', async (path, content, hermes) => {
  mount(path);
  expect(await screen.findByText(content)).toBeInTheDocument();
  expect(await screen.findByText('watch')).toBeInTheDocument();
  expect(!!screen.queryByText('hermes')).toBe(hermes);
  expect(register).toHaveBeenCalledWith(path);
  expect(loadApp).not.toHaveBeenCalled();
});

it('検査から閲覧の履歴に戻ると App を読まずに再読み込みする', async () => {
  const reload = vi.fn();
  vi.stubGlobal('location', { ...window.location, reload });
  try {
    render(<MemoryRouter initialEntries={['/kiosk/viewer', '/kiosk/viewer/self-inspection']}>
      <Navigator /><TabletInspectionScreens />
    </MemoryRouter>);
    await screen.findByText('inspection');
    act(() => { void navigate(-1); });
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(loadApp).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('ほかの画面へ移ったら App に渡し、戻ると検査の画面を出す', async () => {
  mount('/kiosk/viewer/self-inspection');
  await screen.findByText('inspection');
  act(() => { void navigate('/kiosk/part-measurement'); });
  expect(await screen.findByText('app-content')).toBeInTheDocument();
  expect(screen.queryByText('watch')).not.toBeInTheDocument();
  act(() => { void navigate(-1); });
  await waitFor(() => expect(screen.getByText('inspection')).toBeInTheDocument());
});

it('後から読む部品が読めなくても、検査の画面は残る', async () => {
  vi.resetModules();
  vi.doMock('../features/kiosk/screen-watch/KioskScreenWatchHost', () => { throw new Error('offline'); });
  const { TabletInspectionScreens: Screens } = await import('./TabletInspectionRoot');
  const { MemoryRouter: Router } = await import('react-router-dom');
  render(<Router initialEntries={['/kiosk/viewer/self-inspection']}><Screens /></Router>);
  expect(await screen.findByText('inspection')).toBeInTheDocument();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(screen.getByText('inspection')).toBeInTheDocument();
  expect(screen.queryByText('watch')).not.toBeInTheDocument();
});
