import type { Stats } from 'fs';

/** 要領書/サイネージ共通の PDF ページ画像。再変換で中身が変われば mtime/size が変わり ETag も変わる。 */
export const DEFAULT_PDF_PAGE_CACHE_CONTROL =
  'public, max-age=86400, stale-while-revalidate=604800';

export function buildPdfPageEtag(stat: Pick<Stats, 'size' | 'mtimeMs'>): string {
  return `"${stat.size}-${stat.mtimeMs}"`;
}

export { ifNoneMatchSatisfied } from '../../lib/http-etag.js';

export function resolvePdfPageCacheControl(): string {
  const raw = process.env.PDF_PAGES_CACHE_CONTROL?.trim();
  return raw && raw.length > 0 ? raw : DEFAULT_PDF_PAGE_CACHE_CONTROL;
}
