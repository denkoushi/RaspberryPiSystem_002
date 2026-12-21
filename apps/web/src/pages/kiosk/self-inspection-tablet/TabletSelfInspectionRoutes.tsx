import { Suspense, lazy, useEffect, useState, type ReactNode } from 'react';
import { Route, Routes } from 'react-router-dom';

import { getResolvedClientKey } from '../../../api/client';
import { imageIdentity } from '../../../features/kiosk/offlineImageCache/kioskImageIndexedDb';
import { useKioskPlant } from '../../../features/kiosk/plant/useKioskPlant';
import { kioskSelfInspectionInspectorSessionPath } from '../../../features/part-measurement/selfInspectionRoutes';
import { tabletInspectionList, tabletInspectionPath } from '../../../features/part-measurement/selfInspectionTabletRoutes';
import { TabletInspectionContext, type TabletScope } from '../../../features/part-measurement/tabletInspectionData';

const Approval = lazy(async () => ({ default: (await import('../KioskSelfInspectionRecordApprovalPage')).KioskSelfInspectionRecordApprovalPage }));
const Reduction = lazy(async () => ({ default: (await import('../KioskSelfInspectionReductionPage')).KioskSelfInspectionReductionPage }));
const Inspector = lazy(async () => ({ default: (await import('../KioskSelfInspectionSessionPage')).KioskSelfInspectionSessionPage }));
const Print = lazy(async () => ({ default: (await import('../KioskInspectionDrawingPrintPage')).KioskInspectionDrawingPrintPage }));
const inspectorPath = (id: string) => tabletInspectionPath(kioskSelfInspectionInspectorSessionPath(id));

const TabletSelfInspectionList = lazy(() => import('./TabletSelfInspectionList'));
const TabletSelfInspectionSession = lazy(() => import('./TabletSelfInspectionSession'));

const identities = new Map<string, ReturnType<typeof imageIdentity>>();

function TabletBoundary({ children }: { children: ReactNode }) {
  const [plant] = useKioskPlant();
  const clientKey = getResolvedClientKey();
  const [identity, setIdentity] = useState<Pick<TabletScope, 'clientKey' | 'devicePartition'> | null>();
  useEffect(() => {
    let active = true;
    let identityRequest = identities.get(clientKey);
    if (!identityRequest) {
      identityRequest = imageIdentity(clientKey, 'self-inspection');
      identities.set(clientKey, identityRequest);
    }
    void identityRequest.then(id => {
      if (active) setIdentity(id && { clientKey, devicePartition: id.devicePartition });
    });
    return () => { active = false; };
  }, [clientKey]);
  if (identity === undefined || (identity && identity.clientKey !== clientKey)) return null;
  return <TabletInspectionContext.Provider key={plant} value={identity ? { ...identity, plant } : undefined}>
    {children}
  </TabletInspectionContext.Provider>;
}

export default function TabletSelfInspectionRoutes() {
  return <TabletBoundary><Suspense fallback={null}>
    <Routes>
      <Route index element={<TabletSelfInspectionList />} />
      <Route path="start" element={<TabletSelfInspectionSession />} />
      <Route path="sessions/:sessionId" element={<TabletSelfInspectionSession />} />
      <Route path="record-approvals" element={<div className="flex h-dvh flex-col overflow-auto"><Approval /></div>} />
      <Route path="reduction" element={<div className="flex h-dvh flex-col overflow-auto"><Reduction /></div>} />
      <Route path="sessions/:sessionId/inspector" element={
        <div className="flex h-dvh flex-col overflow-auto">
          <Inspector mode="inspector" nameAuthDevice sessionPath={inspectorPath} />
        </div>
      } />
      <Route path="paper-reports/:reportId/print" element={<Print tabletReturnTo={tabletInspectionList} />} />
    </Routes>
  </Suspense></TabletBoundary>;
}
