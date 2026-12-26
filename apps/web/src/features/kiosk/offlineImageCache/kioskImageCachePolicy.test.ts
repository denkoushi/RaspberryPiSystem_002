import { afterEach, expect, it, vi } from 'vitest';

import { getResolvedClientKey } from '../../../api/http';
import { writeCached, writeLocalOperationCached } from '../grindingPlanningBoard/offline/offlineFlagCache';

import {
  isCacheableKioskImagePath,
  isKioskImageLocalCacheEnabled,
  isKioskPdfPageImagePath,
  normalizeImagePath,
  parseImageEtag
} from './kioskImageCachePolicy';

vi.mock('../../../api/http', () => ({ getResolvedClientKey: vi.fn() }));

afterEach(() => {
  window.history.replaceState(null, '', '/');
  localStorage.clear();
});

it('requires a kiosk route and a positive cached answer for this device', () => {
  vi.mocked(getResolvedClientKey).mockReturnValue('device');
  writeCached('device', true);
  window.history.replaceState(null, '', '/kiosk');
  expect(isKioskImageLocalCacheEnabled()).toBe(false);
  writeCached('device', false);
  writeLocalOperationCached('device', true);
  window.history.replaceState(null, '', '/admin/kiosk');
  expect(isKioskImageLocalCacheEnabled()).toBe(false);
  window.history.replaceState(null, '', '/kiosk');
  expect(isKioskImageLocalCacheEnabled()).toBe(true);
  vi.mocked(getResolvedClientKey).mockReturnValue('other');
  expect(isKioskImageLocalCacheEnabled()).toBe(false);
  vi.mocked(getResolvedClientKey).mockImplementation(() => { throw new Error(); });
  expect(isKioskImageLocalCacheEnabled()).toBe(false);
});

it('keeps query variants separate and rejects malformed entity tags', () => {
  for (const prefix of ['/api/', '/', '']) {
    expect(normalizeImagePath(prefix + 'storage/a?w=1920')).toBe('storage/a?w=1920');
  }
  expect(parseImageEtag('W/"x"')).toBe('W/"x"');
  for (const value of ['*', 'x', '"a", "b"', '"a\nb"', 1]) expect(parseImageEtag(value)).toBeNull();
});

it.each(['part-measurement-drawings', 'assembly-procedure-images', 'assembly-procedure-assets', 'pdf-pages'])(
  'allows only descendants of storage/%s', folder => {
    for (const prefix of ['', '/', '/api/']) {
      const path = prefix + 'storage/' + folder;
      expect(isCacheableKioskImagePath(path + '/a.png?w=1920')).toBe(true);
      expect(isCacheableKioskImagePath(path + '-other/a.png')).toBe(false);
      expect(isCacheableKioskImagePath(path + '/../photos/a.jpg')).toBe(false);
      expect(isCacheableKioskImagePath(path + '/%2e%2e/photos/a.jpg')).toBe(false);
    }
  }
);

it('detects PDF page images only under /storage/pdf-pages/', () => {
  expect(isKioskPdfPageImagePath('/api/storage/pdf-pages/doc/a.png')).toBe(true);
  expect(isKioskPdfPageImagePath('https://pi.local/api/storage/pdf-pages/doc/a.png')).toBe(true);
  expect(isKioskPdfPageImagePath('storage/pdf-pages/doc/a.png')).toBe(false);
});
