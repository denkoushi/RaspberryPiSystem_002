import { Suspense, lazy } from 'react';
import { Route, Routes } from 'react-router-dom';

import { kioskSelfInspectionInspectorSessionPath } from '../../../features/part-measurement/selfInspectionRoutes';
import { tabletInspectionList, tabletInspectionPath } from '../../../features/part-measurement/selfInspectionTabletRoutes';

const Approval = lazy(async () => ({ default: (await import('../KioskSelfInspectionRecordApprovalPage')).KioskSelfInspectionRecordApprovalPage }));
const Reduction = lazy(async () => ({ default: (await import('../KioskSelfInspectionReductionPage')).KioskSelfInspectionReductionPage }));
const Inspector = lazy(async () => ({ default: (await import('../KioskSelfInspectionSessionPage')).KioskSelfInspectionSessionPage }));
const Print = lazy(async () => ({ default: (await import('../KioskInspectionDrawingPrintPage')).KioskInspectionDrawingPrintPage }));
const inspectorPath = (id: string) => tabletInspectionPath(kioskSelfInspectionInspectorSessionPath(id));

const TabletSelfInspectionList = lazy(() => import('./TabletSelfInspectionList'));
const TabletSelfInspectionSession = lazy(() => import('./TabletSelfInspectionSession'));

export default function TabletSelfInspectionRoutes() {
  return <Suspense fallback={null}>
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
  </Suspense>;
}
