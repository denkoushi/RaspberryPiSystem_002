/** 週次サマリー PDF のページ分け(純粋)。範囲は [start, end)。 */
export type Span = { start: number; end: number };

export const DAILY_ROW_LIMIT = 52;
export const COVERAGE_ROW_LIMIT = 45;
export const COVERAGE_COLUMN_LIMIT = 45;
export const DETAIL_ITEM_LIMIT = 24;
export const NUMERIC_PAGE_CAP = 40;
export const NUMERIC_PART_HEADING = 1.4;

/**
 * 行を limit 以内のページに分ける。ページ数は ceil(行数/limit)。
 * 切れ目は均等な位置にいちばん近い「グループの先頭」(同じ近さなら前)。
 * どのページも limit 以内にできないときだけグループの途中で切る。
 */
export function splitRows(groupKeys: readonly string[], limit: number): Span[] {
  const n = groupKeys.length;
  const spans: Span[] = [];
  if (n === 0) return spans;
  let start = 0;
  for (let left = Math.ceil(n / limit); left > 1; left -= 1) {
    const lo = Math.max(start + 1, n - limit * (left - 1));
    const hi = Math.min(start + limit, n - (left - 1));
    const target = start + Math.ceil((n - start) / left);
    let best = -1;
    for (let i = lo; i <= hi; i += 1) {
      if (groupKeys[i] !== groupKeys[i - 1] && (best < 0 || Math.abs(i - target) < Math.abs(best - target))) best = i;
    }
    if (best < 0) best = Math.min(hi, Math.max(lo, target));
    spans.push({ start, end: best });
    start = best;
  }
  spans.push({ start, end: n });
  return spans;
}

/** グループを持たない行を均等に分ける。 */
export const splitEven = (count: number, limit: number): Span[] =>
  splitRows(Array.from({ length: count }, (_, i) => String(i)), limit);

/** 詳細ページ: 測定箇所を limit ずつ。0件でも1ページ。 */
export function splitDetailItems(count: number, limit = DETAIL_ITEM_LIMIT): Span[] {
  const spans: Span[] = [];
  for (let start = 0; start < count; start += limit) spans.push({ start, end: Math.min(count, start + limit) });
  return spans.length ? spans : [{ start: 0, end: 0 }];
}

export type NumericSegment = { part: number; start: number; end: number };

/**
 * 数値データ: 品目ごとの見出し(高さ heading)+測定箇所1行(高さ1)を cap 以内のページに詰める。
 * 入りきらない品目は次のページへ送り、1ページを超える品目は分けて、続きにも見出しを付ける。
 */
export function splitNumericRows(
  itemCounts: readonly number[],
  cap = NUMERIC_PAGE_CAP,
  heading = NUMERIC_PART_HEADING,
): NumericSegment[][] {
  const perPage = Math.max(1, Math.floor(cap - heading));
  const pages: NumericSegment[][] = [];
  let cur: NumericSegment[] = [];
  let used = 0;
  itemCounts.forEach((count, part) => {
    let start = 0;
    do {
      const remain = count - start;
      if (cur.length && used + (heading + remain) > cap) {
        pages.push(cur);
        cur = [];
        used = 0;
      }
      const take = Math.min(remain, perPage);
      cur.push({ part, start, end: start + take });
      used += heading + take;
      start += take;
      if (start < count) {
        pages.push(cur);
        cur = [];
        used = 0;
      }
    } while (start < count);
  });
  if (cur.length) pages.push(cur);
  return pages;
}
