/** 日本時間と UTC の差(ミリ秒)。 */
export const JST_OFFSET_MS = 9 * 3_600_000;

/** at を日本時間の日付にして、UTC 0時の Date で返す(@db.Date との比較用)。 */
export function toJstDate(at: Date): Date {
  const jst = new Date(at.getTime() + JST_OFFSET_MS);
  return new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate()));
}

export const DAY_MS = 86_400_000;

/** at の日本時間の日付が属する週の月曜(UTC 0時の Date)。 */
export function jstMondayOf(at: Date): Date {
  const today = toJstDate(at);
  return new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * DAY_MS);
}

/** 日本時間の日付(YYYY-MM-DD)。 */
export function jstDate(date: Date): string {
  return toJstDate(date).toISOString().slice(0, 10);
}
