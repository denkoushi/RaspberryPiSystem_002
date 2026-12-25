import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ViewerEntry } from './ViewerRoot';

import type { ViewerPageProps } from '../pages/kiosk/KioskViewerPage';

const { preload, disposed, camera, speech } = vi.hoisted(() => ({
  preload: vi.fn(), disposed: vi.fn(), camera: vi.fn(), speech: vi.fn()
}));
vi.mock('../api/hooks/kiosk', () => ({ useKioskConfig: vi.fn() }));
vi.mock('../api/hooks/system', () => ({ useDeployStatus: vi.fn() }));
vi.mock('../features/kiosk/useKioskDeployment', () => ({ useKioskDeployment: () => ({}) }));
vi.mock('../features/kiosk/useKioskSessionBootstrap', () => ({ useKioskSessionBootstrap: vi.fn() }));
vi.mock('../features/mobile-app-shell/registerMobileAppShell', () => ({ registerMobileAppShell: vi.fn() }));
vi.mock('../features/barcode-scan/heldCameraStream', () => ({ stopHeldCameraStream: camera }));
vi.mock('../features/mobile-placement/haizenNative', () => ({ stopSpeechNative: speech }));
vi.mock('../pages/kiosk/KioskViewerPage', () => ({
  KioskViewerPage({ inspection }: ViewerPageProps) {
    useEffect(() => () => { disposed(); }, []);
    return <><button onClick={inspection?.preload}>preload</button><button onClick={inspection?.open}>open</button></>;
  }
}));
vi.mock('./TabletInspectionRoot', () => ({
  preloadTabletInspectionScreen: preload,
  TabletInspectionRoot: () => <div>inspection</div>
}));

const location = window.location;
const assign = vi.fn();
const list = '/kiosk/viewer/self-inspection';
beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, '', '/kiosk/viewer');
  vi.stubGlobal('location', { ...location, assign });
  render(<ViewerEntry />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.querySelector('#app-fonts')?.remove();
  document.querySelector('#test-font')?.remove();
});

it('先読み済みなら閲覧を外して同じページに一覧を描く', async () => {
  document.head.insertAdjacentHTML('beforeend', '<template id="app-fonts"><link id="test-font" rel="stylesheet"></template>');
  preload.mockResolvedValueOnce([{ status: 'fulfilled' }]);
  fireEvent.click(screen.getByText('preload'));
  await vi.dynamicImportSettled();
  expect(preload).toHaveBeenCalledWith(list);
  expect(document.querySelector('#test-font')).toBeNull();
  fireEvent.click(screen.getByText('open'));
  expect(assign).not.toHaveBeenCalled();
  expect(location.pathname).toBe(list);
  expect(window.history.state.idx).toBe(1);
  expect(screen.getByText('inspection')).toBeInTheDocument();
  expect(disposed).toHaveBeenCalledOnce();
  expect(camera).toHaveBeenCalledOnce();
  expect(speech).toHaveBeenCalledOnce();
  expect(document.querySelector('#test-font')).not.toBeNull();
});

it.each(['pending', 'rejected', 'missing'])('%s なら待たずにページを開く', async state => {
  if (state === 'pending') preload.mockReturnValueOnce(new Promise(() => {}));
  else if (state === 'missing') preload.mockRejectedValueOnce(new Error('missing chunk'));
  else preload.mockResolvedValueOnce([{ status: 'fulfilled' }, { status: 'rejected' }]);
  fireEvent.click(screen.getByText('preload'));
  await vi.dynamicImportSettled();
  fireEvent.click(screen.getByText('open'));
  expect(assign).toHaveBeenCalledWith(list);
  expect(disposed).not.toHaveBeenCalled();
});

it('先読みに失敗したら、次の先読みで読み直して切り替える', async () => {
  preload.mockResolvedValueOnce([{ status: 'rejected' }]).mockResolvedValueOnce([{ status: 'fulfilled' }]);
  fireEvent.click(screen.getByText('preload'));
  await vi.waitFor(() => {
    fireEvent.click(screen.getByText('preload'));
    expect(preload).toHaveBeenCalledTimes(2);
  });
  await vi.waitFor(() => {
    fireEvent.click(screen.getByText('open'));
    expect(screen.getByText('inspection')).toBeInTheDocument();
  });
});
