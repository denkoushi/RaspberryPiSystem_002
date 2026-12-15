import { median } from '../../lib/number-utils';
import { DAY_MS, JST_OFFSET_MS } from '../../lib/time-constants';

import type { PalletTrackingFrame, PalletTrackingPerson, PalletTrackingTimeline } from '../../api/client';

export const OBJECT_COLORS = ['#f5b83d', '#5cb8ff', '#c9a2ff', '#8fe0a5', '#ff9c8a', '#7fd6d0', '#e6a3c8', '#b8c46a'] as const;

/** 色は物の id から決める(再取得しても同じ物は同じ色)。ラベル "P37" の番号があればそれを使う。 */
export function objectColor(o: { id: string; label: string }): string {
  const seq = /(\d+)$/.exec(o.label);
  let n = seq ? Number(seq[1]) : 0;
  if (!seq) for (const ch of o.id) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return OBJECT_COLORS[n % OBJECT_COLORS.length];
}

/** 選んだ物の位置。id で探し、無ければ先頭、物が無ければ -1。 */
export function selectedIndex(objects: readonly { id: string }[], selectedId: string | null): number {
  if (objects.length === 0) return -1;
  const i = selectedId === null ? -1 : objects.findIndex((o) => o.id === selectedId);
  return i >= 0 ? i : 0;
}

/** 記録の間隔より十分長く見えなければ、その時刻には写っていないとみなす。下限(秒)。 */
export const STALE_SEC = 30;

/** そのカメラの「見えていない」とみなす秒数: max(30, 記録間隔の中央値 × 3)。 */
export function staleThreshold(frames: readonly { t: number }[]): number {
  const gaps: number[] = [];
  for (let i = 1; i < frames.length; i += 1) gaps.push(frames[i].t - frames[i - 1].t);
  if (gaps.length === 0) return STALE_SEC;
  return Math.max(STALE_SEC, 3 * (median(gaps) ?? 0));
}

export type Sample = { t: number; cam: number; x1: number; y1: number; x2: number; y2: number; load: number; xMm: number | null; yMm: number | null };
export type FrameRef = { t: number; id: string | null; people: PalletTrackingPerson[] };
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

/** そのカメラで t 以前にいちばん新しい記録。そのカメラのしきい値(stale[cam]、無ければ STALE_SEC)より古ければ null。 */
export function sampleAt(list: readonly Sample[], t: number, cam?: number, stale: readonly number[] = []): Sample | null {
  const limit = (c: number) => stale[c] ?? STALE_SEC;
  const bound = cam === undefined ? Math.max(STALE_SEC, ...stale) : limit(cam);
  for (let i = lastAtOrBefore(list, t); i >= 0; i -= 1) {
    const s = list[i];
    if (t - s.t > bound) return null;
    if (cam === undefined ? t - s.t <= limit(s.cam) : s.cam === cam) return s;
  }
  return null;
}

export function framesByCamera(frames: readonly PalletTrackingFrame[], cameraCount: number): FrameRef[][] {
  const out: FrameRef[][] = Array.from({ length: cameraCount }, () => []);
  for (const [cam, t, id, people] of frames) out[cam]?.push({ t, id, people });
  for (const list of out) list.sort((a, b) => a.t - b.t);
  return out;
}

/** 古さの判定には全コマを使い、写真と骨格の選択・先読みだけ絞る。 */
export function availableFrames(list: readonly FrameRef[]) {
  return list.filter((frame) => frame.id !== null);
}

export function frameIndexAt(list: readonly FrameRef[], t: number): number {
  return lastAtOrBefore(list, t);
}

export function upcomingFrameIds(list: readonly FrameRef[], t: number, count: number): string[] {
  const i = frameIndexAt(list, t);
  return list.slice(i + 1, i + 1 + count).flatMap((f) => f.id ? [f.id] : []);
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

export type LaneBar = { s: number; e: number; label: string; partner: number | null; color?: string };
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
        return { ...clip(v.s, v.e), label: v.from === obj ? `→ ${name}` : `${name} →`, partner, color: objects[partner] ? objectColor(objects[partner]) : undefined };
      })
  };
}

/** 部品の量を、範囲の最大を 1 に直した階段状のパス(viewBox は 0..rangeSec × 0..height)。 */
export function loadStepPath(list: readonly Sample[], rangeSec: number, height: number, stale: readonly number[] = []): string {
  const max = list.reduce((m, s) => Math.max(m, s.load), 0);
  if (max <= 0 || list.length === 0) return '';
  const y = (load: number) => (height - 1 - (load / max) * (height - 4)).toFixed(2);
  const limit = (s: Sample) => stale[s.cam] ?? STALE_SEC;
  let d = '';
  let prev: Sample | null = null;
  const close = () => {
    if (prev) d += ` H${Math.min(rangeSec, Math.max(0, prev.t) + limit(prev))} V${height}Z`;
  };
  for (const s of list) {
    if (!prev || s.t - prev.t > limit(prev)) {
      close();
      d += `${d ? ' ' : ''}M${Math.max(0, s.t)} ${height}`;
    }
    d += ` H${Math.max(0, s.t)} V${y(s.load)}`;
    prev = s;
  }
  close();
  return d;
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

/** 画像の上のクリック位置を 0〜1 に直す。 */
export function normalisedPoint(clientX: number, clientY: number, rect: { left: number; top: number; width: number; height: number }): [number, number] | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  const c = (v: number) => Math.min(1, Math.max(0, v));
  return [c((clientX - rect.left) / rect.width), c((clientY - rect.top) / rect.height)];
}

const pad2 = (n: number) => String(n).padStart(2, '0');

export function formatClock(epochSec: number, withSeconds: boolean): string {
  const iso = new Date(epochSec * 1000 + JST_OFFSET_MS).toISOString();
  return withSeconds ? iso.slice(11, 19) : iso.slice(11, 16);
}

export function formatRangeText(fromSec: number, toSec: number): string {
  const d = new Date(fromSec * 1000 + JST_OFFSET_MS);
  return `${pad2(d.getUTCMonth() + 1)}/${pad2(d.getUTCDate())} ${formatClock(fromSec, false)}–${formatClock(toSec, false)}`;
}

export function jstDateString(epochMs: number): string {
  return new Date(epochMs + JST_OFFSET_MS).toISOString().slice(0, 10);
}

/** 画面の時間帯 → API の from/to(最大 12 時間)。日付指定は日本時間の 06:00〜18:00。 */
export function resolveRange(mode: RangeMode, nowMs: number, date: string): { fromMs: number; toMs: number } {
  const toMs = Math.floor(nowMs / 30_000) * 30_000;
  const midnight = Math.floor((toMs + JST_OFFSET_MS) / DAY_MS) * DAY_MS - JST_OFFSET_MS;
  if (mode === 'hour') return { fromMs: toMs - 3_600_000, toMs };
  if (mode === 'hours4') return { fromMs: toMs - 4 * 3_600_000, toMs };
  if (mode === 'today' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { fromMs: Math.max(midnight, toMs - 12 * 3_600_000), toMs };
  const dayStart = Date.parse(`${date}T00:00:00Z`) - JST_OFFSET_MS;
  return { fromMs: dayStart + 6 * 3_600_000, toMs: dayStart + 18 * 3_600_000 };
}
