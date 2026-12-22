import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import ReactDOM from 'react-dom/client';

import '@digital-go-jp/design-tokens/dist/tokens.css';

import { postClientLogs } from './api/domains/clients';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { initializeKioskErrorTelemetry } from './features/kiosk/errorTelemetry';
import { isKioskPath } from './features/kiosk/kioskSeamlessUpdate';
import { syncKioskOfflineShell } from './features/kiosk/offlineShell/registerKioskOfflineShell';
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
  const loadRoot = isKioskViewerPath(window.location.pathname)
    ? import('./viewer/ViewerRoot').then(({ ViewerRoot }) => ViewerRoot)
    : import('./App').then(({ AppRoot }) => AppRoot);
  const reactRoot = ReactDOM.createRoot(root);
  const renderRoot = (Root: React.ComponentType) => reactRoot.render(
    <AppErrorBoundary>
      <React.StrictMode>
        <QueryClientProvider client={queryClient}>
          <Root />
        </QueryClientProvider>
      </React.StrictMode>
    </AppErrorBoundary>
  );
  void loadRoot.then(renderRoot, (error: unknown) => {
    function FailedRoot(): never {
      throw error;
    }
    renderRoot(FailedRoot);
  });
}
