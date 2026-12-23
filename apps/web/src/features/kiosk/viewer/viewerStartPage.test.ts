import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { claimViewerLaunch, replaceUrlWithSelfInspection, resumeViewerLaunch, saveViewerStartPage } from './viewerStartPage';

// 読み直しでは、前のページのリスナーは残らない。
const reload = () => {
  const state = sessionStorage.getItem('viewer-launched');
  window.dispatchEvent(new Event('pointerdown'));
  if (state === null) sessionStorage.removeItem('viewer-launched');
  else sessionStorage.setItem('viewer-launched', state);
};

beforeEach(() => { reload(); localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(['pointerdown', 'keydown'])('returns the start page until the first %s of the tab', (input) => {
  saveViewerStartPage('history');
  expect(claimViewerLaunch()).toBe('history');
  // 触る前の自動の読み直し
  expect(claimViewerLaunch()).toBe('history');
  window.dispatchEvent(new Event(input));
  expect(claimViewerLaunch()).toBeUndefined();
});

it('ends the launch at the first input after the self inspection list reloads', () => {
  saveViewerStartPage('selfInspection');
  expect(claimViewerLaunch()).toBe('selfInspection');
  reload();
  resumeViewerLaunch();
  window.dispatchEvent(new Event('pointerdown'));
  expect(claimViewerLaunch()).toBeUndefined();
});

it('marks the launch even without a start page', () => {
  expect(claimViewerLaunch()).toBe('haizen');
  window.dispatchEvent(new Event('pointerdown'));
  saveViewerStartPage('history');
  expect(claimViewerLaunch()).toBeUndefined();
});

it('treats an unknown value as haizen', () => {
  localStorage.setItem('viewer-start-page', 'signage');
  expect(claimViewerLaunch()).toBe('haizen');
});

it.each(['getItem', 'setItem'])('does not move when sessionStorage.%s fails', (method) => {
  saveViewerStartPage('history');
  const broken = { getItem: () => null, setItem: () => {}, [method]: () => { throw new Error('denied'); } };
  vi.stubGlobal('sessionStorage', broken);
  expect(claimViewerLaunch()).toBeUndefined();
});

it('rewrites the URL to the self inspection list, keeping the search and hash', () => {
  window.history.replaceState(null, '', '/kiosk/viewer?clientKey=a#b');
  replaceUrlWithSelfInspection();
  expect(window.location.pathname + window.location.search + window.location.hash).toBe('/kiosk/viewer/self-inspection?clientKey=a#b');
  window.history.replaceState(null, '', '/');
});
