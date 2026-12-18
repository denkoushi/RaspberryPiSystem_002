/** 1つの資源の日本語名を表示用に連結する(名前が無ければ undefined)。 */
export function formatResourceJapaneseNames(names: readonly string[] | undefined): string | undefined {
  return names?.join(' / ');
}

/**
 * 資源 CD と API の resourceNameMap を結合した表示（資源スロット UI とカードヘッダで共有）。
 */
export function formatResourceCdWithJapaneseNames(
  resourceCd: string,
  resourceNameMap: Record<string, string[]>
): string {
  const names = resourceNameMap[resourceCd] ?? [];
  return names.length > 0 ? `${resourceCd}（${formatResourceJapaneseNames(names)}）` : resourceCd;
}
