import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { claimViewerLaunch, replaceUrlWithSelfInspection, saveViewerStartPage } from './viewerStartPage';

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('returns the start page only for the first load of the tab', () => {
  saveViewerStartPage('history');
  expect(claimViewerLaunch()).toBe('history');
  expect(claimViewerLaunch()).toBeUndefined();
});

it('marks the launch even without a start page', () => {
  expect(claimViewerLaunch()).toBe('haizen');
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

it('rewrites the URL to the self inspection list, keeping the search and hash', async () => {
  window.history.replaceState(null, '', '/kiosk/viewer?clientKey=a#b');
  await replaceUrlWithSelfInspection();
  expect(window.location.pathname + window.location.search + window.location.hash).toBe('/kiosk/viewer/self-inspection?clientKey=a#b');
  window.history.replaceState(null, '', '/');
});
