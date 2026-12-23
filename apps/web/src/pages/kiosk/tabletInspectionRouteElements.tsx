import { Suspense } from 'react';
import { Route, matchPath } from 'react-router-dom';

import { RouteLoadingScreen } from '../../components/RouteLoadingScreen';
import {
  TABLET_INSPECTION_DRAWING_EDITOR_ROUTE, TABLET_INSPECTION_DRAWING_LIBRARY_PATH, TABLET_SELF_INSPECTION_ROUTE
} from '../../features/part-measurement/inspection-drawing/tabletInspectionDrawingRoutes';
import { tabletInspectionList } from '../../features/part-measurement/selfInspectionTabletPath';
import { preloadableLazy } from '../../lib/preloadableLazy';

import { TabletSelfInspectionList, TabletSelfInspectionSession, loadTabletInspectionData } from './self-inspection-tablet/tabletSelfInspectionScreens';

const TabletSelfInspectionRoutes = preloadableLazy(() => import('./self-inspection-tablet/TabletSelfInspectionRoutes'));
const TabletInspectionDrawingCreatePage = preloadableLazy(() => import('./TabletInspectionDrawingCreatePage'));
const TabletInspectionDrawingLibraryRoute = preloadableLazy<object>(() => import('../../features/part-measurement/inspection-drawing/TabletInspectionDrawingLibrary').then((module) => ({ default: module.TabletInspectionDrawingLibraryRoute })));

/** 開く画面の部品を並べて読む。描く前に待つと、待ちの表示を挟まずに出せる。失敗は描くときに扱う。 */
export function preloadTabletInspectionScreen(pathname: string): Promise<unknown> {
  if (matchPath(TABLET_INSPECTION_DRAWING_LIBRARY_PATH, pathname)) return Promise.allSettled([TabletInspectionDrawingLibraryRoute.preload()]);
  if (matchPath(TABLET_INSPECTION_DRAWING_EDITOR_ROUTE, pathname)) return Promise.allSettled([TabletInspectionDrawingCreatePage.preload()]);
  const screen = matchPath(tabletInspectionList, pathname) ? TabletSelfInspectionList
    : ['start', 'sessions/:id'].some(route => matchPath(`${tabletInspectionList}/${route}`, pathname)) ? TabletSelfInspectionSession : undefined;
  return Promise.allSettled([TabletSelfInspectionRoutes.preload(), screen?.preload(), loadTabletInspectionData()]);
}

/** App と TabletInspectionRoot の両方の <Routes> に置く。 */
export const tabletInspectionRouteElements = <>
  <Route path={TABLET_SELF_INSPECTION_ROUTE} element={<Suspense fallback={<RouteLoadingScreen />}><TabletSelfInspectionRoutes /></Suspense>} />
  <Route path={TABLET_INSPECTION_DRAWING_LIBRARY_PATH} element={<Suspense fallback={<RouteLoadingScreen />}><TabletInspectionDrawingLibraryRoute /></Suspense>} />
  <Route path={TABLET_INSPECTION_DRAWING_EDITOR_ROUTE} element={<Suspense fallback={<RouteLoadingScreen />}><TabletInspectionDrawingCreatePage /></Suspense>} />
</>;
