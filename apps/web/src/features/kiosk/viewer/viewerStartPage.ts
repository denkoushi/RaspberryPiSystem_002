// main.tsx の最初の読み込みに入るため、画面の部品や CSS を import しない。
import { useSyncExternalStore } from 'react';

import { viewerMoreTiles, viewerWorkTabs, type ViewerMenuTab } from './viewerTiles';

export type ViewerStartPage = 'haizen' | 'history' | 'stocktake' | typeof viewerWorkTabs[number][0] | Exclude<ViewerMenuTab, 'signage'>;
/** 閲覧アプリの中で状態として切り替える画面(自主検査は別の URL)。 */
export type ViewerScreenPage = Exclude<ViewerStartPage, 'selfInspection'>;

export const VIEWER_START_PAGE_LABELS = Object.fromEntries([
  ['haizen', '配膳の場所'], ['history', '照合の記録'], ['stocktake', '棚卸'], ...viewerWorkTabs,
  ...viewerMoreTiles.filter(tile => tile.id !== 'signage').map(tile => [tile.id, tile.label] as const)
]) as Record<ViewerStartPage, string>;

const STORAGE_KEY = 'viewer-start-page';
const LAUNCHED_KEY = 'viewer-launched';
const listeners = new Set<() => void>();

function savedStartPage(): ViewerStartPage | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value && Object.prototype.hasOwnProperty.call(VIEWER_START_PAGE_LABELS, value) ? value as ViewerStartPage : null;
  } catch {
    return null;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useSavedViewerStartPage() {
  return useSyncExternalStore(subscribe, savedStartPage);
}

/** 保存できないときは例外を投げる。 */
export function saveViewerStartPage(page: ViewerStartPage | null) {
  if (page === null) localStorage.removeItem(STORAGE_KEY);
  else localStorage.setItem(STORAGE_KEY, page);
  listeners.forEach(listener => listener());
}

/** 起動(このタブで最初の /kiosk/viewer の読み込み)なら開始ページを返す。印を残せないときは移動しない。 */
export function claimViewerLaunch(): ViewerStartPage | undefined {
  try {
    if (sessionStorage.getItem(LAUNCHED_KEY)) return undefined;
    sessionStorage.setItem(LAUNCHED_KEY, '1');
  } catch {
    return undefined;
  }
  return savedStartPage() ?? 'haizen';
}

/** AppRoot を読み込む前に URL だけを自主検査の一覧へ替える(ページを読み直さない)。 */
export async function replaceUrlWithSelfInspection() {
  const { tabletInspectionList } = await import('../../part-measurement/selfInspectionTabletRoutes');
  window.history.replaceState(window.history.state, '', tabletInspectionList + window.location.search + window.location.hash);
}
