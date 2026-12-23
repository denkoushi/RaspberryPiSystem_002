import { readProductionBuildConfig } from '../../config/productionBuildConfig';
import { isKioskOfflineShellTerminal } from '../kiosk/offlineShell/registerKioskOfflineShell';
import { tabletInspectionList } from '../part-measurement/selfInspectionTabletPath';

let registrationRequested = false;
let persistenceRequested = false;
let inspectionDrawingResumeRequested = false;
const PERSIST_REQUESTED_KEY = 'mobile-app-shell-persist-requested';

export function isKioskViewerPath(pathname: string): boolean {
  // index.html のインラインスクリプトにも同じ判定があるため、変更時は両方を更新する。
  return pathname === '/kiosk/viewer' || pathname === '/kiosk/viewer/';
}

export function isMobileAppShellPath(pathname: string): boolean {
  return pathname === '/kiosk/mobile-placement' ||
    pathname.startsWith('/kiosk/mobile-placement/') ||
    isKioskViewerPath(pathname) ||
    pathname === '/kiosk/viewer/inspection-drawing' ||
    pathname.startsWith('/kiosk/viewer/inspection-drawing/') ||
    pathname === '/kiosk/viewer/self-inspection' ||
    pathname.startsWith('/kiosk/viewer/self-inspection/') ||
    pathname === '/kiosk/purchase-order-lookup' || pathname === '/kiosk/purchase-order-lookup/';
}

export function isPlanningBoardPath(pathname: string): boolean {
  return pathname === '/kiosk/production-schedule/planning-board' ||
    pathname === '/kiosk/production-schedule/planning-board/';
}

export function isOfflinePlanningBoardAppShell(pathname: string): boolean {
  return isPlanningBoardPath(pathname) && (
    (typeof navigator !== 'undefined' && !navigator.onLine) ||
    (typeof document !== 'undefined' && document.querySelector('meta[name="kiosk-planning-board-offline"]') !== null)
  );
}

export function isOfflineMobileAppShell(pathname: string): boolean {
  return isMobileAppShellPath(pathname) && (
    !navigator.onLine || document.querySelector('meta[name="mobile-app-shell-offline"]') !== null
  );
}

export function registerMobileAppShell(pathname: string): void {
  if (readProductionBuildConfig().isDevelopment) return;
  // 自主検査の一覧は開始ページにできるので、/kiosk/viewer を通らない起動がある。
  if ((isKioskViewerPath(pathname) || pathname === tabletInspectionList || pathname === `${tabletInspectionList}/`) && typeof indexedDB !== 'undefined' && !inspectionDrawingResumeRequested) {
    inspectionDrawingResumeRequested = true;
    // Android opens the viewer after restart, before the user visits the editor.
    void import('../part-measurement/inspection-drawing/tabletInspectionDrawingOutbox')
      .then(({ retainTabletDrawingOutbox }) => { retainTabletDrawingOutbox(); }).catch(() => {});
  }
  if (!isMobileAppShellPath(pathname) || !window.isSecureContext || !('serviceWorker' in navigator)) return;
  // Terminals use the '/kiosk' offline worker; this '/kiosk/' scope would take over their reloads.
  if (!registrationRequested && !isKioskOfflineShellTerminal()) {
    registrationRequested = true;
    try {
      void navigator.serviceWorker.register('/sw.js', { scope: '/kiosk/' }).catch(() => {});
    } catch { /* A failed registration must never block the app. */ }
  }
  if (persistenceRequested || !navigator.storage?.persist) return;
  persistenceRequested = true;
  try {
    if (localStorage.getItem(PERSIST_REQUESTED_KEY)) return;
    localStorage.setItem(PERSIST_REQUESTED_KEY, '1');
  } catch { /* Still request once per document when storage is unavailable. */ }
  try {
    void navigator.storage.persist().catch(() => {});
  } catch { /* Persistence is best effort. */ }
}
