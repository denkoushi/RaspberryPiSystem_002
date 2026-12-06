import iconv from 'iconv-lite';

/** UTF-8 として読めなければ Shift_JIS(cp932)とみなし、先頭の BOM を除いて文字列にする。 */
export function decodeCsvText(content: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(content).replace(/^\uFEFF/, '');
  } catch {
    return iconv.decode(content, 'cp932');
  }
}
