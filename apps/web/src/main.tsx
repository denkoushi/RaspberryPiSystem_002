import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import ReactDOM from 'react-dom/client';

import '@digital-go-jp/design-tokens/dist/tokens.css';

import { postClientLogs } from './api/domains/clients';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { initializeKioskErrorTelemetry } from './features/kiosk/errorTelemetry';
import { isKioskPath } from './features/kiosk/kioskSeamlessUpdate';
import { syncKioskOfflineShell } from './features/kiosk/offlineShell/registerKioskOfflineShell';
import { claimViewerLaunch, resumeViewerLaunch, replaceUrlWithSelfInspection } from './features/kiosk/viewer/viewerStartPage';
import { isKioskViewerPath } from './features/mobile-app-shell/registerMobileAppShell';
import { installPopStateGuards } from './features/navigation/popStateGuards';
import './index.css';

initializeKioskErrorTelemetry(postClientLogs);
installPopStateGuards();

if (isKioskPath(window.location.pathname)) syncKioskOfflineShell();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false
    }
  }
});

const root = document.getElementById('root');

if (root) {
  const isViewer = isKioskViewerPath(window.location.pathname);
  // React の外で1回だけ判定する(StrictMode の二重実行を受けないように)。
  const startPage = isViewer ? claimViewerLaunch() : undefined;
  if (!isViewer) resumeViewerLaunch();
  const loadApp = () => import('./App').then(({ AppRoot }) => <AppRoot />);
  if (startPage === 'selfInspection') replaceUrlWithSelfInspection();
  const loadRoot = !isViewer || startPage === 'selfInspection' ? loadApp()
    : import('./viewer/ViewerRoot').then(({ ViewerRoot }) => <ViewerRoot startPage={startPage} />);
  const reactRoot = ReactDOM.createRoot(root);
  const renderRoot = (node: React.ReactNode) => reactRoot.render(
    <AppErrorBoundary>
      <React.StrictMode>
        <QueryClientProvider client={queryClient}>
          {node}
        </QueryClientProvider>
      </React.StrictMode>
    </AppErrorBoundary>
  );
  void loadRoot.then(renderRoot, (error: unknown) => {
    function FailedRoot(): never {
      throw error;
    }
    renderRoot(<FailedRoot />);
  });
}
