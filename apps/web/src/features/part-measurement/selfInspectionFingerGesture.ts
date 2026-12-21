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

// rec1 の手幅 0.33 ≒ 8cm。約1mmの震えを引き、ブラウザ経路の低速は最大34px/cm(30fps経路は agentMovementGain)。
const DEAD_ZONE = 0.005;
const LOW_GAIN = 820;
const AIM_RADIUS = 48;
const MAX_APPROACH_MS = 400;
const MAX_MOVE_PX = 250;
// 約100msで150pxを越える移動は、狙いを定めず別の的へ移っている途中とみなす。
const MAX_AIM_SPEED = 1500;
const HOLD_MS = 190;
export const AGENT_PINCH_HOLD_MS = 80;
export const AGENT_RELEASE_HOLD_MS = 70;
export const AGENT_PINCH_MISS_TOLERANCE_MS = 120;
const STILL_ENTER_RADIUS = 0.0065;
const STILL_EXIT_RADIUS = 0.009;
const STILL_LOCK_MS = 110;
const STILL_WINDOW_SPEED = 0.015;
const TARGET_STILL_ENTER_RADIUS = 0.014;
const TARGET_STILL_EXIT_RADIUS = 0.022;
const TARGET_STILL_LOCK_MS = 85;
const TARGET_STILL_WINDOW_SPEED = 0.06;
const RECOVERY_MS = 80;
const GAP_MS = 250;
const SPEED_WINDOW_MS = 100;
const APPROACH_DELTA = 0.02;
const STABILIZER_MIN_CUTOFF = 0.5;
const STABILIZER_BETA = 4;
const STABILIZER_BETA2 = 1200;
const STABILIZER_KNEE = 0.08;
const STABILIZER_DERIVATIVE_CUTOFF = 5;
const STABILIZER_SPEED_WINDOW_MS = 115;

function alpha(hz: number, dt: number) {
  return 1 / (1 + 1000 / (2 * Math.PI * hz * dt));
}

function axisCutoff(axisSpeed: number) {
  return STABILIZER_MIN_CUTOFF + STABILIZER_BETA * axisSpeed
    + STABILIZER_BETA2 * Math.max(0, axisSpeed - STABILIZER_KNEE) ** 2;
}

// 映像幅を単位に座標は各軸の2段速度ローパスで平滑化し、ゲイン・低速判定の速度は
// 115ms窓の正味速度の2フレーム平均で生理的手振れ帯(6〜12Hz)の脈動と整流ドリフトを抑える。
// (静止ロック突入とつまみ確定前の静止判定 settled は既存境界を保つため motion[] の100ms窓を使う。)
function createAgentStabilizer() {
  let rawX = 0;
  let rawY = 0;
  let smoothX = 0;
  let smoothY = 0;
  let v1x = 0;
  let v1y = 0;
  let v2x = 0;
  let v2y = 0;
  let lastWinVx = 0;
  let lastWinVy = 0;
  let time = 0;
  let hasBase = false;
  let hasVelocity = false;
  let hasWindowVelocity = false;
  const samples: { at: number; x: number; y: number }[] = [];

  function clear() {
    hasBase = hasVelocity = hasWindowVelocity = false;
    v1x = v1y = v2x = v2y = lastWinVx = lastWinVy = time = 0;
    samples.length = 0;
  }

  function reset(point: Point3) {
    clear();
    rawX = smoothX = point.x;
    rawY = smoothY = point.y;
    hasBase = true;
    samples.push({ at: 0, x: point.x, y: point.y });
  }

  function step(point: Point3, dt: number) {
    if (!hasBase || !Number.isFinite(dt) || dt <= 0) {
      reset(point);
      return { dx: 0, dy: 0, speed: 0 };
    }
    const ivx = (point.x - rawX) * 1000 / dt;
    const ivy = (point.y - rawY) * 1000 / dt;
    if (!hasVelocity) {
      v1x = v2x = ivx;
      v1y = v2y = ivy;
      hasVelocity = true;
    } else {
      const ad = alpha(STABILIZER_DERIVATIVE_CUTOFF, dt);
      v1x += ad * (ivx - v1x);
      v1y += ad * (ivy - v1y);
      v2x += ad * (v1x - v2x);
      v2y += ad * (v1y - v2y);
    }
    const prevSmoothX = smoothX;
    const prevSmoothY = smoothY;
    smoothX += alpha(axisCutoff(Math.abs(v2x)), dt) * (point.x - smoothX);
    smoothY += alpha(axisCutoff(Math.abs(v2y)), dt) * (point.y - smoothY);
    rawX = point.x;
    rawY = point.y;
    time += dt;
    samples.push({ at: time, x: point.x, y: point.y });
    while (samples.length > 2 && time - samples[1].at >= STABILIZER_SPEED_WINDOW_MS) samples.shift();
    const oldest = samples[0];
    const span = time - oldest.at;
    const winVx = span > 0 ? (point.x - oldest.x) * 1000 / span : ivx;
    const winVy = span > 0 ? (point.y - oldest.y) * 1000 / span : ivy;
    const speed = Math.hypot(
      hasWindowVelocity ? (lastWinVx + winVx) / 2 : winVx,
      hasWindowVelocity ? (lastWinVy + winVy) / 2 : winVy
    );
    lastWinVx = winVx;
    lastWinVy = winVy;
    hasWindowVelocity = true;
    return { dx: smoothX - prevSmoothX, dy: smoothY - prevSmoothY, speed };
  }

  return { clear, reset, step };
}

// ブラウザは連続2コマ。エージェントは1コマの外れまで保留し、一致したコマでのみ確定。
class Hold {
  since: number | null = null;
  missed = false;

  reset() {
    this.since = null;
    this.missed = false;
  }

  update(matches: boolean, now: number, agent: boolean, holdMs = HOLD_MS) {
    if (!matches) {
      if (agent && this.since !== null && !this.missed) this.missed = true;
      else this.reset();
      return false;
    }
    this.missed = false;
    const held = this.since !== null && (!agent || now - this.since >= holdMs);
    this.since ??= now;
    return held;
  }
}

function movementGain(speed: number) {
  return LOW_GAIN * (1 + 1.5 * clamp((speed - 0.3) / 0.35, 0, 1));
}

// 30fps エージェント経路の画面サイズ連動ゲイン(rec1 実測の中央値 0.19/秒・上位1割 0.65/秒を基準)。
// 1920x1080 (4:3) では low=1152(静止・1px揺れ帯 <=0.10/秒)、medium=3264(0.25/秒で視野60%≒1958px)、
// high=3840(0.65/秒以上)。ボタン上では precision で最大40%減速(約691 ≒ 29px/cm)する。
function agentMovementGain(speed: number, screenScale: number) {
  const low = Math.max(LOW_GAIN, screenScale * 0.6);
  const medium = Math.max(LOW_GAIN * 1.9, screenScale * 1.7);
  const high = Math.max(LOW_GAIN * 2.5, screenScale * 2);
  if (speed <= 0.1) return low;
  if (speed <= 0.25) return low + (medium - low) * (speed - 0.1) / (0.25 - 0.1);
  return medium + (high - medium) * clamp((speed - 0.25) / (0.65 - 0.25), 0, 1);
}

function moveAgent(
  position: { x: number; y: number },
  { dx, dy, speed }: { dx: number; dy: number; speed: number },
  screenScale: number,
  precision = 1
) {
  // 1コマ欠落後の高速復帰で頭打ちにせず、誤検出ジャンプは画面基準幅の22%(1920pxで約422px)で止める。
  const agentMaxMovePx = Math.max(MAX_MOVE_PX, screenScale * 0.22);
  const length = Math.hypot(dx, dy);
  const gain = agentMovementGain(speed, screenScale) * precision;
  const scale = length ? Math.min(gain, agentMaxMovePx / length) : 0;
  position.x = clamp(position.x - dx * scale, 0, window.innerWidth);
  position.y = clamp(position.y + dy * scale, 0, window.innerHeight);
}

export function createSelfInspectionFingerGesture() {
  let previousBase: Point3 | null = null;
  let pinchBase: Point3 | null = null;
  let lastBase: Point3 | null = null;
  let tooFast = false;
  let intervalMs = 0;
  const trail: Sample[] = [];
  let approach: Sample | undefined;
  let approachingAt = 0;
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
  const fist = new Hold();
  const palm = new Hold();
  const pinch = new Hold();
  const release = new Hold();
  const stabilizer = createAgentStabilizer();
  const motion: { at: number; normal: ReturnType<typeof palmNormal>; base: Point3 }[] = [];
  let lastReceived: number | undefined;
  let missing = false;
  let misses = 0;
  let stillAnchor: Point3 | null = null;
  let stillSince = 0;
  let locked = false;
  let draggingPinch = false;
  let waitForOpen = false;
  let pinchLow = 1;
  let previousNormal: [number, number, number] | null = null;
  let previousAt = 0;

  const update = (
    result: HandLandmarkerResult & { heightOverWidth?: number; capturedAt?: number }, receivedAt: number, open: boolean,
    resolveTarget?: (x: number, y: number, current: HTMLElement | null, sticky?: boolean) => HTMLElement | null,
    scope = ''
  ) => {
    const agent = result.capturedAt !== undefined;
    const now = result.capturedAt ?? receivedAt;
    const fromAgent = lastReceived !== undefined;
    const gap = agent && lastReceived !== undefined &&
      (now - previousAt >= GAP_MS || now < previousAt || receivedAt - lastReceived >= GAP_MS);
    const recent = agent && lastReceived !== undefined && !gap &&
      now - previousAt <= RECOVERY_MS && receivedAt - lastReceived <= RECOVERY_MS;
    const scopeChanged = previousScope !== scope || previousOpen !== open;
    const activePinch = pinching || pinch.since !== null;
    const withinTolerance = agent && lastReceived !== undefined && !gap &&
      now - previousAt <= AGENT_PINCH_MISS_TOLERANCE_MS && receivedAt - lastReceived <= AGENT_PINCH_MISS_TOLERANCE_MS;
    const expired = missing && !(activePinch ? withinTolerance : recent);
    const pinchCanceled = activePinch && (agent || fromAgent) && (scopeChanged || gap || expired || !agent);
    if (pinchCanceled) {
      pinch.reset();
      release.reset();
      pinching = draggingPinch = false;
      pinchBase = previousBase = null;
      stabilizer.clear();
      approach = undefined;
      needsRelease = true;
      waitForOpen = agent;
    }
    if (scopeChanged) {
      if (pinching || pinch.since !== null) needsRelease = true;
      trail.length = 0;
      target = null;
      fistAt = null;
      fist.reset();
      palm.reset();
      previousScope = scope;
      previousOpen = open;
    }
    const picked = pickHand(result);
    if (scopeChanged || gap || expired || !agent) {
      locked = false;
      stillAnchor = null;
    }
    // つまみ中は最後の有効フレームからの経過時間と欠落数の両方を制限する。
    if (!picked && activePinch && !pinchCanceled && withinTolerance && misses < 3) {
      misses++;
      missing = true;
      return null;
    }
    misses = 0;
    const keepMotion = !picked && recent && !missing && previousBase !== null &&
      !scopeChanged && !pinching && pinch.since === null;

    missing = keepMotion;
    if (!keepMotion) lastReceived = agent ? receivedAt : undefined;
    if (!picked || gap || expired) {
      fist.reset();
      palm.reset();
      pinch.reset();
      release.reset();
      approach = undefined;
      if (agent || fromAgent || waitForOpen) {
        pinching = closingFist = false;
        if (!keepMotion) waitForOpen = agent || fromAgent;
      }
      fistAt = null;
      if (!keepMotion) {
        draggingPinch = locked = false;
        stillAnchor = null;
        motion.length = 0;
        previousNormal = null;
        previousBase = lastBase = pinchBase = null;
        stabilizer.clear();
        intervalMs = 0;
        target = null;
      }
      trail.length = 0;
      needsRelease = true;
      if (!picked) return null;
    }
    const { hand, shape, ratio } = picked;
    const wrist = shape[0];
    let openBoard = false;
    // 指4本の「指先〜手首 / 第2関節〜手首」の平均で手の開き具合を見る。
    // Mac での実測(2026-12-17): グーは 0.6〜0.75、パーは 1.0〜1.4。1本ずつの条件だとパーを取りこぼした。
    const openness = fingertips.reduce((sum, i) => sum + distance(shape[i], wrist) / distance(shape[i - 2], wrist), 0) / 4;
    const folded = openness < 0.8;
    const spread = openness > 1.0;
    if (!agent) waitForOpen = false;
    const heldFist = fist.update(!waitForOpen && folded, now, agent);
    const heldPalm = palm.update(spread, now, agent);
    const closeBoard = open && heldFist;
    if (fist.since === null) closingFist = false;
    if (closeBoard) closingFist = true;
    if (open || closingFist) {
      fistAt = null;
    } else if (heldFist) {
      fistAt = now;
    } else if (fistAt !== null && heldPalm) {
      openBoard = now - fistAt <= 1000;
      fistAt = null;
    }

    const wasPinching = pinching;
    // つまみの入り(Mac での実測 2026-12-17、ひねり10秒とつまみ10秒の記録で決めた):
    // - 立体の座標の比はエージェントで 0.30、ブラウザで 0.27 未満(浅いつまみは 0.2〜0.25 どまり)
    // - 映像の上でも指先が近い(エージェントで 0.26、ブラウザで 0.22 未満)。手首をひねると立体の比だけが下がるため
    // - 手のひらの向きが速く回っていない(300度/秒未満)。ひねりの途中を除くため
    // 親指の先と人差し指の第2関節の距離も試したが、つまみでも 0.5 前後まで開くことがあり、本物を落としたので使わない。
    // 握りかけかどうかは見ない(ほかの指を曲げてつまむ人がいる)。
    const normal = palmNormal(shape);
    const dt = now - previousAt;
    // エージェントでは100ms以上離れた直近のコマから並進と回転を測る。
    while (motion.length > 1 && now - motion[1].at >= SPEED_WINDOW_MS) motion.shift();
    const past = motion[0];
    const span = past ? now - past.at : 0;
    const reference = agent ? span >= SPEED_WINDOW_MS && past.normal : previousNormal;
    const turn = reference && dt > 0
      ? (Math.acos(clamp(dot(normal, reference), -1, 1)) * 180 / Math.PI) / ((agent ? span : dt) / 1000)
      : 0;
    previousNormal = normal;
    previousAt = now;
    // Pi4 は約190ms周期。結果が詰まっても直前までの平均より短い時間で加速させない。
    const speedDt = Math.max(dt, intervalMs, 50);
    if (lastBase && dt > 0) {
      const sample = clamp(dt, agent ? 1 : 50, 400);
      intervalMs = intervalMs ? (3 * intervalMs + sample) / 4 : sample;
    }
    // 映像の幅を単位にする。指の形の判定には元の座標を使う。
    const aspect = Number.isFinite(result.heightOverWidth) && result.heightOverWidth! > 0 ? result.heightOverWidth! : 3 / 4;
    const screenScale = Math.max(window.innerWidth, window.innerHeight / aspect);
    const base = { x: hand[5].x, y: hand[5].y * aspect };
    const windowSpeed = span >= SPEED_WINDOW_MS ? distance2d(base, past.base) * 1000 / span : 0;
    let index = motion.length - 1;
    while (index >= 0 && now - motion[index].at < 25) index--;
    const recentMove = motion[index];
    const moveSpeed = recentMove ? distance2d(base, recentMove.base) * 1000 / (now - recentMove.at) : windowSpeed;
    if (agent && motion.at(-1)?.at !== now) motion.push({ at: now, normal, base });
    position ??= { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    while (trail.length && now - trail[0].at > 500) trail.shift();
    const handLength = distance2d(hand[0], hand[9]);
    const imageRatio = distance2d(hand[4], hand[8]) / handLength;
    const close = agent ? ratio < 0.30 && imageRatio < 0.26 : ratio < 0.27 && imageRatio < 0.22;
    if (agent && pinch.since === null && !wasPinching) {
      // 指が寄り始めた区間の始点を記憶。短い足踏みで隣の的に乗り換えない(画面幅に合わせて戻し半径も拡張)。
      const aimRadius = Math.max(AIM_RADIUS, screenScale * 0.045);
      const last = trail.at(-1);
      if (!last || now - approachingAt >= SPEED_WINDOW_MS ||
          (approach && (now - approach.at > MAX_APPROACH_MS || distance2d(position, approach) > aimRadius)) ||
          ratio > last.ratio + APPROACH_DELTA || imageRatio > last.imageRatio + APPROACH_DELTA) {
        approach = undefined;
      }
      if (last && last.ratio - ratio >= APPROACH_DELTA && last.imageRatio - imageRatio >= APPROACH_DELTA) {
        approach ??= last;
        approachingAt = now;
      }
    }
    const entering = pinch.since === null && !wasPinching;
    const heldPinch = pinch.update(!waitForOpen && close && turn < 300, now, agent, AGENT_PINCH_HOLD_MS);
    if (entering && pinch.since !== null) {
      pinchAt = agent ? now - performance.timeOrigin : now;
      pinchFolded = folded;
      pinchBase = base;
      // 候補板を開いた直後の最初のコマでつまんだ場合も、固定位置で新しい的を拾う。
      if (scopeChanged || !lastBase) target = resolveTarget?.(position.x, position.y, null) ?? null;
      let aim = approach;
      if (!agent) {
        // ブラウザは従来どおり、指先が寄り続けた区間の小さなずれだけを戻す。
        let i = trail.length - 1;
        while (i > 0 && trail[i].ratio < trail[i - 1].ratio
          && (trail[i - 1].imageRatio - trail[i].imageRatio) * handLength > DEAD_ZONE) i--;
        aim = i < trail.length - 1 && distance2d(position, trail[i]) <= AIM_RADIUS ? trail[i] : undefined;
      }
      approach = undefined;
      if (aim) {
        position = { x: aim.x, y: aim.y };
        target = aim.target;
      }
    }
    pinchLow = pinching ? Math.min(pinchLow, ratio) : ratio;
    const opening = agent ? ratio > 0.36 || ratio > pinchLow + 0.12 : ratio > 0.32 || ratio > pinchLow + 0.1;
    const released = release.update(opening, now, agent, AGENT_RELEASE_HOLD_MS);
    if (heldPinch) pinching = true;
    else if (released && (!waitForOpen || heldPalm)) {
      pinching = false;
      needsRelease = false;
      waitForOpen = false;
    }

    let pinchStart = false;
    const pinchEnd = wasPinching && !pinching;
    const frozen = agent ? !pinching && pinch.since !== null : pinching || pinch.since !== null;
    let slow = !pinching && !frozen && (agent ? moveSpeed < 0.18 : !tooFast && !!target);
    if (pinching || frozen) {
      locked = false;
      stillAnchor = null;
    } else if (agent) {
      // 静止ロックの帯域判定は直前コマで保持中の target を使う。
      const enterRadius = target ? TARGET_STILL_ENTER_RADIUS : STILL_ENTER_RADIUS;
      const exitRadius = target ? TARGET_STILL_EXIT_RADIUS : STILL_EXIT_RADIUS;
      const lockMs = target ? TARGET_STILL_LOCK_MS : STILL_LOCK_MS;
      const maxSpeed = target ? TARGET_STILL_WINDOW_SPEED : STILL_WINDOW_SPEED;
      const drift = stillAnchor ? distance2d(base, stillAnchor) : 0;
      if (locked && stillAnchor && drift > exitRadius) {
        // ロック境界から外へ出た分だけフィルタに渡す。
        const fraction = exitRadius / drift;
        previousBase = {
          x: stillAnchor.x + (base.x - stillAnchor.x) * fraction,
          y: stillAnchor.y + (base.y - stillAnchor.y) * fraction
        };
        stabilizer.reset(previousBase);
        stillAnchor = null;
        locked = false;
      }
      if (!locked) {
        if (!stillAnchor || drift > enterRadius) {
          stillAnchor = base;
          stillSince = now;
        } else if (now - stillSince >= lockMs) {
          const path = motion.reduce((sum, sample, i) =>
            sum + (i ? distance2d(sample.base, motion[i - 1].base) : 0), 0);
          const stillSpeed = span >= SPEED_WINDOW_MS ? windowSpeed : moveSpeed;
          locked = stillSpeed <= maxSpeed || Boolean(past && path > 0 && distance2d(base, past.base) < path * 0.5);
        }
      }
    }
    if (!frozen && !pinching) {
      // 単発の誤判定では基準を捨てず、確定したつまみを離したときだけ置き直す。
      if (wasPinching) {
        previousBase = null;
        stabilizer.clear();
        trail.length = 0;
      } else if (pinchBase) {
        previousBase = pinchBase;
        const last = trail[trail.length - 1];
        if (last) {
          position = { x: last.x, y: last.y };
          target = last.target;
        }
      }
      const rebase = !previousBase || !!pinchBase;
      pinchBase = null;
      tooFast = false;
      const length = previousBase ? distance2d(base, previousBase) : 0;
      if (agent) {
        if (rebase || locked) {
          stabilizer.reset(base);
          if (locked) slow = true;
        } else {
          const stabilized = stabilizer.step(base, dt);
          const precision = target ? 1 - 0.4 * Math.max(0, 1 - stabilized.speed / 0.25) ** 2 : 1;
          moveAgent(position, stabilized, screenScale, precision);
          slow = stabilized.speed < 0.18;
        }
        previousBase = base;
      } else if (previousBase && length > DEAD_ZONE) {
        // rec1 の中央値0.19/秒では加速せず、上位1割の0.65/秒で2.5倍。誤検出も1回250pxまで。
        const speed = length * 1000 / speedDt;
        const gain = movementGain(speed);
        const pixels = gain * (length - DEAD_ZONE);
        tooFast = pixels * 1000 > MAX_AIM_SPEED * speedDt;
        const scale = Math.min(pixels, MAX_MOVE_PX) / length;
        position.x += (previousBase.x - base.x) * scale;
        position.y += (base.y - previousBase.y) * scale;
      }
      if (!previousBase || length > DEAD_ZONE) previousBase = base;
      position.x = clamp(position.x, 0, window.innerWidth);
      position.y = clamp(position.y, 0, window.innerHeight);
      target = resolveTarget?.(position.x, position.y, target, slow || locked) ?? null;
      if (!agent) slow = !tooFast && !!target;
      if (agent) trail.length = 0;
      trail.push({ at: now, ...position, target, imageRatio, ratio });
    } else {
      // 印を固定している間も付け根を見る。物理的な手のずれ(約1.5cm=LOW_GAIN基準)は解像度によらず同じ幅で無効化。
      if (!agent && pinchBase && distance2d(base, pinchBase) * LOW_GAIN >= AIM_RADIUS) needsRelease = true;
      // 画面上の移動速度が MAX_AIM_SPEED (1500px/s) 以上なら、狙い途中とみなして静止を待つ。
      const aimSpeed = span >= SPEED_WINDOW_MS ? windowSpeed : moveSpeed;
      const settled = agent ? aimSpeed * agentMovementGain(aimSpeed, screenScale) < MAX_AIM_SPEED
        : !tooFast || (lastBase && distance2d(base, lastBase) <= DEAD_ZONE);
      if (heldPinch && !needsRelease && settled) {
        pinchStart = true;
        needsRelease = true;
      }
    }
    if (agent && pinching) {
      if (pinchStart) draggingPinch = true;
      if (pinchStart || !draggingPinch) stabilizer.reset(base);
      else moveAgent(position, stabilizer.step(base, dt), screenScale);
      previousBase = base;
    }
    if (pinchEnd) draggingPinch = false;
    lastBase = base;
    return {
      pinchProgress: pinching ? 1 : agent && pinch.since !== null ? clamp((now - pinch.since) / AGENT_PINCH_HOLD_MS, 0, 1) : 0,
      ...position, locked, slow, pinchEnd, pinchCanceled, frozen, intervalMs: intervalMs || (agent ? 33 : 190), target, pinching, pinchStart, pinchAt,
      pinchFolded: pinchFolded || folded, openBoard, closeBoard
    };
  };
  return Object.assign(update, { keepingMotion: () => missing, keepingPinch: () => misses > 0 });
}
