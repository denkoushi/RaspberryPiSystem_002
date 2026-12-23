import { Suspense, lazy, useEffect, useState } from 'react';
import { Route, Routes } from 'react-router-dom';

import { getResolvedClientKey } from '../../../api/client';
import { imageIdentity } from '../../../features/kiosk/offlineImageCache/kioskImageIndexedDb';
import { useKioskPlant } from '../../../features/kiosk/plant/useKioskPlant';
import { kioskSelfInspectionInspectorSessionPath } from '../../../features/part-measurement/selfInspectionRoutes';
import { tabletInspectionList, tabletInspectionPath } from '../../../features/part-measurement/selfInspectionTabletRoutes';
import { TabletInspectionContext } from '../../../features/part-measurement/tabletInspectionContext';

import { TabletSelfInspectionList, TabletSelfInspectionSession, loadTabletInspectionData } from './tabletSelfInspectionScreens';

import type { TabletScope } from '../../../features/part-measurement/tabletInspectionData';

const Approval = lazy(async () => ({ default: (await import('../KioskSelfInspectionRecordApprovalPage')).KioskSelfInspectionRecordApprovalPage }));
const Reduction = lazy(async () => ({ default: (await import('../KioskSelfInspectionReductionPage')).KioskSelfInspectionReductionPage }));
const Inspector = lazy(async () => ({ default: (await import('../KioskSelfInspectionSessionPage')).KioskSelfInspectionSessionPage }));
const Print = lazy(async () => ({ default: (await import('../KioskInspectionDrawingPrintPage')).KioskInspectionDrawingPrintPage }));
const inspectorPath = (id: string) => tabletInspectionPath(kioskSelfInspectionInspectorSessionPath(id));

const identities = new Map<string, ReturnType<typeof imageIdentity>>();

export default function TabletSelfInspectionRoutes() {
  const [plant, setPlant] = useKioskPlant();
  const clientKey = getResolvedClientKey();
  const [identity, setIdentity] = useState<(Pick<TabletScope, 'clientKey' | 'devicePartition'> & {
    data: typeof import('../../../features/part-measurement/tabletInspectionData')
  }) | null>();
  const [loadFailure, setLoadFailure] = useState<{ error: unknown }>();
  useEffect(() => {
    // 端末の確認を待つ間に一覧と検査の画面を読んでおく。失敗は lazy 側で扱う。
    void Promise.allSettled([TabletSelfInspectionList.preload(), TabletSelfInspectionSession.preload()]);
  }, []);
  useEffect(() => {
    let active = true;
    let identityRequest = identities.get(clientKey);
    if (!identityRequest) {
      identityRequest = imageIdentity(clientKey, 'self-inspection');
      identities.set(clientKey, identityRequest);
    }
    void Promise.all([identityRequest, loadTabletInspectionData()]).then(([id, data]) => {
      if (active) setIdentity(id && { data, clientKey, devicePartition: id.devicePartition });
    }).catch((error: unknown) => {
      if (active) setLoadFailure({ error });
    });
    return () => { active = false; };
  }, [clientKey]);
  // 描画中に投げ直し、他の画面の lazy と同じ復旧(AppErrorBoundary)に乗せる。
  if (loadFailure) throw loadFailure.error;
  if (identity === undefined || (identity && identity.clientKey !== clientKey)) return null;
  return <TabletInspectionContext.Provider key={plant} value={identity ? { ...identity, plant } : undefined}>
    <Suspense fallback={null}>
      <Routes>
        <Route index element={<TabletSelfInspectionList plant={plant} setPlant={setPlant} />} />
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
    </Suspense>
  </TabletInspectionContext.Provider>;
}
