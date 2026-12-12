// Copied verbatim from origin/main apps/api/src/services/signage/mobile-placement-parts-shelf/normalizers.ts
export function toHalfWidthAscii(value: string): string {
  return value
    .replace(/[！-～]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ');
}

/** 機種名: 第1ハイフンより前を半角大文字化し、先頭10文字（コードポイント） */
export function legacyMachineTypeDisplayKey(raw: string): string {
  const trimmed = toHalfWidthAscii(raw.trim());
  const beforeHyphen = trimmed.includes('-') ? trimmed.split('-')[0] ?? '' : trimmed;
  const upper = beforeHyphen.toUpperCase();
  return [...upper].slice(0, 10).join('');
}
