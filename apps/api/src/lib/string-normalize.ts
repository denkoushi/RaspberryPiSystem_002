export const toTrimmedString = (value: unknown): string => String(value ?? '').trim();
export const toUpperTrimmedCode = (value: string): string => value.trim().toUpperCase();

export function toHalfWidthAscii(value: string): string {
  return value
    .replace(/[！-～]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ');
}

/** 機種名: 第1ハイフンより前を半角大文字化し、先頭10文字（コードポイント） */
export function machineTypeDisplayKey(raw: string): string {
  const trimmed = toHalfWidthAscii(raw.trim());
  const beforeHyphen = trimmed.includes('-') ? trimmed.split('-')[0] ?? '' : trimmed;
  const upper = beforeHyphen.toUpperCase();
  return [...upper].slice(0, 10).join('');
}
