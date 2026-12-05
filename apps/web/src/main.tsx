import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import ReactDOM from 'react-dom/client';

import '@digital-go-jp/design-tokens/dist/tokens.css';

import { postClientLogs } from './api/domains/clients';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { initializeKioskErrorTelemetry } from './features/kiosk/errorTelemetry';
import { isKioskViewerPath } from './features/mobile-app-shell/registerMobileAppShell';
import './index.css';

initializeKioskErrorTelemetry(postClientLogs);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false
    }
  }
});

const pathname = window.location.pathname;
const Root = isKioskViewerPath(pathname)
  ? React.lazy(() => import('./viewer/ViewerRoot').then(({ ViewerRoot }) => ({ default: ViewerRoot })))
  : React.lazy(() => import('./App').then(({ AppRoot }) => ({ default: AppRoot })));

const root = document.getElementById('root');

if (root) {
  ReactDOM.createRoot(root).render(
    <AppErrorBoundary>
      <React.StrictMode>
        <QueryClientProvider client={queryClient}>
          <React.Suspense fallback={null}>
            <Root />
          </React.Suspense>
        </QueryClientProvider>
      </React.StrictMode>
    </AppErrorBoundary>
  );
}
