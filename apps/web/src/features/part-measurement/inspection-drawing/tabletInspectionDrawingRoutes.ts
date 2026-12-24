import { useEffect } from 'react';
import { matchPath } from 'react-router-dom';

import { setHaizenRotationAllowed } from '../../mobile-placement/haizenNative';
import { tabletInspectionDrawingLibrary, tabletInspectionList } from '../selfInspectionTabletPath';

import {
  KIOSK_INSPECTION_DRAWING_CREATE_PATH,
  kioskInspectionDrawingCreatePathWithSource,
  kioskInspectionDrawingCreatePathWithVisual
} from './kioskInspectionDrawingRoutes';

export const TABLET_INSPECTION_DRAWING_LIBRARY_PATH = tabletInspectionDrawingLibrary;
const editorPath = `${TABLET_INSPECTION_DRAWING_LIBRARY_PATH}/editor`;
export const TABLET_INSPECTION_DRAWING_EDITOR_ROUTE = `${editorPath}/:templateId?`;
export const TABLET_SELF_INSPECTION_ROUTE = `${tabletInspectionList}/*`;

export const tabletEditorPaths = {
  edit: (templateId: string) => `${editorPath}/${encodeURIComponent(templateId)}`,
  create: (...args: Parameters<typeof kioskInspectionDrawingCreatePathWithVisual>) =>
    kioskInspectionDrawingCreatePathWithVisual(...args).replace(KIOSK_INSPECTION_DRAWING_CREATE_PATH, editorPath),
  draft: (templateId: string) =>
    kioskInspectionDrawingCreatePathWithSource(templateId).replace(KIOSK_INSPECTION_DRAWING_CREATE_PATH, editorPath),
  resume: (draftId: string) => `${editorPath}?${new URLSearchParams({ draftId })}`
};

export function useTabletDrawingRotation() {
  useEffect(() => {
    const lock = () => setHaizenRotationAllowed(false);
    const unlock = () => setHaizenRotationAllowed(true);
    unlock();
    window.addEventListener('pageshow', unlock);
    window.addEventListener('pagehide', lock);
    return () => {
      window.removeEventListener('pageshow', unlock);
      window.removeEventListener('pagehide', lock);
      const { pathname } = window.location;
      if (!matchPath(TABLET_SELF_INSPECTION_ROUTE, pathname) &&
          !matchPath(TABLET_INSPECTION_DRAWING_LIBRARY_PATH, pathname) &&
          !matchPath(TABLET_INSPECTION_DRAWING_EDITOR_ROUTE, pathname)) lock();
    };
  }, []);
}
