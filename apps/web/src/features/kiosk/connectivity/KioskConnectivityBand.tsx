export const KIOSK_CONNECTIVITY_BAND_HEIGHT = '52px';

/** The one look and wording of the offline band, shared by every kiosk screen. */
export function KioskConnectivityBand({ offline, since, sinceLabel, zoom = 1 }: {
  offline: boolean; since: number | null; sinceLabel: 'の表示' | 'から'; zoom?: number;
}) {
  const time = since === null ? '--:--' : new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(since);
  return <div role="status" aria-atomic="true" className="relative flex shrink-0 items-center gap-6 px-6 text-[26px] font-bold"
    style={{ zoom: 1 / zoom, height: KIOSK_CONNECTIVITY_BAND_HEIGHT, background: offline ? '#fbbf24' : '#34d399', color: offline ? '#1c1300' : '#03251a' }}>
    <span className="text-[28px] tracking-wider">{offline ? '圏外' : '復帰'}</span>
    <span>{offline ? 'つながっていません' : 'つながりました'}</span>
    {offline && <span className="ml-auto">{time} {sinceLabel}</span>}
  </div>;
}
