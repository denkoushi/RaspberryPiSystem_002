// main.tsx の最初の読み込みに入るため、画面の部品や CSS を import しない。
import { useSyncExternalStore } from 'react';

import { tabletInspectionList } from '../../part-measurement/selfInspectionTabletPath';

import { viewerMoreTiles, viewerWorkTabs, type ViewerMenuTab } from './viewerTiles';

export type ViewerStartPage = 'haizen' | 'history' | 'stocktake' | typeof viewerWorkTabs[number][0] | Exclude<ViewerMenuTab, 'signage'>;
/** 閲覧アプリの中で状態として切り替える画面(自主検査は別の URL)。 */
export type ViewerScreenPage = Exclude<ViewerStartPage, 'selfInspection'>;

export const VIEWER_START_PAGE_LABELS = Object.fromEntries([
  ['haizen', '配膳の場所'], ['history', '照合の記録'], ['stocktake', '棚卸'], ...viewerWorkTabs,
  ...viewerMoreTiles.filter(tile => tile.id !== 'signage').map(tile => [tile.id, tile.label] as const)
]) as Record<ViewerStartPage, string>;

/** 設定していない端末の開始ページ。 */
export const DEFAULT_VIEWER_START_PAGE: ViewerScreenPage = 'haizen';

const STORAGE_KEY = 'viewer-start-page';
const LAUNCHED_KEY = 'viewer-launched';
const FIRST_INPUTS = ['pointerdown', 'keydown'] as const;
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

function finishLaunchOnFirstInput() {
  for (const event of FIRST_INPUTS) window.addEventListener(event, finishLaunch, true);
}

function finishLaunch() {
  for (const event of FIRST_INPUTS) window.removeEventListener(event, finishLaunch, true);
  try { sessionStorage.setItem(LAUNCHED_KEY, 'done'); } catch { /* 起動のときに書けることを確かめてある。 */ }
}

/**
 * 起動(このタブで最初に触るまでの /kiosk/viewer の読み込み)なら開始ページを返す。
 * 触る前に新しい版への読み直しが入っても、開始ページのままにする。印を残せないときは移動しない。
 */
export function claimViewerLaunch(): ViewerStartPage | undefined {
  try {
    if (sessionStorage.getItem(LAUNCHED_KEY) === 'done') return undefined;
    sessionStorage.setItem(LAUNCHED_KEY, 'untouched');
  } catch {
    return undefined;
  }
  finishLaunchOnFirstInput();
  return savedStartPage() ?? DEFAULT_VIEWER_START_PAGE;
}

/** 自主検査の一覧で起動したあと、触る前に読み直しが入ったとき、最初に触るのを待ち直す(待たないと「戻る」も起動とみなす)。 */
export function resumeViewerLaunch() {
  try {
    if (sessionStorage.getItem(LAUNCHED_KEY) === 'untouched') finishLaunchOnFirstInput();
  } catch { /* 印を残せない端末では開始ページへ移らない。 */ }
}

/** AppRoot を読み込む前に URL だけを自主検査の一覧へ替える(ページを読み直さない)。 */
export function replaceUrlWithSelfInspection() {
  window.history.replaceState(window.history.state, '', tabletInspectionList + window.location.search + window.location.hash);
}
