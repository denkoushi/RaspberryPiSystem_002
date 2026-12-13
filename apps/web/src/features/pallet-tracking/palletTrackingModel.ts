import type { PalletTrackingFrame, PalletTrackingTimeline } from '../../api/client';

export const OBJECT_COLORS = ['#f5b83d', '#5cb8ff', '#c9a2ff', '#8fe0a5', '#ff9c8a', '#7fd6d0', '#e6a3c8', '#b8c46a'] as const;
export const objectColor = (index: number) => OBJECT_COLORS[index % OBJECT_COLORS.length];

/** 記録の間隔(5秒)より十分長く見えなければ、その時刻には写っていないとみなす。 */
export const STALE_SEC = 30;
const JST_MS = 9 * 3_600_000;
const DAY_MS = 86_400_000;

export type Sample = { t: number; cam: number; x1: number; y1: number; x2: number; y2: number; load: number; xMm: number | null; yMm: number | null };
export type FrameRef = { t: number; id: string };
export type RangeMode = 'hour' | 'hours4' | 'today' | 'date';

export function groupSamples(tl: Pick<PalletTrackingTimeline, 'objects' | 'samples'>): Sample[][] {
  const groups: Sample[][] = tl.objects.map(() => []);
  for (const [o, cam, t, x1, y1, x2, y2, load, xMm, yMm] of tl.samples) groups[o]?.push({ t, cam, x1, y1, x2, y2, load, xMm, yMm });
  for (const g of groups) g.sort((a, b) => a.t - b.t);
  return groups;
}

/** t 以前でいちばん新しい要素の位置。無ければ -1。 */
function lastAtOrBefore<T extends { t: number }>(list: readonly T[], t: number): number {
  let lo = 0;
  let hi = list.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].t <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** そのカメラで t 以前にいちばん新しい記録。STALE_SEC より古ければ null。 */
export function sampleAt(list: readonly Sample[], t: number, cam?: number): Sample | null {
  for (let i = lastAtOrBefore(list, t); i >= 0; i -= 1) {
    const s = list[i];
    if (t - s.t > STALE_SEC) return null;
    if (cam === undefined || s.cam === cam) return s;
  }
  return null;
}

export function framesByCamera(frames: readonly PalletTrackingFrame[], cameraCount: number): FrameRef[][] {
  const out: FrameRef[][] = Array.from({ length: cameraCount }, () => []);
  for (const [cam, t, id] of frames) out[cam]?.push({ t, id });
  for (const list of out) list.sort((a, b) => a.t - b.t);
  return out;
}

export function frameIndexAt(list: readonly FrameRef[], t: number): number {
  return lastAtOrBefore(list, t);
}

export function upcomingFrameIds(list: readonly FrameRef[], t: number, count: number): string[] {
  const i = frameIndexAt(list, t);
  return list.slice(i + 1, i + 1 + count).map((f) => f.id);
}

/** 自動のカメラ: 選んだ物の、t 以前でいちばん新しい記録のカメラ。無ければ最初の記録、それも無ければ 0。 */
export function autoCamera(list: readonly Sample[], t: number): number {
  const i = lastAtOrBefore(list, t);
  return list[i >= 0 ? i : 0]?.cam ?? 0;
}

export function eventStarts(events: PalletTrackingTimeline['events'], obj: number): number[] {
  const starts = [
    ...events.stops.filter((v) => v.object === obj).map((v) => v.s),
    ...events.moves.filter((v) => v.object === obj).map((v) => v.s),
    ...events.transfers.filter((v) => v.from === obj || v.to === obj).map((v) => v.s),
    ...events.placed.filter((v) => v.object === obj).map((v) => v.t),
    ...events.removed.filter((v) => v.object === obj).map((v) => v.t)
  ];
  return [...new Set(starts)].sort((a, b) => a - b);
}

export function transferAt(events: PalletTrackingTimeline['events'], obj: number, t: number) {
  return events.transfers.find((v) => (v.from === obj || v.to === obj) && t >= v.s && t <= v.e) ?? null;
}

export function formatDuration(sec: number): string {
  return sec < 60 ? `${Math.round(sec)}秒` : `${Math.round(sec / 60)}分`;
}

export type LaneBar = { s: number; e: number; label: string; partner: number | null };
export type Lanes = { stops: LaneBar[]; moves: LaneBar[]; transfers: LaneBar[] };

export function buildLanes(tl: Pick<PalletTrackingTimeline, 'objects' | 'events'>, obj: number, rangeSec: number): Lanes {
  const clip = (s: number, e: number) => ({ s: Math.max(0, s), e: Math.min(rangeSec, e) });
  const { events, objects } = tl;
  return {
    stops: events.stops
      .filter((v) => v.object === obj)
      .map((v) => ({ ...clip(v.s, v.e), label: [v.zone, formatDuration(v.e - v.s)].filter(Boolean).join(' '), partner: null })),
    moves: events.moves.filter((v) => v.object === obj).map((v) => ({ ...clip(v.s, v.e), label: '', partner: null })),
    transfers: events.transfers
      .filter((v) => v.from === obj || v.to === obj)
      .map((v) => {
        const partner = v.from === obj ? v.to : v.from;
        const name = objects[partner]?.label ?? '';
        return { ...clip(v.s, v.e), label: v.from === obj ? `→ ${name}` : `${name} →`, partner };
      })
  };
}

/** 部品の量を、範囲の最大を 1 に直した階段状のパス(viewBox は 0..rangeSec × 0..height)。 */
export function loadStepPath(list: readonly Sample[], rangeSec: number, height: number): string {
  const max = list.reduce((m, s) => Math.max(m, s.load), 0);
  if (max <= 0 || list.length === 0) return '';
  const y = (load: number) => (height - 1 - (load / max) * (height - 4)).toFixed(2);
  let d = `M${Math.max(0, list[0].t)} ${height}`;
  for (const s of list) d += ` H${Math.max(0, s.t)} V${y(s.load)}`;
  return `${d} H${rangeSec} V${height}Z`;
}

export function axisTicks(fromSec: number, rangeSec: number): number[] {
  const step = [300, 600, 900, 1800, 3600, 7200].find((s) => rangeSec / s <= 8) ?? 7200;
  const first = Math.ceil(fromSec / step) * step;
  const ticks: number[] = [];
  for (let at = first; at < fromSec + rangeSec; at += step) ticks.push(at - fromSec);
  return ticks;
}

/** 地図の世界座標。床合わせ前はカメラ画像の座標(横を画像の縦横比に伸ばす)、後は mm。 */
export function mapPoint(s: Sample, calibrated: boolean, aspect: number): { x: number; y: number } | null {
  if (!calibrated) return { x: ((s.x1 + s.x2) / 2) * aspect, y: s.y2 };
  return s.xMm === null || s.yMm === null ? null : { x: s.xMm, y: s.yMm };
}

export type MapBounds = { x: number; y: number; w: number; h: number };

export function mapBounds(groups: readonly (readonly Sample[])[], calibrated: boolean, aspect: number): MapBounds {
  if (!calibrated) return { x: 0, y: 0, w: aspect, h: 1 };
  const pts = groups.flatMap((g) => g.map((s) => mapPoint(s, true, aspect))).filter((p): p is { x: number; y: number } => p !== null);
  if (pts.length === 0) return { x: 0, y: 0, w: 1, h: 1 };
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const pad = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1) * 0.08;
  const x = Math.min(...xs) - pad;
  const y = Math.min(...ys) - pad;
  return { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y };
}

export function isCalibrated(cameras: readonly { calibrated: boolean }[]): boolean {
  return cameras.length > 0 && cameras.every((c) => c.calibrated);
}

const pad2 = (n: number) => String(n).padStart(2, '0');

export function formatClock(epochSec: number, withSeconds: boolean): string {
  const iso = new Date(epochSec * 1000 + JST_MS).toISOString();
  return withSeconds ? iso.slice(11, 19) : iso.slice(11, 16);
}

export function formatRangeText(fromSec: number, toSec: number): string {
  const d = new Date(fromSec * 1000 + JST_MS);
  return `${pad2(d.getUTCMonth() + 1)}/${pad2(d.getUTCDate())} ${formatClock(fromSec, false)}–${formatClock(toSec, false)}`;
}

export function jstDateString(epochMs: number): string {
  return new Date(epochMs + JST_MS).toISOString().slice(0, 10);
}

/** 画面の時間帯 → API の from/to(最大 12 時間)。日付指定は日本時間の 06:00〜18:00。 */
export function resolveRange(mode: RangeMode, nowMs: number, date: string): { fromMs: number; toMs: number } {
  const toMs = Math.floor(nowMs / 30_000) * 30_000;
  const midnight = Math.floor((toMs + JST_MS) / DAY_MS) * DAY_MS - JST_MS;
  if (mode === 'hour') return { fromMs: toMs - 3_600_000, toMs };
  if (mode === 'hours4') return { fromMs: toMs - 4 * 3_600_000, toMs };
  if (mode === 'today' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { fromMs: Math.max(midnight, toMs - 12 * 3_600_000), toMs };
  const dayStart = Date.parse(`${date}T00:00:00Z`) - JST_MS;
  return { fromMs: dayStart + 6 * 3_600_000, toMs: dayStart + 18 * 3_600_000 };
}
