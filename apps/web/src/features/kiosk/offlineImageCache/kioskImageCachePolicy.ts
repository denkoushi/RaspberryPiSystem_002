import { getResolvedClientKey } from '../../../api/http';
import { isKioskPath } from '../kioskSeamlessUpdate';
import { readCached } from '../offline/offlineFlagCache';

export function kioskImageScope(): string | null {
  if (typeof window === 'undefined' || !isKioskPath(window.location.pathname)) return null;
  try {
    const key = getResolvedClientKey();
    return readCached(key) === true ? key : null;
  } catch {
    return null;
  }
}

export function isKioskImageLocalCacheEnabled(): boolean {
  return kioskImageScope() !== null;
}

export function normalizeImagePath(path: string): string {
  return path.replace(/^\/(?:api\/)?/, '');
}

const CACHEABLE_PREFIXES = [
  'storage/part-measurement-drawings/',
  'storage/assembly-procedure-images/',
  'storage/assembly-procedure-assets/',
  'storage/pdf-pages/'
];

export function isCacheableKioskImagePath(rawPath: string): boolean {
  const basePath = normalizeImagePath(rawPath).split('?', 1)[0]!;
  if (!CACHEABLE_PREFIXES.some(prefix => basePath.startsWith(prefix))) return false;
  try {
    return !decodeURIComponent(basePath).split(/[\\/]/).includes('..');
  } catch {
    return false;
  }
}

export function isKioskPdfPageImagePath(path: string): boolean {
  return path.includes('/storage/pdf-pages/');
}

const ENTITY_TAG = /^(?:W\/)?"[^"\r\n]*"$/;

export function parseImageEtag(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return ENTITY_TAG.test(trimmed) ? trimmed : null;
}
