import { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter, Routes, matchPath, useLocation } from 'react-router-dom';

import { HermesPageContextProvider } from '../components/hermes/HermesPageContext';
import { RouteLoadingScreen } from '../components/RouteLoadingScreen';
import { AuthProvider } from '../contexts/AuthContext';
import { isKioskViewerPath, registerMobileAppShell } from '../features/mobile-app-shell/registerMobileAppShell';
import {
  TABLET_INSPECTION_DRAWING_EDITOR_ROUTE, TABLET_INSPECTION_DRAWING_LIBRARY_PATH, TABLET_SELF_INSPECTION_ROUTE
} from '../features/part-measurement/inspection-drawing/tabletInspectionDrawingRoutes';
import { uiTelemetry } from '../lib/ui-telemetry';
import { tabletInspectionRouteElements } from '../pages/kiosk/tabletInspectionRouteElements';

import type { ComponentType } from 'react';

export { preloadTabletInspectionScreen } from '../pages/kiosk/tabletInspectionRouteElements';

const App = lazy(() => import('../App'));
// 画面の後から読む。読めなくても、入力中の検査画面は残す。
const missing = (): { default: ComponentType } => ({ default: () => null });
const HermesFloatingChat = lazy(() => import('../components/hermes/HermesFloatingChat').then((module) => ({ default: module.HermesFloatingChat }), missing));
const KioskScreenWatchHost = lazy(() => import('../features/kiosk/screen-watch/KioskScreenWatchHost').then((module) => ({ default: module.KioskScreenWatchHost }), missing));

const ROUTES = [TABLET_SELF_INSPECTION_ROUTE, TABLET_INSPECTION_DRAWING_LIBRARY_PATH, TABLET_INSPECTION_DRAWING_EDITOR_ROUTE];

/** 検査図面と自主検査のタブレット画面だけの入口。全画面を含む App を読み込まずに開く。 */
export function TabletInspectionRoot() {
  return <AuthProvider><BrowserRouter useTransitions={false}><TabletInspectionScreens /></BrowserRouter></AuthProvider>;
}

export function TabletInspectionScreens() {
  const { pathname } = useLocation();
  // Router が入力確認を通過した後にだけ、閲覧専用の入口へ戻す。
  const viewer = isKioskViewerPath(pathname);
  useEffect(() => {
    if (viewer) window.location.reload();
  }, [viewer]);
  if (viewer) return null;
  // ほかの画面へ移ったら、読み直さずに App へ渡す。
  if (!ROUTES.some(route => matchPath(route, pathname))) return <Suspense fallback={<RouteLoadingScreen />}><App /></Suspense>;
  return <Screens pathname={pathname} />;
}

function Screens({ pathname }: { pathname: string }) {
  useEffect(() => registerMobileAppShell(pathname), [pathname]);
  useEffect(() => uiTelemetry.trackPageView(pathname), [pathname]);
  return (
    <HermesPageContextProvider>
      <Routes>{tabletInspectionRouteElements}</Routes>
      <Suspense fallback={null}>
        {matchPath(TABLET_INSPECTION_DRAWING_LIBRARY_PATH, pathname) && <HermesFloatingChat />}
      </Suspense>
      <Suspense fallback={null}><KioskScreenWatchHost /></Suspense>
    </HermesPageContextProvider>
  );
}
