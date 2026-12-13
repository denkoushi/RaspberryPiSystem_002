/**
 * 追跡の記録から出来事(停止・移動・置かれた・運び出し・載せ替え)を出す純粋関数。
 * 床合わせの無いカメラは画像の正規化座標(足元の点)、あるときは床の mm で計算する。
 * 床合わせが無いときは、カメラごとに別の系列として扱う(向きの違う画像の座標を混ぜない)。
 * 見えていない時間(maxGapSec を超える空き)は、停止にも移動にも数えない。
 */
import { median } from '../part-measurement/self-inspection-reduction/reduction-stats.js';

import type { Box } from './tracker.js';

export type TimelineSample = {
  object: number;
  camera: number;
  /** 時間帯の始まりからの秒 */
  t: number;
  box: Box;
  load: number;
  xMm: number | null;
  yMm: number | null;
};

export type TimelineEvents = {
  stops: { object: number; s: number; e: number; zone: string | null }[];
  moves: { object: number; s: number; e: number }[];
  placed: { object: number; t: number }[];
  removed: { object: number; t: number }[];
  transfers: { from: number; to: number; s: number; e: number }[];
};

export type EventConfig = {
  stopMinSec: number;
  moveMinSec: number;
  moveJoinGapSec: number;
  /** 画像座標で「動いた」とみなす1秒あたりの移動(対角 = 1) */
  moveEpsImagePerSec: number;
  moveEpsMmPerSec: number;
  /** 位置の揺れを均す幅(前後の秒) */
  positionSmoothSec: number;
  /** この秒数の間の正味の移動で「動いた」を判定する */
  moveWindowSec: number;
  /** 揺れと区別するための最小の正味の移動 */
  moveMinDispImage: number;
  moveMinDispMm: number;
  /** これより長い空きは見えていない時間として区切る */
  maxGapSec: number;
  /** 最後に見えてからこの秒数見えなければ運び出し */
  goneSec: number;
  transferWindowSec: number;
  transferStepSec: number;
  transferMinChange: number;
  transferNearImage: number;
  transferNearMm: number;
  smoothSec: number;
};

export const DEFAULT_EVENT_CONFIG: EventConfig = {
  stopMinSec: 60,
  moveMinSec: 5,
  moveJoinGapSec: 5,
  moveEpsImagePerSec: 0.004,
  moveEpsMmPerSec: 60,
  positionSmoothSec: 10,
  moveWindowSec: 20,
  moveMinDispImage: 0.03,
  moveMinDispMm: 300,
  maxGapSec: 120,
  goneSec: 300,
  transferWindowSec: 300,
  transferStepSec: 10,
  transferMinChange: 0.01,
  transferNearImage: 0.35,
  transferNearMm: 2500,
  smoothSec: 15,
};

type Point = { t: number; x: number; y: number; load: number };
type Series = { object: number; camera: number | null; points: Point[] };

function seriesOf(samples: TimelineSample[], calibrated: boolean): Series[] {
  const out = new Map<string, Series>();
  for (const s of samples) {
    const useMm = calibrated && s.xMm !== null && s.yMm !== null;
    const key = calibrated ? `${s.object}` : `${s.object}:${s.camera}`;
    const series = out.get(key) ?? { object: s.object, camera: calibrated ? null : s.camera, points: [] };
    series.points.push({
      t: s.t,
      x: useMm ? (s.xMm as number) : (s.box[0] + s.box[2]) / 2,
      y: useMm ? (s.yMm as number) : s.box[3],
      load: s.load,
    });
    out.set(key, series);
  }
  for (const series of out.values()) series.points.sort((a, b) => a.t - b.t);
  return [...out.values()];
}

/** 空でない配列の中央値(呼び出し側で from < to を確かめてある)。 */
function medianOf(values: number[]): number {
  return median(values) as number;
}

/** t 以上の最初の点の位置(二分探索)。 */
function lowerBound(points: Point[], t: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** t の前後 smooth 秒の中央値。範囲に点が無ければ null。 */
function around(points: Point[], t: number, smooth: number): Point | null {
  const from = lowerBound(points, t - smooth);
  const to = lowerBound(points, t + smooth + 1e-9);
  if (from >= to) return null;
  const near = points.slice(from, to);
  return { t, x: medianOf(near.map((p) => p.x)), y: medianOf(near.map((p) => p.y)), load: medianOf(near.map((p) => p.load)) };
}

/** maxGapSec を超える空きで区切った、続けて見えていた区間。 */
function segments(points: Point[], maxGapSec: number): Point[][] {
  const out: Point[][] = [];
  for (const p of points) {
    const last = out.at(-1);
    if (last && p.t - (last.at(-1) as Point).t <= maxGapSec) last.push(p);
    else out.push([p]);
  }
  return out;
}

function joinSpans(spans: { s: number; e: number }[], gap: number): { s: number; e: number }[] {
  const out: { s: number; e: number }[] = [];
  for (const span of spans) {
    const last = out.at(-1);
    if (last && span.s - last.e <= gap) last.e = Math.max(last.e, span.e);
    else out.push({ ...span });
  }
  return out;
}

export function computeEvents(input: {
  samples: TimelineSample[];
  calibrated: boolean;
  /** 時間帯の長さ(秒) */
  rangeSec: number;
  /** 時間帯の終わりが今なら、まだ見えなくなって goneSec 経っていない物を運び出しにしない */
  rangeEndIsNow: boolean;
  /** 時間帯の前から見えていた物(置かれたを出さない) */
  seenBefore?: Set<number>;
  /** 時間帯の後にも見えた物(運び出しを出さない) */
  seenAfter?: Set<number>;
  zoneOf?: (x: number, y: number) => string | null;
  config?: Partial<EventConfig>;
}): TimelineEvents {
  const c = { ...DEFAULT_EVENT_CONFIG, ...input.config };
  const all = seriesOf(input.samples, input.calibrated);
  const eps = input.calibrated ? c.moveEpsMmPerSec : c.moveEpsImagePerSec;
  const near = input.calibrated ? c.transferNearMm : c.transferNearImage;
  const events: TimelineEvents = { stops: [], moves: [], placed: [], removed: [], transfers: [] };

  // 置かれた・運び出し: 物ごと(カメラをまたいで最初と最後)
  const firstLast = new Map<number, { first: number; last: number }>();
  for (const s of input.samples) {
    const v = firstLast.get(s.object);
    if (!v) firstLast.set(s.object, { first: s.t, last: s.t });
    else {
      v.first = Math.min(v.first, s.t);
      v.last = Math.max(v.last, s.t);
    }
  }
  for (const [object, { first, last }] of [...firstLast].sort((a, b) => a[0] - b[0])) {
    if (!input.seenBefore?.has(object)) events.placed.push({ object, t: first });
    const goneLongEnough = input.rangeEndIsNow ? input.rangeSec - last >= c.goneSec : true;
    if (!input.seenAfter?.has(object) && goneLongEnough) events.removed.push({ object, t: last });
  }

  for (const series of all) {
    for (const seg of segments(series.points, c.maxGapSec)) {
      // 揺れを均した位置の、moveWindowSec の間の正味の移動で見る
      const smooth = seg.map((p) => around(seg, p.t, c.positionSmoothSec) as Point);
      const minDisp = input.calibrated ? c.moveMinDispMm : c.moveMinDispImage;
      const moving: { s: number; e: number }[] = [];
      for (let i = 0, j = 0; i < smooth.length; i += 1) {
        while (j < smooth.length && smooth[j].t < smooth[i].t + c.moveWindowSec) j += 1;
        if (j >= smooth.length) break;
        const a = smooth[i];
        const b = smooth[j];
        const disp = Math.hypot(b.x - a.x, b.y - a.y);
        if (disp > minDisp && disp / Math.max(b.t - a.t, 1e-6) > eps) moving.push({ s: a.t, e: b.t });
      }
      const moves = joinSpans(moving, c.moveJoinGapSec).filter((m) => m.e - m.s >= c.moveMinSec);
      for (const m of moves) events.moves.push({ object: series.object, ...m });

      const segEnd = (seg.at(-1) as Point).t;
      let cursor = seg[0].t;
      for (const m of [...moves, { s: segEnd, e: segEnd }]) {
        if (m.s - cursor >= c.stopMinSec) {
          const mid = around(seg, (cursor + m.s) / 2, (m.s - cursor) / 2);
          events.stops.push({ object: series.object, s: cursor, e: m.s, zone: mid && input.zoneOf ? input.zoneOf(mid.x, mid.y) : null });
        }
        cursor = m.e;
      }
    }
  }
  events.moves.sort((a, b) => a.s - b.s);
  events.stops.sort((a, b) => a.s - b.s);

  // 載せ替え: 窓の間に A が減り B が増え、A と B が近い(床合わせが無いときは同じカメラの中だけ)
  const hits: { t: number; from: number; to: number }[] = [];
  for (let t = 0; t + c.transferWindowSec <= input.rangeSec; t += c.transferStepSec) {
    const pairs: { series: Series; before: Point; after: Point }[] = [];
    for (const series of all) {
      const before = around(series.points, t, c.smoothSec);
      const after = around(series.points, t + c.transferWindowSec, c.smoothSec);
      if (before && after) pairs.push({ series, before, after });
    }
    for (const a of pairs) {
      if (a.after.load - a.before.load > -c.transferMinChange) continue;
      for (const b of pairs) {
        if (a.series.object === b.series.object || a.series.camera !== b.series.camera) continue;
        if (b.after.load - b.before.load < c.transferMinChange) continue;
        if (Math.hypot(a.after.x - b.after.x, a.after.y - b.after.y) <= near) {
          hits.push({ t, from: a.series.object, to: b.series.object });
        }
      }
    }
  }
  for (const hit of hits) {
    const last = [...events.transfers].reverse().find((v) => v.from === hit.from && v.to === hit.to);
    if (last && hit.t - last.e <= c.transferWindowSec) last.e = Math.max(last.e, hit.t + c.transferWindowSec);
    else events.transfers.push({ from: hit.from, to: hit.to, s: hit.t, e: hit.t + c.transferWindowSec });
  }
  for (const v of events.transfers) v.e = Math.min(v.e, input.rangeSec);
  return events;
}
