const tokyoDateTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

/** 東京時間の「YYYY-MM-DD HH:mm」。 */
export function formatTokyoDateTime(date: Date): string {
  return tokyoDateTime.format(date);
}
