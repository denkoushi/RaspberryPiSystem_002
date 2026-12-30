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
export const AGENT_PINCH_MISS_TOLERANCE_MS = 150;
const AGENT_RELEASE_RATIO = 0.36;
const SHORT_PINCH_MAX_MS = 150;
const SHORT_PINCH_MIN_DOT = Math.cos(10 * Math.PI / 180);
const STILL_ENTER_RADIUS = 0.0065;
const STILL_EXIT_RADIUS = 0.009;
const STILL_LOCK_MS = 110;
const STILL_WINDOW_SPEED = 0.015;
const TARGET_STILL_ENTER_RADIUS = 0.008;
const TARGET_STILL_EXIT_RADIUS = 0.012;
// つまんだ位置からここまでは倍率を一定にする。震えで倍率が変わると、止めていてもずれてドラッグに化けるため。
const PRESS_STEADY_RADIUS = 0.02;
const TARGET_STILL_LOCK_MS = 85;
const TARGET_STILL_WINDOW_SPEED = 0.06;
export const RECOVERY_MS = 150;
const GAP_MS = 250;
const SPEED_WINDOW_MS = 100;
const STABILIZER_SPEED_WINDOW_MS = 115;
const APPROACH_DELTA = 0.02;

function alpha(hz: number, dt: number) {
  return 1 / (1 + 1000 / (2 * Math.PI * hz * dt));
}

// 実機の手の記録(320px幅・約19コマ/秒)で決めた値。下限1Hzは静止時の震え、速さの項は動かし始めの遅れを抑える。
function axisCutoff(axisSpeed: number) {
  return 1 + 6 * axisSpeed + 150 * Math.max(0, axisSpeed - 0.05) ** 2;
}

// 倍率に使う速さは窓の両端から求める。震えに合わせて倍率が変わると、横へ動かす間に縦へずれていくため。
function createAgentStabilizer() {
  let raw: Point3 | null = null;
  let smoothX = 0;
  let smoothY = 0;
  let outX = 0;
  let outY = 0;
  let vx = 0;
  let vy = 0;
  let hasVelocity = false;
  let time = 0;
  let samples: { at: number; x: number; y: number }[] = [];

  function reset(point: Point3) {
    raw = point;
    smoothX = outX = point.x;
    smoothY = outY = point.y;
    hasVelocity = false;
    time = 0;
    samples = [{ at: 0, x: point.x, y: point.y }];
  }

  function step(point: Point3, dt: number) {
    if (!raw || !Number.isFinite(dt) || dt <= 0) {
      reset(point);
      return { dx: 0, dy: 0, speed: 0 };
    }
    const ad = hasVelocity ? alpha(2, dt) : 1;
    vx += ad * ((point.x - raw.x) * 1000 / dt - vx);
    vy += ad * ((point.y - raw.y) * 1000 / dt - vy);
    hasVelocity = true;
    raw = point;
    time += dt;
    samples.push({ at: time, x: point.x, y: point.y });
    while (samples.length > 2 && time - samples[1].at >= STABILIZER_SPEED_WINDOW_MS) samples.shift();
    const speed = Math.hypot(point.x - samples[0].x, point.y - samples[0].y) * 1000 / (time - samples[0].at);
    // 横へ動かす間の縦の震えを通さないよう、軸ごとに速さを見て追従を強める。
    smoothX += alpha(axisCutoff(Math.abs(vx)), dt) * (point.x - smoothX);
    smoothY += alpha(axisCutoff(Math.abs(vy)), dt) * (point.y - smoothY);

    // 平滑点から映像幅の0.1%だけ遊びを残し、超えた分だけ追従する。
    const distance = Math.hypot(smoothX - outX, smoothY - outY);
    const fraction = distance > 0.001 ? 1 - 0.001 / distance : 0;
    const dx = (smoothX - outX) * fraction;
    const dy = (smoothY - outY) * fraction;
    outX += dx;
    outY += dy;
    return { dx, dy, speed };
  }

  return { clear() { raw = null; }, reset, step };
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

function smoothstep(value: number) {
  const x = clamp(value, 0, 1);
  return x * x * (3 - 2 * x);
}

function agentMovementGain(speed: number, screenScale: number) {
  const low = Math.max(LOW_GAIN, screenScale) * 0.35;
  const medium = Math.max(LOW_GAIN * 1.9, screenScale * 1.7);
  const high = Math.max(LOW_GAIN * 2.5, screenScale * 2);
  if (speed <= 0.25) return low + (medium - low) * smoothstep((speed - 0.05) / 0.2);
  return medium + (high - medium) * smoothstep((speed - 0.25) / 0.4);
}

function moveAgent(
  position: { x: number; y: number },
  { dx, dy, speed }: { dx: number; dy: number; speed: number },
  screenScale: number
) {
  // 1コマ欠落後の高速復帰で頭打ちにせず、誤検出ジャンプは画面基準幅の22%(1920pxで約422px)で止める。
  const agentMaxMovePx = Math.max(MAX_MOVE_PX, screenScale * 0.22);
  const length = Math.hypot(dx, dy);
  const gain = agentMovementGain(speed, screenScale);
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
  let pressBase: Point3 | null = null;
  let waitForOpen = false;
  let pinchLow = 1;
  let closeRun: { since: number; frames: number; normal: ReturnType<typeof palmNormal> } | null = null;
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
    if (!picked || scopeChanged || gap || expired || !agent) closeRun = null;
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
    if (agent) {
      const palm = [0, 5, 9, 13, 17];
      base.x = palm.reduce((sum, i) => sum + hand[i].x, 0) / palm.length;
      base.y = palm.reduce((sum, i) => sum + hand[i].y, 0) * aspect / palm.length;
    }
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
    const imageClose = imageRatio < (agent ? 0.26 : 0.22);
    const close = ratio < (agent ? 0.30 : 0.27) && imageClose;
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
    const canPinch = !waitForOpen && turn < 300;
    const matches = canPinch && close;
    // ボタンに枠が付く位置で2コマ以上閉じたら、80ms以降の1コマだけ立体の比を離しの境界まで許す。
    // 立体の比が開始条件を満たす時間は80ms未満でもよい。ひねりや握りかけにはこの補足を使わない。
    const confirm = agent && canPinch && !open && target?.tagName === 'BUTTON' && !wasPinching && !needsRelease &&
      !folded && !pinchFolded && closeRun !== null && closeRun.frames >= 2 &&
      now - closeRun.since >= AGENT_PINCH_HOLD_MS && now - closeRun.since <= SHORT_PINCH_MAX_MS &&
      recent && dt > 0 && imageClose && ratio < AGENT_RELEASE_RATIO && dot(normal, closeRun.normal) >= SHORT_PINCH_MIN_DOT;
    if (agent && matches && dt > 0 && !wasPinching) {
      closeRun ??= { since: now, frames: 0, normal };
      closeRun.frames++;
    } else closeRun = null;
    const heldPinch = pinch.update(matches, now, agent, AGENT_PINCH_HOLD_MS) || confirm;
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
      // 速く動く間は近くの的を探していないので、押す位置で探し直す。
      if (agent && !target) target = resolveTarget?.(position.x, position.y, null) ?? null;
    }
    pinchLow = pinching ? Math.min(pinchLow, ratio) : ratio;
    const opening = agent ? ratio > AGENT_RELEASE_RATIO || ratio > pinchLow + 0.12 : ratio > 0.32 || ratio > pinchLow + 0.1;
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
        if (rebase) {
          stabilizer.reset(base);
        } else {
          const stabilized = stabilizer.step(base, dt);
          moveAgent(position, locked ? { ...stabilized, speed: 0 } : stabilized, screenScale);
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
      if (pinchStart) {
        draggingPinch = true;
        pressBase = base;
      }
      if (pinchStart || !draggingPinch) stabilizer.reset(base);
      else {
        const stabilized = stabilizer.step(base, dt);
        if (pressBase && distance2d(base, pressBase) > PRESS_STEADY_RADIUS) pressBase = null;
        moveAgent(position, pressBase ? { ...stabilized, speed: 0 } : stabilized, screenScale);
      }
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
