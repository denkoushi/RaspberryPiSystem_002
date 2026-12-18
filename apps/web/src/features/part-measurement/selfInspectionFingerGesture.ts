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

type Sample = { at: number; x: number; y: number; ratio: number; imageRatio: number; target: HTMLElement | null };

// rec1 の手幅 0.33 ≒ 8cm。約1mmの震えを引き、低速は最大34px/cm。
const DEAD_ZONE = 0.005;
const LOW_GAIN = 820;
const AIM_RADIUS = 48;
// 約100msで150pxを越える移動は、狙いを定めず別の的へ移っている途中とみなす。
const MAX_AIM_SPEED = 1500;

export function createSelfInspectionFingerGesture() {
  let previousBase: Point3 | null = null;
  let pinchBase: Point3 | null = null;
  let lastBase: Point3 | null = null;
  let tooFast = false;
  let intervalMs = 0;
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
    result: HandLandmarkerResult & { heightOverWidth?: number }, now: number, open: boolean,
    resolveTarget?: (x: number, y: number, current: HTMLElement | null) => HTMLElement | null,
    scope = ''
  ) => {
    const scopeChanged = previousScope !== scope || previousOpen !== open;
    if (scopeChanged) {
      if (pinching || pinchFrames) needsRelease = true;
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
      previousBase = lastBase = pinchBase = null;
      intervalMs = 0;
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
    const dt = now - previousAt;
    const turn = previousNormal && dt > 0
      ? (Math.acos(clamp(dot(normal, previousNormal), -1, 1)) * 180 / Math.PI) / (dt / 1000)
      : 0;
    previousNormal = normal;
    previousAt = now;
    // Pi4 は約190ms周期。結果が詰まっても直前までの平均より短い時間で加速させない。
    const speedDt = Math.max(dt, intervalMs, 50);
    if (lastBase && dt > 0) {
      const sample = clamp(dt, 50, 400);
      intervalMs = intervalMs ? (3 * intervalMs + sample) / 4 : sample;
    }
    // 映像の幅を単位にする。指の形の判定には元の座標を使う。
    const base = { x: hand[5].x, y: hand[5].y * (result.heightOverWidth ?? 3 / 4) };
    position ??= { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    while (trail.length && now - trail[0].at > 500) trail.shift();
    const handLength = distance2d(hand[0], hand[9]);
    const imageRatio = distance2d(hand[4], hand[8]) / handLength;
    const close = ratio < 0.27 && imageRatio < 0.22;
    pinchFrames = close && turn < 300 ? pinchFrames + 1 : 0;
    if (pinchFrames === 1 && !wasPinching) {
      pinchAt = now;
      pinchFolded = folded;
      pinchBase = base;
      // 候補板を開いた直後の最初のコマでつまんだ場合も、固定位置で新しい的を拾う。
      if (scopeChanged || !lastBase) target = resolveTarget?.(position.x, position.y, null) ?? null;
      // 立体・映像の両方で指先が寄り続けた区間の始点まで、小さなずれだけを的ごと戻す。
      let i = trail.length - 1;
      while (i > 0 && trail[i].ratio < trail[i - 1].ratio
        && (trail[i - 1].imageRatio - trail[i].imageRatio) * handLength > DEAD_ZONE) i--;
      const aim = trail[i];
      if (i < trail.length - 1 && distance2d(position, aim) <= AIM_RADIUS) {
        position = { x: aim.x, y: aim.y };
        target = aim.target;
      }
    }
    pinchLow = pinching ? Math.min(pinchLow, ratio) : ratio;
    releaseFrames = ratio > 0.32 || ratio > pinchLow + 0.1 ? releaseFrames + 1 : 0;
    if (pinchFrames >= 2) pinching = true;
    else if (releaseFrames >= 2) {
      pinching = false;
      needsRelease = false;
    }

    let pinchStart = false;
    const frozen = pinching || pinchFrames > 0;
    if (!frozen) {
      // 単発の誤判定では基準を捨てず、確定したつまみを離したときだけ置き直す。
      if (wasPinching) {
        previousBase = null;
        trail.length = 0;
      } else if (pinchBase) {
        previousBase = pinchBase;
        const last = trail[trail.length - 1];
        if (last) {
          position = { x: last.x, y: last.y };
          target = last.target;
        }
      }
      pinchBase = null;
      tooFast = false;
      const length = previousBase ? distance2d(base, previousBase) : 0;
      if (previousBase && length > DEAD_ZONE) {
        // rec1 の中央値0.19/秒では加速せず、上位1割の0.65/秒で2.5倍。誤検出も1回250pxまで。
        const speed = length * 1000 / speedDt;
        const gain = LOW_GAIN * (1 + 1.5 * clamp((speed - 0.3) / 0.35, 0, 1));
        const pixels = gain * (length - DEAD_ZONE);
        tooFast = pixels * 1000 > MAX_AIM_SPEED * speedDt;
        const scale = Math.min(pixels, 250) / length;
        position.x += (previousBase.x - base.x) * scale;
        position.y += (base.y - previousBase.y) * scale;
      }
      if (!previousBase || length > DEAD_ZONE) previousBase = base;
      position.x = clamp(position.x, 0, window.innerWidth);
      position.y = clamp(position.y, 0, window.innerHeight);
      target = resolveTarget?.(position.x, position.y, target) ?? null;
      trail.push({ at: now, ...position, target, imageRatio, ratio });
    } else {
      // 印を固定している間も付け根を見る。速い移動後は静止を待ち、大きくずれたら離すまで無効。
      if (pinchBase && distance2d(base, pinchBase) * LOW_GAIN >= AIM_RADIUS) needsRelease = true;
      const settled = !tooFast || (lastBase && distance2d(base, lastBase) <= DEAD_ZONE);
      if (pinchFrames >= 2 && !needsRelease && settled) {
        pinchStart = true;
        needsRelease = true;
      }
    }
    lastBase = base;
    return {
      ...position, frozen, intervalMs: intervalMs || 190, target, pinching, pinchStart, pinchAt,
      pinchFolded: pinchFolded || folded, openBoard, closeBoard
    };
  };
}
