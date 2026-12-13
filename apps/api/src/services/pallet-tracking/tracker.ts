/**
 * 固定カメラのパレット追跡(1台分の1コマを進める純粋関数)。
 * 位置の連続性を主に、見た目(DINOv3 の正規化ベクトル)は再登場の照合に使う。
 * 座標は画像の 0〜1 の正規化(x1, y1, x2, y2)。距離は画像の対角を 1 とした値。
 */

export type Box = [number, number, number, number];

export type TrackDetection = { box: Box; embedding: Float32Array; load: number; score: number };

export type TrackObjectState = {
  id: string;
  /** 最後に見えたカメラ。位置で結ぶのは同じカメラの物だけ */
  cameraId?: string;
  seq: number;
  lastBox: Box;
  lastSeenAt: Date;
  embedding: Float32Array;
  hits: number;
  confirmed: boolean;
  state: 'active' | 'lost';
};

export type TrackerConfig = {
  /** この秒数以内に見えた物は位置で結ぶ */
  activeKeepSec: number;
  /** この秒数以内に見失った物は見た目で照合する */
  reidKeepSec: number;
  /** 位置で結ぶ距離の上限(対角 = 1) */
  matchDist: number;
  /** 位置で結ぶときの見た目の下限(明らかに別物を結ばない) */
  matchMinSim: number;
  /** 離れた場所での再登場とみなす見た目の下限 */
  reidMinSim: number;
  /** 再登場の照合で 1 番目と 2 番目に要る差 */
  reidMinMargin: number;
  /** 同じ場所で見失った物を結ぶときの見た目の下限(人が前を横切った場合) */
  samePlaceMinSim: number;
  /** 同じ場所で見失った物を結べるのは、見失ってからこの秒数まで */
  samePlaceKeepSec: number;
  /** 1コマの間に大きく動いた物を結ぶ距離の上限(運ばれているパレット) */
  moveMatchDist: number;
  /** 大きく動いた物を結ぶときの見た目の下限 */
  moveMinSim: number;
  /** 大きく動いた物を結ぶとき、ほかの候補との見た目の差 */
  moveMinMargin: number;
  /** この回数見えたら確定 */
  minHits: number;
  /** 見た目の記憶の更新の重み(新しい観測の割合) */
  embeddingAlpha: number;
};

export const DEFAULT_TRACKER_CONFIG: TrackerConfig = {
  activeKeepSec: 120,
  reidKeepSec: 12 * 3600,
  matchDist: 0.12,
  // 机上の実写では同じトレーの類似の最小 0.83、別トレーの最大 0.90 で重なる。
  // 取り違えより新しい番号を付ける方を選ぶ(番号の取り違えは行方を壊すため)。
  matchMinSim: 0.7,
  reidMinSim: 0.92,
  reidMinMargin: 0.05,
  samePlaceMinSim: 0.85,
  samePlaceKeepSec: 300,
  moveMatchDist: 0.7,
  moveMinSim: 0.85,
  moveMinMargin: 0.03,
  minHits: 2,
  embeddingAlpha: 0.1,
};

export type TrackStepResult = {
  /** 検出ごとの物の id(未確定の物も id を持つ。reused のときは結べなかった検出が undefined) */
  assignments: string[];
  /** 変わった物と新しい物 */
  upserts: TrackObjectState[];
  /** 記録から外す未確定の物 */
  deletes: string[];
};

export function center(box: Box): [number, number] {
  return [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
}

/** 足元(箱の下辺の中央)。地図に描く位置。 */
export function footPoint(box: Box): [number, number] {
  return [(box[0] + box[2]) / 2, box[3]];
}

export function boxDistance(a: Box, b: Box): number {
  const [ax, ay] = center(a);
  const [bx, by] = center(b);
  return Math.hypot(ax - bx, ay - by) / Math.SQRT2;
}

export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) dot += a[i] * b[i];
  return dot;
}

export function normalize(v: Float32Array): Float32Array {
  let n = 0;
  for (let i = 0; i < v.length; i += 1) n += v[i] * v[i];
  n = Math.sqrt(n);
  const out = new Float32Array(v.length);
  if (n === 0) return out;
  for (let i = 0; i < v.length; i += 1) out[i] = v[i] / n;
  return out;
}

function blend(memory: Float32Array, observed: Float32Array, alpha: number): Float32Array {
  if (memory.length !== observed.length) return normalize(observed);
  const out = new Float32Array(memory.length);
  for (let i = 0; i < memory.length; i += 1) out[i] = memory[i] * (1 - alpha) + observed[i] * alpha;
  return normalize(out);
}

type Pair = { det: number; obj: number; cost: number };

/** 小さい順に1対1で決める(1コマの検出は十数件までなので貪欲法で足りる)。 */
function greedy(pairs: Pair[]): Pair[] {
  const chosen: Pair[] = [];
  const usedDet = new Set<number>();
  const usedObj = new Set<number>();
  for (const pair of [...pairs].sort((a, b) => a.cost - b.cost)) {
    if (usedDet.has(pair.det) || usedObj.has(pair.obj)) continue;
    usedDet.add(pair.det);
    usedObj.add(pair.obj);
    chosen.push(pair);
  }
  return chosen;
}

export function trackStep(input: {
  now: Date;
  detections: TrackDetection[];
  objects: TrackObjectState[];
  newId: () => string;
  nextSeq: () => number;
  /** このコマのカメラ */
  cameraId?: string;
  /** 変化の無いコマで前の結果を使い回したもの。位置と最後に見えた時刻だけ更新し、確定・新しい物・特徴の更新はしない */
  reused?: boolean;
  config?: Partial<TrackerConfig>;
}): TrackStepResult {
  const config = { ...DEFAULT_TRACKER_CONFIG, ...input.config };
  const now = input.now.getTime();
  const age = (o: TrackObjectState) => (now - o.lastSeenAt.getTime()) / 1000;
  const objects = input.objects.filter((o) => age(o) <= config.reidKeepSec);
  const detections = input.detections.map((d) => ({ ...d, embedding: normalize(d.embedding) }));
  const assignments: (string | undefined)[] = detections.map(() => undefined);
  const touched = new Map<string, TrackObjectState>();

  const apply = (detIndex: number, object: TrackObjectState) => {
    const det = detections[detIndex];
    const reused = input.reused === true;
    const hits = reused ? object.hits : object.hits + 1;
    const next: TrackObjectState = {
      ...object,
      lastBox: det.box,
      lastSeenAt: input.now,
      cameraId: input.cameraId ?? object.cameraId,
      embedding: reused ? object.embedding : blend(object.embedding, det.embedding, config.embeddingAlpha),
      hits,
      confirmed: object.confirmed || (!reused && hits >= config.minHits),
      state: 'active',
    };
    touched.set(object.id, next);
    assignments[detIndex] = object.id;
  };

  // 1. 直近に見えた物を位置で結ぶ
  const sameCamera = (o: TrackObjectState) => !input.cameraId || !o.cameraId || o.cameraId === input.cameraId;
  const active = objects.filter((o) => sameCamera(o) && age(o) <= config.activeKeepSec);
  const nearPairs: Pair[] = [];
  detections.forEach((det, di) => {
    active.forEach((obj, oi) => {
      const dist = boxDistance(det.box, obj.lastBox);
      if (dist > config.matchDist) return;
      const sim = cosine(det.embedding, obj.embedding);
      if (sim < config.matchMinSim) return;
      nearPairs.push({ det: di, obj: oi, cost: dist - 0.5 * (sim - 0.5) });
    });
  });
  for (const pair of greedy(nearPairs)) apply(pair.det, active[pair.obj]);

  // 1b. 運ばれて1コマで大きく動いた物: 見た目がはっきり近く、ほかの候補と紛れないときだけ結ぶ
  const movePairs: Pair[] = [];
  detections.forEach((det, di) => {
    if (assignments[di]) return;
    const sims = objects
      .filter((o) => o.confirmed || o.hits > 0)
      .map((o) => ({ o, sim: cosine(det.embedding, o.embedding) }))
      .sort((a, b) => b.sim - a.sim);
    const best = sims[0];
    if (!best || touched.has(best.o.id) || !active.includes(best.o)) return;
    const second = sims[1]?.sim ?? -1;
    if (best.sim < config.moveMinSim || best.sim - second < config.moveMinMargin) return;
    const dist = boxDistance(det.box, best.o.lastBox);
    if (dist > config.moveMatchDist) return;
    movePairs.push({ det: di, obj: active.indexOf(best.o), cost: dist - best.sim });
  });
  for (const pair of greedy(movePairs)) {
    if (assignments[pair.det] || touched.has(active[pair.obj].id)) continue;
    apply(pair.det, active[pair.obj]);
  }

  // 2. 残りは見失った物と照合する(確定した物だけ。未確定の物は再登場させない)
  const candidates = objects.filter((o) => o.confirmed && !touched.has(o.id));
  const reidPairs: Pair[] = [];
  detections.forEach((det, di) => {
    if (assignments[di]) return;
    const sims = candidates
      .map((o) => ({ o, sim: cosine(det.embedding, o.embedding), dist: boxDistance(det.box, o.lastBox) }))
      .sort((a, b) => b.sim - a.sim);
    if (!sims.length) return;
    const best = sims[0];
    const second = sims[1]?.sim ?? -1;
    const samePlace = sameCamera(best.o) && best.dist <= config.matchDist && best.sim >= config.samePlaceMinSim && age(best.o) <= config.samePlaceKeepSec;
    const farMatch = best.sim >= config.reidMinSim && best.sim - second >= config.reidMinMargin;
    if (samePlace || farMatch) {
      reidPairs.push({ det: di, obj: candidates.indexOf(best.o), cost: (samePlace ? 0 : 1) - best.sim });
    }
  });
  for (const pair of greedy(reidPairs)) {
    if (assignments[pair.det] || touched.has(candidates[pair.obj].id)) continue;
    apply(pair.det, candidates[pair.obj]);
  }

  // 3. それでも残った検出は新しい物(未確定)
  detections.forEach((det, di) => {
    if (assignments[di] || input.reused === true) return;
    const created: TrackObjectState = {
      id: input.newId(),
      seq: input.nextSeq(),
      lastBox: det.box,
      lastSeenAt: input.now,
      cameraId: input.cameraId,
      embedding: det.embedding,
      hits: 1,
      confirmed: config.minHits <= 1,
      state: 'active',
    };
    touched.set(created.id, created);
    assignments[di] = created.id;
  });

  // 4. 見えなくなった物: 確定した物は lost に、未確定の物は記録から外す
  const deletes: string[] = [];
  for (const object of input.objects) {
    if (touched.has(object.id) || !sameCamera(object) || input.reused === true) continue;
    if (!object.confirmed) {
      // 未確定の物は、続けて見えなかった時点で外す
      deletes.push(object.id);
    } else if (object.state === 'active' && age(object) > config.activeKeepSec) {
      touched.set(object.id, { ...object, state: 'lost' });
    }
  }

  // reused のとき、結べなかった検出の id は undefined のまま(新しい物は作らない)
  return { assignments: assignments as string[], upserts: [...touched.values()], deletes };
}
