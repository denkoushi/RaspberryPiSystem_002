import { useMatch } from 'react-router-dom';

import { KIOSK_SELF_INSPECTION_PATH_PREFIX } from './selfInspectionRoutes';
import { tabletInspectionList } from './selfInspectionTabletPath';

export { tabletInspectionList };

export function tabletInspectionPath(path: string) {
  return path.replace(KIOSK_SELF_INSPECTION_PATH_PREFIX, tabletInspectionList);
}

export function useSelfInspectionPath() {
  return useMatch(`${tabletInspectionList}/*`) ? tabletInspectionPath : String;
}
