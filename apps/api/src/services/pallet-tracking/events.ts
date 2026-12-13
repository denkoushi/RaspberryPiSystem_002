/**
 * 追跡の記録から出来事(停止・移動・置かれた・運び出し・載せ替え)を出す純粋関数。
 * 床合わせの無いカメラは画像の正規化座標(足元の点)、あるときは床の mm で計算する。
 */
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
  goneSec: 300,
  transferWindowSec: 300,
  transferStepSec: 10,
  transferMinChange: 0.01,
  transferNearImage: 0.35,
  transferNearMm: 2500,
  smoothSec: 15,
};

type Point = { t: number; x: number; y: number; load: number };

function seriesOf(samples: TimelineSample[], calibrated: boolean): Map<number, Point[]> {
  const out = new Map<number, Point[]>();
  for (const s of samples) {
    const useMm = calibrated && s.xMm !== null && s.yMm !== null;
    const x = useMm ? (s.xMm as number) : (s.box[0] + s.box[2]) / 2;
    const y = useMm ? (s.yMm as number) : s.box[3];
    const list = out.get(s.object) ?? [];
    list.push({ t: s.t, x, y, load: s.load });
    out.set(s.object, list);
  }
  for (const list of out.values()) list.sort((a, b) => a.t - b.t);
  return out;
}

function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** t の前後 smooth 秒の中央値。範囲に点が無ければ null。 */
function around(points: Point[], t: number, smooth: number): Point | null {
  const near = points.filter((p) => Math.abs(p.t - t) <= smooth);
  if (!near.length) return null;
  return { t, x: median(near.map((p) => p.x)), y: median(near.map((p) => p.y)), load: median(near.map((p) => p.load)) };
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
  /** 時間帯の長さ(秒)。これより後に見えていない物を運び出しとみなすかの判定に使う */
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
  const series = seriesOf(input.samples, input.calibrated);
  const eps = input.calibrated ? c.moveEpsMmPerSec : c.moveEpsImagePerSec;
  const near = input.calibrated ? c.transferNearMm : c.transferNearImage;
  const events: TimelineEvents = { stops: [], moves: [], placed: [], removed: [], transfers: [] };

  for (const [object, points] of series) {
    if (!points.length) continue;
    if (!input.seenBefore?.has(object)) events.placed.push({ object, t: points[0].t });
    const last = points[points.length - 1];
    const goneLongEnough = input.rangeEndIsNow ? input.rangeSec - last.t >= c.goneSec : true;
    if (!input.seenAfter?.has(object) && goneLongEnough) events.removed.push({ object, t: last.t });

    // 移動: 前後の点の速さが eps を超える区間
    const moving: { s: number; e: number }[] = [];
    for (let i = 1; i < points.length; i += 1) {
      const a = points[i - 1];
      const b = points[i];
      const dt = Math.max(b.t - a.t, 1e-6);
      if (Math.hypot(b.x - a.x, b.y - a.y) / dt > eps) moving.push({ s: a.t, e: b.t });
    }
    const moves = joinSpans(moving, c.moveJoinGapSec).filter((m) => m.e - m.s >= c.moveMinSec);
    for (const m of moves) events.moves.push({ object, ...m });

    // 停止: 移動の間の、見えている区間
    let cursor = points[0].t;
    const stopsOf: { s: number; e: number }[] = [];
    for (const m of [...moves, { s: last.t, e: last.t }]) {
      if (m.s - cursor >= c.stopMinSec) stopsOf.push({ s: cursor, e: m.s });
      cursor = m.e;
    }
    for (const stop of stopsOf) {
      const mid = around(points, (stop.s + stop.e) / 2, (stop.e - stop.s) / 2);
      events.stops.push({ object, ...stop, zone: mid && input.zoneOf ? input.zoneOf(mid.x, mid.y) : null });
    }
  }

  // 載せ替え: 窓の間に A が減り B が増え、A と B が近い
  const objects = [...series.keys()];
  const hits: { t: number; from: number; to: number }[] = [];
  for (let t = 0; t + c.transferWindowSec <= input.rangeSec; t += c.transferStepSec) {
    const before = new Map<number, Point>();
    const after = new Map<number, Point>();
    for (const o of objects) {
      const pts = series.get(o) as Point[];
      const b = around(pts, t, c.smoothSec);
      const a = around(pts, t + c.transferWindowSec, c.smoothSec);
      if (b && a) {
        before.set(o, b);
        after.set(o, a);
      }
    }
    for (const a of before.keys()) {
      const da = (after.get(a) as Point).load - (before.get(a) as Point).load;
      if (da > -c.transferMinChange) continue;
      for (const b of before.keys()) {
        if (a === b) continue;
        const db = (after.get(b) as Point).load - (before.get(b) as Point).load;
        if (db < c.transferMinChange) continue;
        const pa = after.get(a) as Point;
        const pb = after.get(b) as Point;
        if (Math.hypot(pa.x - pb.x, pa.y - pb.y) <= near) hits.push({ t, from: a, to: b });
      }
    }
  }
  for (const hit of hits) {
    const last = [...events.transfers].reverse().find((v) => v.from === hit.from && v.to === hit.to);
    if (last && hit.t - last.e <= c.transferWindowSec) last.e = Math.max(last.e, hit.t + c.transferWindowSec);
    else events.transfers.push({ from: hit.from, to: hit.to, s: hit.t, e: hit.t + c.transferWindowSec });
  }
  for (const v of events.transfers) {
    v.e = Math.min(v.e, input.rangeSec);
  }
  return events;
}
