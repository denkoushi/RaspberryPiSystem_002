// 最初の読み込みに入るファイルからも使うため、ほかを import しない。
export const tabletInspectionList = '/kiosk/viewer/self-inspection';
export const tabletInspectionDrawingLibrary = '/kiosk/viewer/inspection-drawing';

export function isTabletInspectionPath(pathname: string) {
  return [tabletInspectionList, tabletInspectionDrawingLibrary].some(path => pathname === path || pathname.startsWith(`${path}/`));
}
