import { preloadableLazy } from '../../../lib/preloadableLazy';

export const TabletSelfInspectionList = preloadableLazy(() => import('./TabletSelfInspectionList'));
export const TabletSelfInspectionSession = preloadableLazy(() => import('./TabletSelfInspectionSession'));
export const loadTabletInspectionData = () => import('../../../features/part-measurement/tabletInspectionData');
