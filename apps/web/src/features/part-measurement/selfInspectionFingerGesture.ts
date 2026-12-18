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

type Sample = { at: number; ratio: number; x: number; y: number; target: HTMLElement | null };

// 約100msで150pxを越える移動は、狙いを定めず別の的へ移っている途中とみなす。
const MAX_AIM_SPEED = 1500;

function tooFastAt(trail: readonly Sample[], index: number) {
  const point = trail[index];
  let before = index;
  while (before > 0 && point.at - trail[before].at < 100) before--;
  const dt = point.at - trail[before].at;
  return dt > 0 && distance2d(point, trail[before]) * 1000 > MAX_AIM_SPEED * dt;
}

export function pinchOrigin(trail: readonly Sample[]) {
  const last = trail.length - 1;
  let start = Math.max(0, last - 1);
  let fastApproach = false;
  for (let i = last - 1; i >= 0; i--) {
    const prev = trail[i];
    // 寄せる間のずれ(実測の見込みで 12〜36px)は戻し、それより大きい移動は別の的へ移ったとみなして打ち切る。
    // 的が変わったかでは打ち切らない(ずれて隣の的に乗ったときこそ元の的へ戻したいため)。
    if (distance2d(prev, trail[last]) > 48) {
      start = i + 1;
      // 既に指を寄せていた場合、印を戻さなくても寄せる直前の速い移動は除く。
      if (prev.ratio > trail[start].ratio) fastApproach = tooFastAt(trail, i);
      break;
    }
    if (trail[last].at - prev.at > 500 || trail[i + 1].ratio > prev.ratio + 0.02) break;
    // 揺れはまたいで探す。寄せる前の横ばいでは、下がり始める直前の的を使う。
    if (prev.ratio > trail[i + 1].ratio) start = i;
  }
  return { origin: trail[start], tooFast: fastApproach || tooFastAt(trail, start) };
}

export function createSelfInspectionFingerGesture() {
  const filterX = oneEuro();
  const filterY = oneEuro();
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
      trail.length = 0;
      target = null;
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
      ? (Math.acos(clamp(dot(normal, previousNormal), -1, 1)) * 180 / Math.PI) / ((now - previousAt) / 1000)
      : 0;
    previousNormal = normal;
    previousAt = now;
    const imageRatio = distance2d(hand[4], hand[8]) / distance2d(hand[0], hand[9]);
    pinchFrames = ratio < 0.27 && imageRatio < 0.22 && turn < 300 ? pinchFrames + 1 : 0;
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

    // 印は手にそのままついて行き、止めるのはつまんでいる間だけにする。
    // 位置のならしは One Euro フィルタ: 止めると震えを抑え、速く動かすと遅れない。
    const rawX = clamp((1 - tip.x - 0.15) / 0.7, 0, 1) * window.innerWidth;
    const rawY = clamp((tip.y - 0.1) / 0.65, 0, 1) * window.innerHeight;
    const smooth = { x: filterX(rawX, now), y: filterY(rawY, now) };
    let pinchStart = pinching && !wasPinching && !needsRelease;
    if (!pinching || !wasPinching) {
      if (wasPinching) trail.length = 0;
      if (!pinching) target = resolveTarget?.(smooth.x, smooth.y, target) ?? null;
      trail.push({ at: now, ratio, ...smooth, target });
      // 寄せ始めの探索500msと、その直前の速度を測る分を残す。
      while (trail.length > 1 && now - trail[1].at > 600) trail.shift();
      position = smooth;
      if (pinching) {
        const { origin, tooFast } = pinchOrigin(trail);
        position = origin;
        target = origin === trail[trail.length - 1] ? resolveTarget?.(origin.x, origin.y, target) ?? null : origin.target;
        if (tooFast) pinchStart = false;
      }
    }

    const { x, y } = position ?? smooth;
    return { x, y, target, pinching, pinchStart, pinchAt, pinchFolded: pinchFolded || folded, openBoard, closeBoard };
  };
}
