import { KIOSK_INITIAL_ROUTE_PATHS, DEFAULT_KIOSK_HEADER_TAB_ORDER, normalizeKioskHeaderTabOrder } from '@raspi-system/shared-types';
import clsx from 'clsx';
import { useCallback, useEffect, useRef } from 'react';
import { Outlet, useLocation, useMatch } from 'react-router-dom';

import { getResolvedClientKey } from '../api/client';
import { useDeployStatus, useKioskCallTargets, useKioskConfig } from '../api/hooks';
import { KioskHeader } from '../components/kiosk/KioskHeader';
import { KioskMaintenanceScreen } from '../components/kiosk/KioskMaintenanceScreen';
import { KioskRedirect } from '../components/KioskRedirect';
import {
  VIEWPORT_HEIGHT_FULL,
  VIEWPORT_MIN_HEIGHT_FULL
} from '../constants/viewportLayout';
import { KIOSK_ASSEMBLY_ARRIVAL_PATH, KIOSK_ASSEMBLY_CHECK_SHEETS_PATH, KIOSK_ASSEMBLY_MANUALS_PATH, KIOSK_ASSEMBLY_MANUALS_WORKSHOP_PATH, KIOSK_ASSEMBLY_PHOTO_PROCESS_DRAFT_PATH } from '../features/assembly/assemblyRoutes';
import { KioskConnectivityStatus } from '../features/kiosk/connectivity/KioskConnectivityStatus';
import { hasOwnOfflineIndicator } from '../features/kiosk/connectivity/kioskInputLock';
import { FingerPointerProvider } from '../features/kiosk/finger-pointer/FingerPointer';
import { PLANNING_BOARD_BANNER_SLOT } from '../features/kiosk/grindingPlanningBoard/offline/PlanningBoardConnectivityBanner';
import { PlanningBoardDeployConfirmed } from '../features/kiosk/grindingPlanningBoard/offline/planningBoardOfflineContext';
import { usePlanningBoardOutboxReplay } from '../features/kiosk/grindingPlanningBoard/offline/usePlanningBoardOutboxReplay';
import { useInventoryOutboxReplay } from '../features/kiosk/inventory/offline/useInventoryOutboxReplay';
import { InventoryNfcRouter } from '../features/kiosk/InventoryNfcRouter';
import {
  KIOSK_IMMERSIVE_HEADER_BORDER_CLASS,
  KIOSK_IMMERSIVE_HEADER_FIXED_CLASS,
  KIOSK_IMMERSIVE_HEADER_HIDDEN_TRANSFORM_CLASS,
  KIOSK_IMMERSIVE_HEADER_HOT_ZONE_CLASS,
  KIOSK_IMMERSIVE_HEADER_VISIBLE_TRANSFORM_CLASS
} from '../features/kiosk/kioskImmersiveHeaderChrome';
import { usesKioskImmersiveLayout } from '../features/kiosk/kioskImmersiveLayoutPolicy';
import { useLoanOutboxReplay } from '../features/kiosk/loan/offline/useLoanOutboxReplay';
import { usePalletOutboxReplay } from '../features/kiosk/pallet-visualization/offline/usePalletOutboxReplay';
import { usePhotoBorrowOutboxReplay } from '../features/kiosk/photoBorrow/offline/usePhotoBorrowOutboxReplay';
import { KioskPortalControls } from '../features/kiosk/portal/KioskPortalControls';
import { useKioskPortalLargeScreen } from '../features/kiosk/portal/useKioskPortalLargeScreen';
import { useKioskDeployment } from '../features/kiosk/useKioskDeployment';
import { useKioskSessionBootstrap } from '../features/kiosk/useKioskSessionBootstrap';
import { isPlanningBoardPath } from '../features/mobile-app-shell/registerMobileAppShell';
import {
  proveNfcRuntimeReady,
  resolveNfcRuntimeContract
} from '../features/nfc/nfcRuntimeContract';
import { useKioskBottomRightHeaderReveal } from '../hooks/useKioskBottomRightHeaderReveal';

import type { TimedHoverRevealCloseReason } from '../hooks/useTimedHoverReveal';

function proveKioskNfcReady(signal: AbortSignal) {
  return proveNfcRuntimeReady(resolveNfcRuntimeContract(), { signal });
}

export function KioskLayout() {
  useInventoryOutboxReplay();
  useLoanOutboxReplay();
  usePalletOutboxReplay();
  usePhotoBorrowOutboxReplay();
  const clientKey = getResolvedClientKey();
  const callTargetsQuery = useKioskCallTargets();
  const selfClientId = callTargetsQuery.data?.selfClientId ?? '';
  const { data: kioskConfig } = useKioskConfig();
  const deployStatusQuery = useDeployStatus();
  const deployConfirmed = deployStatusQuery.data !== undefined && deployStatusQuery.data.isMaintenance !== true;
  const location = useLocation();
  const isPlacementSchedule = useMatch(`${KIOSK_INITIAL_ROUTE_PATHS.mobile_placement_schedule_seibans}/*`);
  const isPortal = location.pathname.replace(/\/$/, '') === KIOSK_INITIAL_ROUTE_PATHS.portal;
  const { largeScreen: portalLargeScreen, toggleLargeScreen } = useKioskPortalLargeScreen();
  const immersiveKioskLayout = usesKioskImmersiveLayout(location.pathname);
  const photoBorrowRoute = location.pathname.replace(/\/$/, '') === '/kiosk/photo';
  const planningBoardRoute = isPlanningBoardPath(location.pathname);
  usePlanningBoardOutboxReplay(!planningBoardRoute, deployConfirmed);
  const headerRef = useRef<HTMLElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  // キーボードでドック内を操作している間は、マウスが離れても自動では閉じない。
  const canCloseDock = useCallback((reason: TimedHoverRevealCloseReason = 'manual') =>
    !headerRef.current?.querySelector('[data-kiosk-dock-overlay="true"]') &&
    !(reason === 'timer' && headerRef.current?.querySelector(':focus-visible')), []);
  const headerReveal = useKioskBottomRightHeaderReveal(!isPortal, canCloseDock);
  const closeDock = headerReveal.close;

  useEffect(() => {
    if (!headerReveal.isVisible) return;
    const dismissDock = (returnFocus = false) => {
      if (!canCloseDock()) return;
      const restoreFocus = returnFocus && headerRef.current?.contains(document.activeElement);
      closeDock();
      if (restoreFocus) requestAnimationFrame(() => handleRef.current?.focus());
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismissDock(true);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node &&
        !headerRef.current?.contains(event.target) && !handleRef.current?.contains(event.target)) dismissDock();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [headerReveal.isVisible, closeDock, canCloseDock]);
  const navTabOrder = normalizeKioskHeaderTabOrder(
    kioskConfig?.navTabOrder ?? DEFAULT_KIOSK_HEADER_TAB_ORDER
  );

  useKioskSessionBootstrap(location.pathname);

  const { showMaintenance, preNotice } = useKioskDeployment(location.pathname, deployStatusQuery, { proveReady: proveKioskNfcReady });
  if (showMaintenance) return <KioskMaintenanceScreen />;

  const content = (
    <div
      className={clsx(
        'flex flex-col pt-[var(--mobile-top-band,0px)] text-white',
        isPortal ? 'overflow-hidden bg-inv-bg' : 'bg-slate-800',
        immersiveKioskLayout || isPortal
          ? [VIEWPORT_HEIGHT_FULL, 'min-h-0', planningBoardRoute && 'kiosk-planning-board-route']
          : VIEWPORT_MIN_HEIGHT_FULL
      )}
    >
      {planningBoardRoute && <div id={PLANNING_BOARD_BANNER_SLOT} className="relative z-[100] shrink-0" />}
      <KioskConnectivityStatus hidden={planningBoardRoute || hasOwnOfflineIndicator(location.pathname)} allowInteraction={planningBoardRoute} allowInteractionWhenLocalOperation={photoBorrowRoute} />
      {/* 設定変更を監視してリダイレクト */}
      <KioskRedirect />
      <InventoryNfcRouter />
      {preNotice}
      {!isPortal && (<>
        <div
          className={KIOSK_IMMERSIVE_HEADER_HOT_ZONE_CLASS}
          onMouseEnter={headerReveal.onHotZoneEnter}
          onMouseLeave={headerReveal.onHeaderMouseLeave}
          aria-hidden
        />
        <button
          ref={handleRef}
          type="button"
          hidden={headerReveal.isVisible}
          className={clsx(
            // The standalone schedule covers the viewport at z-40. Keep other screens' overlay order intact.
            isPlacementSchedule ? 'z-[41]' : 'z-40',
            'fixed bottom-0 right-4 [&[hidden]]:hidden flex h-6 w-14 items-center justify-center rounded-t-lg border border-b-0 border-inv-faint bg-inv-s3 text-inv-text opacity-[.85] hover:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-inv-cyan'
          )}
          aria-label="メニューを開く"
          aria-expanded={headerReveal.isVisible}
          aria-controls="kiosk-dock"
          onMouseEnter={headerReveal.onHotZoneEnter}
          onMouseLeave={headerReveal.onHeaderMouseLeave}
          onClick={headerReveal.onHotZoneEnter}
        >
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m6 15 6-6 6 6" />
          </svg>
        </button>
      </>)}
      <header
        ref={headerRef}
        id="kiosk-dock"
        aria-hidden={!isPortal && !headerReveal.isVisible}
        {...(!isPortal && !headerReveal.isVisible ? { inert: true } : {})}
        className={clsx(
          'shrink-0 bg-inv-bg px-5 py-[14px]',
          isPortal ? 'relative z-40 border-b border-inv-line2' : KIOSK_IMMERSIVE_HEADER_BORDER_CLASS,
          !isPortal && KIOSK_IMMERSIVE_HEADER_FIXED_CLASS,
          !isPortal && (headerReveal.isVisible
            ? KIOSK_IMMERSIVE_HEADER_VISIBLE_TRANSFORM_CLASS
            : KIOSK_IMMERSIVE_HEADER_HIDDEN_TRANSFORM_CLASS)
        )}
        onMouseEnter={headerReveal.onHeaderMouseEnter}
        onMouseLeave={headerReveal.onHeaderMouseLeave}
      >
        <KioskHeader
          clientKey={clientKey}
          clientId={selfClientId}
          defaultMode={kioskConfig?.defaultMode}
          initialKioskRoute={kioskConfig?.initialKioskRoute}
          clientStatus={kioskConfig?.clientStatus ?? null}
          pathname={location.pathname}
          navTabOrder={navTabOrder}
          portalControls={isPortal ? <KioskPortalControls clientKey={clientKey} largeScreen={portalLargeScreen} onToggleLargeScreen={toggleLargeScreen} /> : undefined}
        />
      </header>
      <main className={clsx('flex min-h-0 flex-1 flex-col', isPortal || [KIOSK_ASSEMBLY_ARRIVAL_PATH, KIOSK_ASSEMBLY_CHECK_SHEETS_PATH, KIOSK_ASSEMBLY_MANUALS_PATH, KIOSK_ASSEMBLY_MANUALS_WORKSHOP_PATH, KIOSK_ASSEMBLY_PHOTO_PROCESS_DRAFT_PATH].includes(location.pathname.replace(/\/$/, '')) ? 'overflow-hidden' : 'gap-4 overflow-auto px-4 py-4')}>
        <h1 className="sr-only">キオスク</h1>
        <PlanningBoardDeployConfirmed.Provider value={deployConfirmed}>
          <Outlet context={{ portalLargeScreen }} />
        </PlanningBoardDeployConfirmed.Provider>
      </main>
    </div>
  );
  return <FingerPointerProvider>{content}</FingerPointerProvider>;
}
