import { Suspense, lazy } from 'react';
import { Route, Routes } from 'react-router-dom';

const TabletSelfInspectionList = lazy(() => import('./TabletSelfInspectionList'));
const TabletSelfInspectionSession = lazy(() => import('./TabletSelfInspectionSession'));

export default function TabletSelfInspectionRoutes() {
  return <Suspense fallback={null}>
    <Routes>
      <Route index element={<TabletSelfInspectionList />} />
      <Route path="start" element={<TabletSelfInspectionSession />} />
      <Route path="sessions/:sessionId" element={<TabletSelfInspectionSession />} />
    </Routes>
  </Suspense>;
}
