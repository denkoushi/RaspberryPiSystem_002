import { clamp } from '../../lib/number-utils';

import type { HandLandmarkerResult, NormalizedLandmark } from '@mediapipe/tasks-vision';

type Point3 = { x: number; y: number; z?: number };

function distance(a: Point3, b: Point3) {
  return Math.hypot(a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0));
}

// 指の曲がりとつまみは、手の向きや傾きに左右されない立体の座標(worldLandmarks)で測る。
// 画面上の位置だけは映像の座標(landmarks)を使う。
function pickHand(result: HandLandmarkerResult) {
  let best: { hand: NormalizedLandmark[]; shape: Point3[]; ratio: number; size: number } | null = null;
  for (const [i, hand] of result.landmarks.entries()) {
    const shape: Point3[] = result.worldLandmarks?.[i]?.length === hand.length ? result.worldLandmarks[i] : hand;
    const size = distance(hand[0], hand[9]);
    if (size > (best?.size ?? 0)) {
      best = { hand, shape, ratio: distance(shape[4], shape[8]) / distance(shape[0], shape[9]), size };
    }
  }
  return best;
}

function distance2d(a: Point3, b: Point3) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function dot(a: [number, number, number], b: [number, number, number]) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

// 手首・人差し指の付け根・小指の付け根が作る面の向き(手のひらの向き)。
function palmNormal(shape: Point3[]): [number, number, number] {
  const a = [shape[5].x - shape[0].x, shape[5].y - shape[0].y, (shape[5].z ?? 0) - (shape[0].z ?? 0)];
  const b = [shape[17].x - shape[0].x, shape[17].y - shape[0].y, (shape[17].z ?? 0) - (shape[0].z ?? 0)];
  const n: [number, number, number] = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const length = Math.hypot(...n) || 1;
  return [n[0] / length, n[1] / length, n[2] / length];
}

const fingertips = [8, 12, 16, 20];

type Sample = { at: number; x: number; y: number };

// 約100msで150pxを越える移動は、狙いを定めず別の的へ移っている途中とみなす。
const MAX_AIM_SPEED = 1500;

function tooFastAt(point: Sample, before: Sample) {
  const dt = point.at - before.at;
  return dt > 0 && distance2d(point, before) * 1000 > MAX_AIM_SPEED * dt;
}

export function createSelfInspectionFingerGesture() {
  let previousBase: Point3 | null = null;
  const trail: Sample[] = [];
  let target: HTMLElement | null = null;
  let previousScope = '';
  let previousOpen = false;
  let position: { x: number; y: number } | null = null;
  let fistAt: number | null = null;
  let pinching = false;
  let needsRelease = false;
  let closingFist = false;
  let pinchAt = 0;
  let pinchFolded = false;
  // 1コマだけの見間違いで反応しないよう、同じ形が2コマ続いたときだけ切り替える。
  let fistFrames = 0;
  let palmFrames = 0;
  let pinchFrames = 0;
  let releaseFrames = 0;
  let pinchLow = 1;
  let previousNormal: [number, number, number] | null = null;
  let previousAt = 0;

  return (
    result: HandLandmarkerResult, now: number, open: boolean,
    resolveTarget?: (x: number, y: number, current: HTMLElement | null) => HTMLElement | null,
    scope = ''
  ) => {
    if (previousScope !== scope || previousOpen !== open) {
      trail.length = 0;
      target = null;
      fistAt = null;
      fistFrames = palmFrames = 0;
      previousScope = scope;
      previousOpen = open;
    }
    const picked = pickHand(result);
    if (!picked) {
      fistFrames = palmFrames = pinchFrames = releaseFrames = 0;
      fistAt = null;
      previousNormal = null;
      previousBase = null;
      trail.length = 0;
      target = null;
      needsRelease = true;
      return null;
    }
    const { hand, shape, ratio } = picked;
    const wrist = shape[0];
    let openBoard = false;
    // 指4本の「指先〜手首 / 第2関節〜手首」の平均で手の開き具合を見る。
    // Mac での実測(2026-12-17): グーは 0.6〜0.75、パーは 1.0〜1.4。1本ずつの条件だとパーを取りこぼした。
    const openness = fingertips.reduce((sum, i) => sum + distance(shape[i], wrist) / distance(shape[i - 2], wrist), 0) / 4;
    const folded = openness < 0.8;
    const spread = openness > 1.0;
    fistFrames = folded ? fistFrames + 1 : 0;
    palmFrames = spread ? palmFrames + 1 : 0;
    const closeBoard = open && fistFrames >= 2;
    if (!folded) closingFist = false;
    if (closeBoard) closingFist = true;
    if (open || closingFist) {
      fistAt = null;
    } else if (fistFrames >= 2) {
      fistAt = now;
    } else if (fistAt !== null && palmFrames >= 2) {
      openBoard = now - fistAt <= 1000;
      fistAt = null;
    }

    const wasPinching = pinching;
    // つまみの入り(Mac での実測 2026-12-17、ひねり10秒とつまみ10秒の記録で決めた):
    // - 立体の座標の比 0.27 未満(浅いつまみは 0.2〜0.25 どまり)
    // - 映像の上でも指先が近い(比 0.22 未満)。手首をひねると立体の比だけが下がるため
    // - 手のひらの向きが速く回っていない(300度/秒未満)。ひねりの途中を除くため
    // 親指の先と人差し指の第2関節の距離も試したが、つまみでも 0.5 前後まで開くことがあり、本物を落としたので使わない。
    // 握りかけかどうかは見ない(ほかの指を曲げてつまむ人がいる)。
    const normal = palmNormal(shape);
    const turn = previousNormal && now > previousAt
      ? (Math.acos(clamp(dot(normal, previousNormal), -1, 1)) * 180 / Math.PI) / ((now - previousAt) / 1000)
      : 0;
    previousNormal = normal;
    const dt = now - previousAt;
    previousAt = now;
    const imageRatio = distance2d(hand[4], hand[8]) / distance2d(hand[0], hand[9]);
    const close = ratio < 0.27 && imageRatio < 0.22;
    pinchFrames = close && turn < 300 ? pinchFrames + 1 : 0;
    if (pinchFrames === 1) {
      pinchAt = now;
      pinchFolded = folded;
    }
    pinchLow = pinching ? Math.min(pinchLow, ratio) : ratio;
    releaseFrames = ratio > 0.32 || ratio > pinchLow + 0.1 ? releaseFrames + 1 : 0;
    if (pinchFrames >= 2) pinching = true;
    else if (releaseFrames >= 2) {
      pinching = false;
      needsRelease = false;
    }

    // Pi4 の記録(rec1)ではつまむと指先は映像の 0.12〜0.26 動く。付け根の差分だけを使い、
    // 指が寄った最初のコマから離すまで固定する。離したときと手の再捕捉時は基準だけ置き直す。
    position ??= { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    const base = close || pinching ? null : hand[5];
    if (base && previousBase) {
      const length = distance2d(base, previousBase);
      // 手幅 0.33 ≒ 8cm。0.005(約1mm)を引き、低速は最大31px/cm。
      // 付け根の速さは中央値 0.19/秒、上位1割で 0.65/秒。0.2〜0.6/秒で加速し、速い横移動は約15cmで画面を渡る。
      if (length > 0.005) {
        const speed = length * 1000 / Math.max(dt, 50);
        const gain = 750 + (3300 - 750) * clamp((speed - 0.2) / 0.4, 0, 1);
        const scale = gain * (length - 0.005) / length;
        position.x += (previousBase.x - base.x) * scale;
        position.y += (base.y - previousBase.y) * scale;
      }
    }
    position.x = clamp(position.x, 0, window.innerWidth);
    position.y = clamp(position.y, 0, window.innerHeight);
    const { x, y } = position;
    if (!pinching && (base || !trail.length)) {
      if (!previousBase) trail.length = 0;
      target = resolveTarget?.(x, y, target) ?? null;
      // つまむ直前の速さを測る分だけ残す。固定中は的も更新しない。
      trail.push({ at: now, x, y });
      while (trail.length > 1 && now - trail[1].at >= 100) trail.shift();
    }
    previousBase = base;
    const pinchStart = pinching && !wasPinching && !needsRelease && trail.length > 0
      && !tooFastAt(trail[trail.length - 1], trail[0]);
    return { x, y, target, pinching, pinchStart, pinchAt, pinchFolded: pinchFolded || folded, openBoard, closeBoard };
  };
}
