import { lazy, Suspense, useState } from 'react';
import { MemoryRouter, UNSAFE_LocationContext, UNSAFE_RouteContext, useInRouterContext } from 'react-router-dom';

import { MobileSyncProvider } from '../../../features/mobile-placement/sync/MobileSyncProvider';

import type { ViewerMoreTab } from '../../../features/kiosk/viewer/ViewerMoreMenu';
import type { ViewerWorkTab } from '../../../features/kiosk/viewer/ViewerWorkScreens';

const ViewerWorkScreens = lazy(() => import('../../../features/kiosk/viewer/ViewerWorkScreens'));
const PlacementDeleteSyncJob = lazy(() => import('../../../features/mobile-placement/part-search/offline/PlacementDeleteSyncJob')
  .then(m => ({ default: m.PlacementDeleteSyncJob })));
const moreScreens = {
  purchase: lazy(() => import('../PurchaseOrderLookupPage').then(m => ({ default: m.PurchaseOrderLookupPage }))),
  parts: lazy(() => import('../MobilePlacementPartSearchPage').then(m => ({ default: m.MobilePlacementPartSearchPage }))),
  schedule: lazy(() => import('../../../features/kiosk/viewer/ViewerScheduleScreen')),
  pallet: lazy(() => import('../KioskMobilePalletVisualizationPage').then(m => ({ default: m.KioskMobilePalletVisualizationPage }))),
  zero2w: lazy(() => import('../KioskMobileZero2wStatusPage').then(m => ({ default: m.KioskMobileZero2wStatusPage }))),
  shelfMaster: lazy(() => import('../KioskMobileShelfMasterPage').then(m => ({ default: m.KioskMobileShelfMasterPage }))),
};

export default function ViewerMobileScreens({ workTab, moreTab }: { workTab: ViewerWorkTab | null; moreTab: ViewerMoreTab | null }) {
  const hasRouter = useInRouterContext();
  const [workStarted, setWorkStarted] = useState(workTab !== null);
  const [partsStarted, setPartsStarted] = useState(moreTab === 'parts');
  if (workTab && !workStarted) setWorkStarted(true);
  if (moreTab === 'parts' && !partsStarted) setPartsStarted(true);
  const Screen = moreTab && moreScreens[moreTab];
  const loading = <p className="flex-1 p-3 text-inv-muted">読込中…</p>;
  const screens = <MemoryRouter>
    {partsStarted && <Suspense fallback={null}><PlacementDeleteSyncJob /></Suspense>}
    {workStarted && <Suspense fallback={workTab && loading}><ViewerWorkScreens activeTab={workTab} /></Suspense>}
    {Screen && <Suspense fallback={loading}><Screen embedded /></Suspense>}
  </MemoryRouter>;

  // App also exposes the viewer as a route. Drop its route match and location
  // here so navigation inside the viewer stays in memory in both entry points.
  return <MobileSyncProvider>{hasRouter
    ? <UNSAFE_RouteContext.Provider value={{ outlet: null, matches: [], isDataRoute: false }}>
      <UNSAFE_LocationContext.Provider value={null!}>{screens}</UNSAFE_LocationContext.Provider>
    </UNSAFE_RouteContext.Provider>
    : screens}</MobileSyncProvider>;
}
