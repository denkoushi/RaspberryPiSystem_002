import { lazy } from 'react';

import { KioskJigPlacementPage } from './kiosk/KioskJigPlacementPage';

const JigPlacementAdminPage = lazy(() =>
  import('./admin/JigPlacementAdminPage').then((module) => ({ default: module.JigPlacementAdminPage }))
);

export const kioskJigPlacementRoute = {
  path: '/kiosk/pallet-visualization/jig-placement',
  element: <KioskJigPlacementPage />
};

export const jigPlacementAdminRoute = {
  path: 'jig-placement',
  element: <JigPlacementAdminPage />
};
