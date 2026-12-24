/** If-None-Match uses weak comparison (RFC 9110 §8.8.3.2). */
export function ifNoneMatchSatisfied(
  ifNoneMatchHeader: string | string[] | undefined,
  etag: string
): boolean {
  if (!ifNoneMatchHeader || !etag?.trim()) return false;
  const expected = etag.trim().replace(/^W\//, '');
  const values = Array.isArray(ifNoneMatchHeader) ? ifNoneMatchHeader : [ifNoneMatchHeader];
  if (values.join(',').trim() === '*') return true;
  return values.some((value) => {
    // An opaque tag may itself contain commas.
    const tags = value.matchAll(/(?:^|,)\s*((?:W\/)?"[^"]*")\s*(?=,|$)/g);
    for (const [, tag] of tags) {
      if (tag?.replace(/^W\//, '') === expected) return true;
    }
    return false;
  });
}
