/** 全件置換で、CSV内の別の持ち主に移るタグだけを先に外す。 */
export function codesReleasingNfcTags<Row extends { nfcTagUid: string | null }>(
  tagged: readonly Row[],
  ownersByTag: ReadonlyMap<string, readonly string[]>,
  codeOf: (row: Row) => string
): Set<string> {
  const codes = new Set<string>();
  for (const row of tagged) {
    const owner = ownersByTag.get(row.nfcTagUid?.trim() ?? '')?.[0];
    const code = codeOf(row);
    if (owner !== undefined && owner !== code) codes.add(code);
  }
  return codes;
}
