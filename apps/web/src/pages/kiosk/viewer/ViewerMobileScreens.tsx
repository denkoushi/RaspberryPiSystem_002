import { lazy, memo, Suspense, useState } from 'react';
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

// Screens with input in progress stay mounted while hidden, like the work screens.
// Pallet and Zero2W keep polling while shown, so they mount only when open.
const keptTabs = ['purchase', 'parts', 'schedule', 'shelfMaster'] as const;
type KeptTab = typeof keptTabs[number];
const isKept = (tab: ViewerMoreTab | null): tab is KeptTab => (keptTabs as readonly (ViewerMoreTab | null)[]).includes(tab);

function ViewerMobileScreens({ workTab, moreTab, prewarmWork = false }: { workTab: ViewerWorkTab | null; moreTab: ViewerMoreTab | null; prewarmWork?: boolean }) {
  const hasRouter = useInRouterContext();
  const [workStarted, setWorkStarted] = useState(workTab !== null || prewarmWork);
  const [kept, setKept] = useState<KeptTab[]>(() => isKept(moreTab) ? [moreTab] : []);
  if ((workTab || prewarmWork) && !workStarted) setWorkStarted(true);
  if (isKept(moreTab) && !kept.includes(moreTab)) setKept([...kept, moreTab]);
  const partsStarted = kept.includes('parts');
  const Screen = moreTab && !isKept(moreTab) ? moreScreens[moreTab] : null;
  const loading = <p className="flex-1 p-3 text-inv-muted">読込中…</p>;
  const screens = <MemoryRouter useTransitions={false}>
    {partsStarted && <Suspense fallback={null}><PlacementDeleteSyncJob /></Suspense>}
    {workStarted && <Suspense fallback={workTab && loading}><ViewerWorkScreens activeTab={workTab} /></Suspense>}
    {kept.map(tab => {
      const Kept = moreScreens[tab];
      return <div key={tab} hidden={moreTab !== tab} className={moreTab === tab ? 'flex min-h-0 flex-1 flex-col' : undefined}>
        <Suspense fallback={loading}><Kept embedded /></Suspense>
      </div>;
    })}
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

// The work screens stay drawn while hidden; skip them when only the viewing screens change.
export default memo(ViewerMobileScreens);
