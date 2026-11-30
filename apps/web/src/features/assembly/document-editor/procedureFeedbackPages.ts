/** 感想の文に書かれたページの範囲(1始まり、両端を含む)。読み取れないときは空。 */
export type FeedbackPageRange = readonly [first: number, last: number];

const separator = '\\s*(?:ページ目?)?\\s*(?:[、,・/&とや]|および|及び|から|[~〜–—−-])\\s*';
const pageGroup = new RegExp(`(\\d+(?:${separator}\\d+)*)\\s*ページ目\\s*(まで|以降|以後|以前|から|より)?`, 'g');
const rangeSeparator = /から|[~〜–—−-]/;

/** 「以降」など開いた範囲が1つでもあれば、どのページの話か決められないので空を返す。 */
export function readFeedbackPageRanges(text: string): FeedbackPageRange[] {
  const ranges: FeedbackPageRange[] = [];
  for (const [, group, suffix] of text.normalize('NFKC').matchAll(pageGroup)) {
    const parts = group.split(/(\d+)/);
    let endsWithRange = false;
    for (let index = 1; index < parts.length; index += 2) {
      const page = Number(parts[index]);
      const previous = ranges[ranges.length - 1];
      endsWithRange = index > 1 && rangeSeparator.test(parts[index - 1]);
      if (endsWithRange) ranges[ranges.length - 1] = [Math.min(previous[0], page), Math.max(previous[1], page)];
      else ranges.push([page, page]);
    }
    if (suffix && !(suffix === 'まで' && endsWithRange)) return [];
  }
  return ranges;
}

/** ページの分からない感想と、今の文書に無いページだけの感想は、どのページでも出す。 */
export function isFeedbackItemVisible(text: string, visiblePages: readonly number[], pageCount: number): boolean {
  const ranges = readFeedbackPageRanges(text).filter(([first, last]) => last >= 1 && first <= pageCount);
  return ranges.length === 0 || ranges.some(([first, last]) => visiblePages.some(page => first <= page && page <= last));
}
