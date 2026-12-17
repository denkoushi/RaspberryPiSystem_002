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

function oneEuro(minCutoff = 1.2, beta = 0.004, dCutoff = 1) {
  let value: number | null = null;
  let speed = 0;
  let last = 0;
  const alpha = (cutoff: number, dt: number) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
  return (next: number, now: number) => {
    if (value === null || now - last > 300) {
      value = next;
      speed = 0;
    } else {
      const dt = Math.max(now - last, 1) / 1000;
      speed += alpha(dCutoff, dt) * ((next - value) / dt - speed);
      value += alpha(minCutoff + beta * Math.abs(speed), dt) * (next - value);
    }
    last = now;
    return value;
  };
}

export function createSelfInspectionFingerGesture() {
  const filterX = oneEuro();
  const filterY = oneEuro();
  const trail: { at: number; x: number; y: number }[] = [];
  let position: { x: number; y: number } | null = null;
  let fistAt: number | null = null;
  let pinching = false;
  let needsRelease = false;
  let closingFist = false;
  let pinchAt = 0;
  // 1コマだけの見間違いで反応しないよう、同じ形が2コマ続いたときだけ切り替える。
  let fistFrames = 0;
  let palmFrames = 0;
  let pinchFrames = 0;
  let releaseFrames = 0;
  let pinchLow = 1;
  let previousNormal: [number, number, number] | null = null;
  let previousAt = 0;

  return (result: HandLandmarkerResult, now: number, open: boolean) => {
    const picked = pickHand(result);
    if (!picked) {
      fistFrames = palmFrames = pinchFrames = releaseFrames = 0;
      fistAt = null;
      previousNormal = null;
      trail.length = 0;
      needsRelease = true;
      return null;
    }
    const { hand, shape, ratio } = picked;
    const wrist = shape[0];
    const tip = hand[8];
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
      ? (Math.acos(Math.max(-1, Math.min(1, dot(normal, previousNormal)))) * 180 / Math.PI) / ((now - previousAt) / 1000)
      : 0;
    previousNormal = normal;
    previousAt = now;
    const imageRatio = distance2d(hand[4], hand[8]) / distance2d(hand[0], hand[9]);
    pinchFrames = ratio < 0.27 && imageRatio < 0.22 && turn < 300 ? pinchFrames + 1 : 0;
    if (pinchFrames === 1) pinchAt = now;
    pinchLow = pinching ? Math.min(pinchLow, ratio) : ratio;
    releaseFrames = ratio > 0.32 || ratio > pinchLow + 0.1 ? releaseFrames + 1 : 0;
    if (pinchFrames >= 2) pinching = true;
    else if (releaseFrames >= 2) {
      pinching = false;
      needsRelease = false;
    }

    // 印は手にそのままついて行き、止めるのはつまんでいる間だけにする。
    // 指を寄せる間に狙いがずれるので、つまみ始めは少し前(約120ms前)の位置で選ぶ。
    // 位置のならしは One Euro フィルタ: 止めると震えを抑え、速く動かすと遅れない。
    const rawX = clamp((1 - tip.x - 0.15) / 0.7, 0, 1) * window.innerWidth;
    const rawY = clamp((tip.y - 0.1) / 0.65, 0, 1) * window.innerHeight;
    const smooth = { x: filterX(rawX, now), y: filterY(rawY, now) };
    trail.push({ at: now, ...smooth });
    while (trail.length > 1 && now - trail[1].at >= 120) trail.shift();
    if (pinching && !wasPinching) {
      // 低fpsで直近120msに今のコマしかない場合は、その直前の位置を使う。
      const before = trail.find((p) => now - p.at <= 120 && p.at < now) ?? trail[0];
      position = { x: before.x, y: before.y };
    } else if (!pinching || !position) {
      position = smooth;
    }

    const { x, y } = position;
    const target = open ? document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-finger-value]') : null;
    return { x, y, target, pinching, pinchStart: pinching && !wasPinching && !needsRelease, pinchAt, openBoard, closeBoard };
  };
}
