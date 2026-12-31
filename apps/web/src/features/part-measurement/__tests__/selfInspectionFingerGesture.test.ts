import { expect, it, vi } from 'vitest';

import {
  AGENT_PINCH_HOLD_MS, AGENT_PINCH_MISS_TOLERANCE_MS, AGENT_RELEASE_HOLD_MS, createSelfInspectionFingerGesture
} from '../selfInspectionFingerGesture';

import { handLandmarks } from './handLandmarksFixture';

import type { HandLandmarkerResult } from '@mediapipe/tasks-vision';

function pose(folded: number[], categoryName = 'Left'): HandLandmarkerResult {
  const joints: Record<number, { x?: number; y: number }> = { 5: { x: 0.4, y: 0.65 }, 17: { x: 0.6, y: 0.65 }, 9: { y: 0.65 } };
  for (const tip of [8, 12, 16, 20]) {
    joints[tip - 2] = { y: 0.6 };
    joints[tip] = { y: folded.includes(tip) ? 0.7 : 0.4 };
  }
  const hand = handLandmarks({ x: 0.5, y: 0.8, z: 0, visibility: 1 }, joints);
  const handedness = [[{ categoryName, displayName: '', index: 0, score: 1 }]];
  return { landmarks: [hand], worldLandmarks: [], handedness, handednesses: handedness };
}

const fist = pose([8, 12, 16, 20]);
const palm = pose([]);
const pinch = pose([]);
pinch.landmarks[0][4] = { ...pinch.landmarks[0][8] };
// つまむと親指の先は人差し指の第2関節の近くに来る。
pinch.landmarks[0][6] = { ...pinch.landmarks[0][6], y: 0.45 };

// 同じ形が2コマ続いたときだけ切り替わるので、2コマ続けて与えて最後の結果を返す。
function twice(gesture: ReturnType<typeof createSelfInspectionFingerGesture>, result: HandLandmarkerResult, now: number, open: boolean) {
  gesture(result, now, open);
  return gesture(result, now, open);
}

it('opens once at 1000 ms and ignores a palm or fist alone', () => {
  const gesture = createSelfInspectionFingerGesture();
  expect(twice(gesture, palm, 0, false)?.openBoard).toBe(false);
  expect(twice(gesture, fist, 100, false)?.openBoard).toBe(false);
  expect(twice(gesture, palm, 1100, false)?.openBoard).toBe(true);
  expect(twice(gesture, palm, 1150, false)?.openBoard).toBe(false);
});

it('does not open when the fist lasts only one frame', () => {
  const gesture = createSelfInspectionFingerGesture();
  gesture(fist, 0, false);
  expect(twice(gesture, palm, 100, false)?.openBoard).toBe(false);
});

it('does not commit when the pinch lasts only one frame', () => {
  const gesture = createSelfInspectionFingerGesture();
  expect(gesture(pinch, 0, false)?.pinchStart).toBe(false);
  expect(gesture(palm, 50, false)?.pinchStart).toBe(false);
  expect(twice(gesture, pinch, 100, false)?.pinchStart).toBe(true);
});

it('rejects a palm after 1001 ms and accepts a fist with the back of the hand to the camera', () => {
  const gesture = createSelfInspectionFingerGesture();
  twice(gesture, fist, 0, false);
  expect(twice(gesture, palm, 1001, false)?.openBoard).toBe(false);
  expect(twice(gesture, pose([8, 12, 16, 20], 'Right'), 1100, false)).not.toBeNull();
  expect(twice(gesture, palm, 1200, false)?.openBoard).toBe(true);
});

// グーとパーは指4本の開き具合の平均で見る(1本だけ伸び切らなくてもパーと数える)。
it.each([8, 12, 16, 20])('needs a real fist but accepts a palm with finger %i still bent', (tip) => {
  const gesture = createSelfInspectionFingerGesture();
  twice(gesture, pose([8, 12, 16, 20].filter((i) => i !== tip)), 0, false);
  expect(twice(gesture, palm, 100, false)?.openBoard).toBe(false);
  twice(gesture, fist, 200, false);
  expect(twice(gesture, pose([tip]), 300, false)?.openBoard).toBe(true);
});

it('closes on two fists and does not reopen when the same fist spreads', () => {
  const gesture = createSelfInspectionFingerGesture();
  const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn() });
  try {
    expect(gesture(fist, 0, true)?.closeBoard).toBe(false);
    expect(gesture(fist, 200, true)?.closeBoard).toBe(true);
    gesture(fist, 400, false);
    expect(twice(gesture, palm, 600, false)?.openBoard).toBe(false);
  } finally {
    if (original) Object.defineProperty(document, 'elementFromPoint', original);
    else Reflect.deleteProperty(document, 'elementFromPoint');
  }
});

it('uses consecutive samples and the previous aim at 5 fps', () => {
  const gesture = createSelfInspectionFingerGesture();
  gesture(fist, 0, false);
  gesture(fist, 200, false);
  expect(gesture(palm, 400, false)?.openBoard).toBe(false);
  expect(gesture(palm, 600, false)?.openBoard).toBe(true);
  const aim = gesture(pinch, 800, false)!;
  expect(aim.pinchStart).toBe(false);
  const moved = pose([]);
  moved.landmarks[0][4].x = moved.landmarks[0][8].x = 0.49;
  moved.landmarks[0][4].y = moved.landmarks[0][8].y;
  expect(gesture(moved, 1000, false)).toMatchObject({ pinchStart: true, x: aim.x, pinchAt: 800 });
  expect(gesture(palm, 1200, false)?.pinching).toBe(true);
  expect(gesture(palm, 1400, false)?.pinching).toBe(false);
});

it('requires a release after losing even the first frame of a pinch', () => {
  const gesture = createSelfInspectionFingerGesture();
  gesture(pinch, 0, false);
  gesture({ ...palm, landmarks: [] }, 100, false);
  expect(twice(gesture, pinch, 900, false)?.pinchStart).toBe(false);
  twice(gesture, palm, 1100, false);
  expect(twice(gesture, pinch, 1300, false)?.pinchStart).toBe(true);
});

function moved(hand: HandLandmarkerResult, dx: number, dy = 0) {
  const frame = structuredClone(hand);
  for (const point of frame.landmarks[0]) {
    point.x += dx;
    point.y += dy;
  }
  return frame;
}

// 手のひらを dx だけ動かし、親指の先を人差し指の先から gap だけ離して寄せ始めた形。
function approachingPalm(dx: number, gap: number) {
  const frame = moved(palm, dx);
  const hand = frame.landmarks[0];
  hand[4] = { ...hand[8], x: hand[8].x + gap };
  return frame;
}

it('starts at the center, ignores fingertip movement and small shakes, and mirrors only x', () => {
  const gesture = createSelfInspectionFingerGesture();
  const x = window.innerWidth / 2;
  const y = window.innerHeight / 2;
  expect(gesture(palm, 0, false)).toMatchObject({ x, y });
  const shake = moved(palm, 0.003, 0.002);
  shake.landmarks[0][8].y += 0.2;
  expect(gesture(shake, 190, false)).toMatchObject({ x, y });
  const aim = gesture(moved(palm, 0.009, 0.008), 380, false)!;
  expect(aim.x).toBeLessThan(x);
  expect(aim.y).toBeGreaterThan(y);
  expect(Math.hypot(aim.x - x, aim.y - y)).toBeLessThan(40 * Math.hypot(0.006, 0.006) * 8 / 0.33);
});

it('accelerates fast strokes, stops at the edges and resumes from the last position after losing the hand', () => {
  const gesture = createSelfInspectionFingerGesture();
  gesture(palm, 0, false);
  const corner = { x: 0, y: window.innerHeight };
  for (let i = 1; i <= 3; i++) gesture(moved(palm, 0.2 * i, 0.2 * i), 190 * i, false);
  expect(gesture(moved(palm, 0.8, 0.8), 760, false)).toMatchObject(corner);
  expect(gesture({ ...palm, landmarks: [] }, 950, false)).toBeNull();
  expect(gesture(moved(palm, -0.3), 1140, false)).toMatchObject(corner);
  const slow = gesture(moved(palm, -0.33), 1330, false)!;
  const fast = gesture(moved(palm, -0.45), 1520, false)!;
  expect(slow.x).toBeGreaterThan(0);
  expect(fast.x - slow.x).toBeGreaterThan(slow.x);
  for (let i = 1; i <= 5; i++) gesture(moved(palm, -0.45 - 0.2 * i, -0.2 * i), 1520 + 190 * i, false);
  expect(gesture(moved(palm, -1.65, -1.2), 2660, false)).toMatchObject({ x: window.innerWidth, y: 0 });
});

it.each([0.078, 0.079])('checks the 1500 px/s limit just before the first close frame (dx %f)', (dx) => {
  const gesture = createSelfInspectionFingerGesture();
  const start = gesture(palm, 0, false)!;
  const aim = gesture(moved(palm, dx), 100, false)!;
  const allowed = dx === 0.078;
  expect(start.x - aim.x <= 150).toBe(allowed);
  gesture(moved(pinch, dx), 200, false);
  expect(gesture(moved(pinch, dx + 0.01), 300, false)?.pinchStart).toBe(allowed);
});

it('keeps the previous button from the first close frame and rebases after release', () => {
  const gesture = createSelfInspectionFingerGesture();
  const initial = document.createElement('button');
  const other = document.createElement('button');
  const { x, y } = gesture(palm, 0, false, () => initial)!;
  for (const at of [190, 380, 570]) {
    const hit = gesture(moved(pinch, at / 20000, 0.02), at, false, () => other);
    expect(hit).toMatchObject({ x, y, target: initial, pinchStart: at === 380 });
  }
  expect(gesture(palm, 760, false)).toMatchObject({ x, y, pinching: true });
  expect(gesture(moved(palm, -0.2), 950, false)).toMatchObject({ x, y, pinching: false });
  expect(gesture(moved(palm, -0.22), 1140, false)!.x).toBeGreaterThan(x);
});

it('resolves the new board target when the first frame after opening is a pinch', () => {
  const gesture = createSelfInspectionFingerGesture();
  const tile = document.createElement('button');
  const { x, y } = gesture(palm, 0, false, () => document.createElement('button'))!;
  expect(gesture(pinch, 190, true, () => tile)).toMatchObject({ x, y, target: tile, pinchStart: false });
  expect(gesture(pinch, 380, true)).toMatchObject({ target: tile, pinchStart: true });
});

it('drops the previous target when the scope changes between close frames', () => {
  const gesture = createSelfInspectionFingerGesture();
  const button = document.createElement('button');
  gesture(pinch, 0, false, () => button);
  expect(gesture(pinch, 190, false, () => button, 'next')).toMatchObject({ target: null, pinchStart: false });
});

it('accumulates slow 190 ms steps inside the dead zone without accumulating tremor', () => {
  const gesture = createSelfInspectionFingerGesture();
  const { x } = gesture(palm, 0, false)!;
  for (const [i, dx] of [0.003, -0.003, 0.003].entries()) {
    expect(gesture(moved(palm, dx), (i + 1) * 190, false)!.x).toBe(x);
  }
  const first = gesture(moved(palm, 0.006), 760, false)!.x;
  expect(first).toBeLessThan(x);
  expect(gesture(moved(palm, 0.009), 950, false)!.x).toBe(first);
  expect(gesture(moved(palm, 0.012), 1140, false)!.x).toBeLessThan(first);
});

it('keeps median speed precise, limits acceleration and caps even a diagonal jump', () => {
  function step(dx: number, dy = 0) {
    const gesture = createSelfInspectionFingerGesture();
    const start = gesture(palm, 0, false)!;
    const end = gesture(moved(palm, dx, dy), 190, false)!;
    return Math.hypot(start.x - end.x, start.y - end.y);
  }
  const low = step(0.02) / 0.015;
  expect(step(0.04) / 0.035).toBeCloseTo(low);
  expect(step(0.124) / 0.119).toBeCloseTo(2.5 * low);
  expect(step(0.4, -0.5)).toBeCloseTo(250);
});

it.each([240, 180])('matches dead zone, movement and acceleration on both axes at 320x%i', (height) => {
  const heightOverWidth = height === 240 ? undefined : height / 320;
  for (const pixels of [1.5, 8, 30]) {
    const horizontal = createSelfInspectionFingerGesture();
    const vertical = createSelfInspectionFingerGesture();
    const { x } = horizontal(palm, 0, false)!;
    const { y } = vertical({ ...palm, heightOverWidth }, 0, false)!;
    const dx = x - horizontal(moved(palm, pixels / 320), 190, false)!.x;
    const dy = vertical({ ...moved(palm, 0, pixels / height), heightOverWidth }, 190, false)!.y - y;
    expect(dy).toBeCloseTo(dx);
    if (pixels === 1.5) expect(dx).toBe(0);
  }
});

it('resumes immediately after a single close and keeps moving through a rejected turn', () => {
  const gesture = createSelfInspectionFingerGesture();
  const { x } = gesture(palm, 0, false)!;
  expect(gesture(moved(pinch, 0.02), 190, false)!.x).toBe(x);
  const resumed = gesture(moved(palm, 0.04), 380, false)!.x;
  expect(resumed).toBeCloseTo(x - 0.015 * 820);
  const turned = moved(pinch, 0.06);
  turned.landmarks[0][17].x -= 0.4; // 面の向きを反転させる
  expect(gesture(turned, 570, false)!.x).toBeLessThan(resumed);
});

it('restores the aim and target before closing only for a short, small drift', () => {
  const original = document.createElement('button');
  const adjacent = document.createElement('button');
  for (const dx of [0.04, 0.08]) {
    const gesture = createSelfInspectionFingerGesture();
    const start = gesture(palm, 0, false, () => original)!;
    const drift = gesture(approachingPalm(dx, 0.06), 190, false, () => adjacent)!;
    expect(drift.x).toBeLessThan(start.x);
    expect(drift.target).toBe(adjacent);
    const { x, target } = dx === 0.04 ? start : drift;
    for (const at of [380, 570]) {
      expect(gesture(moved(pinch, dx), at, false)).toMatchObject({ x, target, pinchStart: at === 570 });
    }
  }
});

it('allows one delayed press after a fast stroke once the held base stops', () => {
  const gesture = createSelfInspectionFingerGesture();
  gesture(palm, 0, false);
  gesture(moved(palm, 0.18), 190, false);
  gesture(moved(pinch, 0.18), 380, false);
  expect(gesture(moved(pinch, 0.2), 570, false)?.pinchStart).toBe(false);
  expect(gesture(moved(pinch, 0.201), 760, false)).toMatchObject({ pinchStart: true, pinchAt: 380 });
  expect(gesture(moved(pinch, 0.201), 950, false)?.pinchStart).toBe(false);
});

it('cancels a large displacement during the pinch even if the base returns and stops', () => {
  const gesture = createSelfInspectionFingerGesture();
  const button = document.createElement('button');
  gesture(palm, 0, false, () => button);
  gesture(pinch, 190, false);
  expect(gesture(moved(pinch, 0.06), 380, false)).toMatchObject({ pinching: true, pinchStart: false });
  for (const at of [570, 760, 950]) expect(gesture(pinch, at, false)?.pinchStart).toBe(false);
  gesture(palm, 1140, false);
  gesture(palm, 1330, false);
  gesture(pinch, 1520, false);
  expect(gesture(pinch, 1710, false)?.pinchStart).toBe(true);
});

it('uses the smoothed 190 ms interval as a floor when results arrive in a burst', () => {
  function step(dt: number) {
    const gesture = createSelfInspectionFingerGesture();
    gesture(palm, 0, false);
    gesture(palm, 190, false);
    gesture(palm, 380, false);
    return gesture(moved(palm, 0.09), 380 + dt, false)!.x;
  }
  expect(step(10)).toBeCloseTo(step(190));
  expect(step(300)).toBeGreaterThan(step(190));
});

// 中央の左 boundary px より左が b、それ以外が a。撮影時刻を付けて同じ受信時刻で判定し(同時に届いても撮影間隔で判定する)、
// 33ms おきの手のひら7コマで a を指していることを確かめてから返す。
function agentButtons(boundary: number) {
  const gesture = createSelfInspectionFingerGesture();
  const a = document.createElement('button');
  const b = document.createElement('button');
  const resolve = (x: number) => x < window.innerWidth / 2 - boundary ? b : a;
  const frame = (hand: HandLandmarkerResult, capturedAt: number) => gesture({ ...hand, capturedAt }, 500, false, resolve)!;
  for (let i = 0; i <= 6; i++) expect(frame(palm, i * 33).target).toBe(a);
  return { a, b, frame };
}

it.each([true, false])('keeps the agent target at the onset of finger approach (moved before pinch: %s)', (intentional) => {
  const { a, b, frame } = agentButtons(3);
  const aim = frame(moved(palm, intentional ? 0.033 : 0), 231);
  expect(aim.target).toBe(intentional ? b : a);
  expect(frame(approachingPalm(0.033, 0.07), 264).target).toBe(b);
  for (let i = 0; i <= 7; i++) {
    const hit = frame(moved(i === 3 ? palm : pinch, 0.033), 297 + i * 33);
    expect(hit).toMatchObject({ x: aim.x, target: aim.target, pinchStart: i === 4 });
  }
  for (let i = 0; i <= 6; i++) {
    expect(frame(i === 2 ? pinch : palm, 561 + i * 33).pinching).toBe(i < 3);
  }
});

it('selects the destination when the fingers keep approaching while moving between buttons', () => {
  const { b, frame } = agentButtons(40);
  for (let i = 1; i <= 14; i++) frame(approachingPalm(i * 0.009, 0.15 - i * 0.007), (6 + i) * 33);
  const closed = moved(pinch, 14 * 0.009);
  for (let i = 21; i < 24; i++) frame(closed, i * 33);
  expect(frame(closed, 24 * 33)).toMatchObject({ target: b, pinchStart: true });
});

it('tolerates an isolated wrong fist or palm frame in a 190 ms agent hold', () => {
  const gesture = createSelfInspectionFingerGesture();
  const frame = (hand: HandLandmarkerResult, capturedAt: number) => gesture({ ...hand, capturedAt }, 0, false)!;
  for (let i = 0; i <= 6; i++) frame(i === 3 ? palm : fist, i * 33);
  for (let i = 0; i <= 6; i++) {
    expect(frame(i === 3 ? fist : palm, 231 + i * 33).openBoard).toBe(i === 6);
  }
});

it.each(['capture', 'delivery'])('requires an open hand after an agent %s gap of 250 ms', (gap) => {
  const gesture = createSelfInspectionFingerGesture();
  function frame(hand: HandLandmarkerResult, at: number) {
    const pause = at >= 66 ? 217 : 0;
    const capturedAt = at + (gap === 'capture' ? pause : 0);
    return gesture({ ...hand, capturedAt }, at + (gap === 'delivery' ? pause : 0), true)!;
  }
  for (let i = 0; i <= 9; i++) expect(frame(pinch, i * 33).pinchStart).toBe(false);
  for (let i = 10; i <= 16; i++) expect(frame(fist, i * 33).closeBoard).toBe(false);
  for (let i = 17; i <= 23; i++) frame(palm, i * 33);
  for (let i = 24; i <= 30; i++) expect(frame(pinch, i * 33).pinchStart).toBe(i === 27);
});

it('separates agent press and release times', () => {
  const { frame } = agentButtons(20);
  expect(frame(pinch, 230).pinchProgress).toBe(0);
  expect(frame(pinch, 230 + AGENT_PINCH_HOLD_MS / 2).pinchProgress).toBe(0.5);
  expect(frame(pinch, 230 + AGENT_PINCH_HOLD_MS - 1).pinchStart).toBe(false);
  expect(frame(pinch, 230 + AGENT_PINCH_HOLD_MS)).toMatchObject({ pinchProgress: 1, pinchStart: true });
  expect(frame(palm, 400).pinching).toBe(true);
  expect(frame(palm, 400 + AGENT_RELEASE_HOLD_MS - 1).pinching).toBe(true);
  expect(frame(palm, 400 + AGENT_RELEASE_HOLD_MS)).toMatchObject({ pinching: false, pinchProgress: 0 });
});

it.each([[33, 66], [74, 150], [74, 151], [33, 55, 77]])('keeps only movement through one short miss starting at %i', (...times) => {
  const { frame } = agentButtons(20);
  const start = frame(palm, 230);
  const end = times.pop()!;
  for (const t of times) expect(frame({ ...palm, landmarks: [] }, 230 + t)).toBeNull();
  const next = frame(moved(palm, 0.026), 230 + end);
  if (end === 66 || end === 150) expect(next.x).toBeLessThan(start.x);
  else expect(next.x).toBe(start.x);
  for (let i = 1; i <= 7; i++) expect(frame(pinch, 230 + end + 33 * i).pinchStart).toBe(false);
});

it('accelerates the first stroke with the same gain over a target', () => {
  function shift(dx: number, target: HTMLElement | null) {
    const gesture = createSelfInspectionFingerGesture();
    const start = gesture({ ...palm, capturedAt: 0 }, 0, false, () => target)!;
    return start.x - gesture({ ...moved(palm, dx), capturedAt: 33 }, 33, false)!.x;
  }
  const tile = document.createElement('div');
  expect(shift(0.03, null)).toBeGreaterThan(30);
  expect(shift(0.03, tile)).toBe(shift(0.03, null));
  expect(shift(0.003, tile)).toBe(shift(0.003, null));
});

it.each([[1024, 768], [1920, 1080]] as const)(
  'keeps alternating one-pixel camera jitter below 0.01 pixels after settling (%dx%d)',
  (width, height) => {
    onScreen(width, height, () => {
      const gesture = createSelfInspectionFingerGesture();
      const xs = Array.from({ length: 90 }, (_, i) =>
        gesture({ ...moved(palm, (i % 2) / 320), capturedAt: 33 * i }, 33 * i, false)!.x);
      expect(Math.max(...xs.slice(30)) - Math.min(...xs.slice(30))).toBeLessThan(0.01);
    });
  }
);

it('preserves the current target for hysteresis across one missed agent frame', () => {
  const gesture = createSelfInspectionFingerGesture();
  const tile = document.createElement('div');
  const seen: Array<HTMLElement | null> = [];
  const resolve = (_x: number, _y: number, current: HTMLElement | null) => {
    seen.push(current);
    return tile;
  };
  gesture({ ...palm, capturedAt: 0 }, 0, false, resolve);
  expect(gesture({ ...palm, landmarks: [], capturedAt: 33 }, 33, false, resolve)).toBeNull();
  gesture({ ...moved(palm, 0.005), capturedAt: 66 }, 66, false, resolve);
  expect(seen).toEqual([null, tile]);
});

it('evaluates settled state over a target', () => {
  // 0.015/33ms は Full HD のゲインで 1500px/s を超える。
  onScreen(1920, 1080, () => {
    const gesture = createSelfInspectionFingerGesture();
    const tile = document.createElement('div');
    const step = (hand: HandLandmarkerResult, at: number) => gesture({ ...hand, capturedAt: at }, at, false, () => tile)!;
    for (let i = 0; i <= 4; i++) step(moved(palm, i * 0.015), i * 33);
    for (let i = 5; i <= 9; i++) {
      expect(step(moved(pinch, i * 0.015), i * 33).pinchStart).toBe(false);
    }
  });
});

function onScreen<T>(innerWidth: number, innerHeight: number, run: () => T) {
  const original = { innerWidth: window.innerWidth, innerHeight: window.innerHeight };
  try {
    Object.assign(window, { innerWidth, innerHeight });
    return run();
  } finally {
    Object.assign(window, original);
  }
}

it.each(['x', 'y'] as const)('crosses the full HD screen on %s within the central 60% camera view at 0.25 widths/s', (axis) => {
  onScreen(1920, 1080, () => {
    const gesture = createSelfInspectionFingerGesture();
    // 速度約 0.25/秒で、hand[5] をカメラ視野 0.2〜0.8 の範囲内だけで動かす。
    const steps = axis === 'x' ? 72 : 54;
    let at = 0;
    function frame(offset: number) {
      const hand = axis === 'x' ? moved(palm, 0.4 - offset) : moved(palm, 0, offset - 0.45);
      expect(hand.landmarks[0][5][axis]).toBeGreaterThanOrEqual(0.2 - 1e-9);
      expect(hand.landmarks[0][5][axis]).toBeLessThanOrEqual(0.8 + 1e-9);
      at += 33;
      return gesture({ ...hand, capturedAt: at, heightOverWidth: 3 / 4 }, at, false)![axis];
    }
    // 先に始点の端へ寄せ、折り返しの1ストロークを測る。
    for (let i = steps; i >= 0; i--) frame(0.6 * i / steps);
    expect(Math.round(frame(0))).toBe(0);
    for (let i = 1; i <= steps; i++) frame(0.6 * i / steps);
    expect(Math.round(frame(0.6))).toBe(axis === 'x' ? 1920 : 1080);
  });
});

function agentShift(speed: number, target: HTMLElement | null = null) {
  const gesture = createSelfInspectionFingerGesture();
  const xs = Array.from({ length: 11 }, (_, i) =>
    gesture({ ...moved(palm, speed * i * 0.033), capturedAt: i * 33 }, i * 33, false, () => target)!.x);
  return xs[0] - xs[10];
}

it('moves equally for a small one-way adjustment with and without a locked button', () => {
  onScreen(1920, 1080, () => {
    const shift = (target: HTMLElement | null) => {
      const gesture = createSelfInspectionFingerGesture();
      const step = (at: number, dx: number) =>
        gesture({ ...moved(palm, dx), capturedAt: at }, at, false, () => target)!;
      for (const at of [0, 50, 100]) step(at, 0);
      const start = step(150, 0);
      expect(start.locked).toBe(true);
      for (let at = 200; at < 500; at += 50) step(at, 0.004);
      const end = step(500, 0.004);
      expect(end.locked).toBe(true);
      return start.x - end.x;
    };
    const button = document.createElement('button');
    expect(shift(null)).toBeGreaterThanOrEqual(1);
    expect(shift(button)).toBe(shift(null));
    expect(agentShift(0.25, button)).toBe(agentShift(0.25));
  });
});

it('moves farther on a larger screen at normal speed', () => {
  expect(onScreen(1920, 1080, () => agentShift(0.25))).toBeGreaterThan(onScreen(1024, 768, () => agentShift(0.25)));
});

it('allows a pinch after slowing down on full HD while blocking mid-stroke pinches', () => {
  onScreen(1920, 1080, () => {
    const gesture = createSelfInspectionFingerGesture();
    const step = (hand: HandLandmarkerResult, at: number) => gesture({ ...hand, capturedAt: at }, at, false)!;
    // 0.25/秒の通常移動直後に静止してつまめば確定する。
    for (let i = 0; i <= 4; i++) step(moved(palm, i * 0.008), i * 33);
    for (let i = 5; i < 8; i++) step(moved(pinch, 4 * 0.008), i * 33);
    expect(step(moved(pinch, 4 * 0.008), 8 * 33).pinchStart).toBe(true);
    // 0.5/秒以上の速い移動中は静止を待つため、直後のつまみは発火しない。
    const fast = createSelfInspectionFingerGesture();
    const fastStep = (hand: HandLandmarkerResult, at: number) => fast({ ...hand, capturedAt: at }, at, false)!;
    for (let i = 0; i <= 4; i++) fastStep(moved(palm, i * 0.017), i * 33);
    for (let i = 5; i <= 9; i++) {
      expect(fastStep(moved(pinch, i * 0.017), i * 33).pinchStart).toBe(false);
    }
  });
});

it.each([0, 1])('keeps movement finite on a %d pixel screen and handles non-finite aspect', (size) => {
  onScreen(size, size, () => {
    expect(Number.isFinite(agentShift(0.25))).toBe(true);
    const gesture = createSelfInspectionFingerGesture();
    const hit = gesture({ ...palm, capturedAt: 0, heightOverWidth: Number.POSITIVE_INFINITY }, 0, false)!;
    expect(Number.isFinite(hit.x) && Number.isFinite(hit.y)).toBe(true);
  });
});

it('unlocks continuously at the edge of the still area and preserves one-way fine motion', () => {
  const { frame } = agentButtons(10);
  const still = frame(moved(palm, 0.0119), 231);
  expect(still.locked).toBe(true);
  const resumed = frame(moved(palm, 0.0121), 264);
  expect(resumed.locked).toBe(false);
  expect(still.x - resumed.x).toBeGreaterThan(0);
  const free = createSelfInspectionFingerGesture();
  for (let i = 0; i <= 6; i++) free({ ...palm, capturedAt: i * 33 }, 500, false);
  free({ ...moved(palm, 0.0119), capturedAt: 231 }, 500, false);
  expect(Math.abs(resumed.x - free({ ...moved(palm, 0.0121), capturedAt: 264 }, 500, false)!.x)).toBeLessThan(1);
  const gesture = createSelfInspectionFingerGesture();
  for (let i = 0; i <= 10; i++) {
    expect(gesture({ ...moved(palm, 0.02 * i * 0.033), capturedAt: i * 33 }, i * 33, false)?.locked).toBe(false);
  }
});

it('enforces the still-lock duration, speed ceiling, and oscillation ratio boundaries', () => {
  const timed = createSelfInspectionFingerGesture();
  expect(timed({ ...palm, capturedAt: 0 }, 0, false)?.locked).toBe(false);
  expect(timed({ ...palm, capturedAt: 109 }, 109, false)?.locked).toBe(false);
  expect(timed({ ...palm, capturedAt: 110 }, 110, false)?.locked).toBe(true);

  for (const [speed, expected] of [[0.014, true], [0.016, false]] as const) {
    const gesture = createSelfInspectionFingerGesture();
    for (const at of [0, 40, 80]) gesture({ ...moved(palm, speed * at / 1000), capturedAt: at }, at, false);
    expect(gesture({ ...moved(palm, speed * 0.12), capturedAt: 120 }, 120, false)?.locked).toBe(expected);
  }

  for (const [steps, expected] of [
    [[[0, 0], [40, 0.004], [80, 0], [120, 0.002]], true],
    [[[0, 0], [40, 0.0025], [80, 0.0015], [120, 0.002]], false]
  ] as const) {
    const gesture = createSelfInspectionFingerGesture();
    let last;
    for (const [at, dx] of steps) last = gesture({ ...moved(palm, dx), capturedAt: at }, at, false);
    expect(last?.locked).toBe(expected);
  }
});

it.each([1, 2, 3])('survives %i misses during candidate, press and drag, then ends exactly once', (count) => {
  const gesture = createSelfInspectionFingerGesture();
  const step = (hand: HandLandmarkerResult, capturedAt: number) => gesture({ ...hand, capturedAt }, capturedAt, false)!;
  function miss(at: number) {
    for (let i = 1; i <= count; i++) {
      expect(step({ ...palm, landmarks: [] }, at + i * 30)).toBeNull();
      expect(gesture.keepingMotion()).toBe(true);
    }
  }
  const anchor = step(pinch, 0);
  expect(anchor.frozen).toBe(true);
  miss(0);
  const t = AGENT_PINCH_MISS_TOLERANCE_MS;
  expect(step(pinch, t)).toMatchObject({ pinchStart: true, frozen: false, x: anchor.x });
  miss(t);
  const drag = step(moved(pinch, 0.08), 2 * t);
  expect(drag.x).toBeLessThan(anchor.x);
  miss(2 * t);
  expect(step(moved(pinch, 0.15), 3 * t).x).toBeLessThan(drag.x);
  step(moved(palm, 0.15), 3 * t + 40);
  expect(step(palm, 3 * t + 40 + AGENT_RELEASE_HOLD_MS).pinchEnd).toBe(true);
  expect(step(palm, 3 * t + 140).pinchEnd).toBe(false);
});

it.each(['gap', 'scope', 'expired'])('cancels a held agent pinch on %s without a normal release', (reason) => {
  const gesture = createSelfInspectionFingerGesture();
  const step = (at: number, scope = '') => gesture({ ...pinch, capturedAt: at }, at, false, undefined, scope);
  step(0);
  expect(step(80)?.pinchStart).toBe(true);
  if (reason === 'expired') gesture({ ...pinch, landmarks: [], capturedAt: 110 }, 110, false);
  expect(step(reason === 'gap' ? 330 : reason === 'expired' ? 231 : 110, reason === 'scope' ? 'next' : ''))
    .toMatchObject({ pinchCanceled: true, pinchEnd: false, pinching: false });
});

it('locks an oscillating button aim at 85ms but rejects a fast one-way approach', () => {
  const button = document.createElement('button');
  const gesture = createSelfInspectionFingerGesture();
  const step = (at: number, dx: number) =>
    gesture({ ...moved(palm, dx), capturedAt: at }, at, false, () => button)!;
  step(0, 0);
  step(30, 0.007);
  expect(step(60, -0.007).locked).toBe(false);
  const held = step(85, 0.007);
  expect(held.locked).toBe(true);
  expect(step(118, -0.011)).toMatchObject({ locked: true, y: held.y });
  const fast = createSelfInspectionFingerGesture();
  fast({ ...palm, capturedAt: 0 }, 0, false, () => button);
  expect(fast({ ...moved(palm, 0.012), capturedAt: 85 }, 85, false, () => button)?.locked).toBe(false);
});

it('uses agent speed and the current browser hit for slow attraction', () => {
  for (const speed of [0.179, 0.181]) {
    const gesture = createSelfInspectionFingerGesture();
    gesture({ ...palm, capturedAt: 0 }, 0, false);
    expect(gesture({ ...moved(palm, speed * 0.033), capturedAt: 33 }, 33, false)?.slow).toBe(speed < 0.18);
  }
  const browser = createSelfInspectionFingerGesture();
  const button = document.createElement('button');
  expect(browser(palm, 0, false, () => null)?.slow).toBe(false);
  expect(browser(palm, 190, false, () => button)?.slow).toBe(true);
  expect(browser(moved(palm, 0.3), 380, false, () => button)?.slow).toBe(false);
});

function agentTrace(drag: boolean, count: number, offset: (seconds: number) => [number, number]) {
  const gesture = createSelfInspectionFingerGesture();
  if (drag) {
    for (let i = -4; i < 0; i++) {
      const at = (i + 4) * 1000 / 30;
      const hit = gesture({ ...pinch, capturedAt: at }, at, false)!;
      if (i === -1) expect(hit.pinchStart).toBe(true);
    }
  }
  return Array.from({ length: count }, (_, i) => {
    const [dx, dy] = offset(i / 30);
    const at = (i + 4) * 1000 / 30;
    // 通常時はスコープを切り替え、静止ロックに頼らず補正だけを測る。
    const frame = moved(drag ? pinch : palm, dx, dy / 0.75);
    return gesture({ ...frame, capturedAt: at }, at, false, undefined, drag ? '' : String(i))!;
  });
}

it.each([
  [false, 0.005, 8, 3], [false, 0.008, 7, 5],
  [true, 0.005, 8, 3], [true, 0.008, 7, 5]
] as const)('damps unlocked tremor (drag=%s, amplitude=%f, Hz=%i)', (drag, amplitude, hz, limit) => {
  onScreen(1920, 1080, () => {
    const steady = agentTrace(drag, 151, (t) => [amplitude * Math.sin(2 * Math.PI * hz * t), 0]).slice(60);
    expect(steady.every((hit) => !hit.locked && hit.pinching === drag)).toBe(true);
    const xs = steady.map((hit) => hit.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(limit);
    const half = Math.floor(xs.length / 2);
    const mean = (values: number[]) => values.reduce((sum, x) => sum + x, 0) / values.length;
    expect(Math.abs(mean(xs.slice(half)) - mean(xs.slice(0, half)))).toBeLessThan(0.5);
  });
});

it.each([[false, 0.08, 0.004, 8, 3], [true, 0.15, 0.006, 7, 8]] as const)(
  'suppresses lateral tremor during horizontal movement (drag=%s)', (drag, speed, amplitude, hz, limit) => {
    onScreen(1920, 1080, () => {
      const hits = agentTrace(drag, 60, (t) => {
        const jitter = amplitude * Math.sin(2 * Math.PI * hz * t);
        return [speed * t + jitter, jitter];
      }).slice(15);
      const ys = hits.map((hit) => hit.y);
      expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(limit);
      expect(hits[0].x - hits.at(-1)!.x).toBeGreaterThan(100);
      if (!drag) expect(hits.every((hit) => hit.slow)).toBe(true);
    });
  }
);

it('keeps steady-state lag bounded during slow aiming and avoids jumping on scope unlock', () => {
  onScreen(1920, 1080, () => {
    const hits = agentTrace(false, 61, (t) => [0.08 * t, 0]);
    const idealX = 960 - 0.08 * (60 / 30) * (1920 * (0.35 + 1.35 * 0.15 ** 2 * (3 - 2 * 0.15)));
    expect(Math.abs(hits[60].x - idealX)).toBeLessThan(20);

    const button = document.createElement('button');
    const gesture = createSelfInspectionFingerGesture();
    const step = (at: number, dx: number, scope: string) =>
      gesture({ ...moved(palm, dx), capturedAt: at }, at, false, () => button, scope)!;
    const start = step(0, 0, 'a');
    expect(step(85, 0, 'a').locked).toBe(true);
    const moving = step(118, 0.011, 'a');
    expect(moving.locked).toBe(true);
    expect(moving.x).toBeLessThan(start.x);
    const unlocked = step(151, 0.011, 'b');
    expect(unlocked.locked).toBe(false);
    expect(unlocked.x).toBeLessThan(moving.x);
    expect(moving.x - unlocked.x).toBeLessThan(start.x - moving.x);
  });
});

it.each([0.25, 0.65])('settles within one pixel 250 ms after stopping at %f/s', (speed) => {
  onScreen(1920, 1080, () => {
    const hits = agentTrace(false, 71, (t) => [speed * Math.min(t, 10 / 30), 0]);
    expect(hits[10].x).toBeGreaterThan(0);
    expect(hits[10].x).toBeLessThan(900);
    expect(Math.abs(hits[17].x - hits.at(-1)!.x)).toBeLessThan(1);
  });
});

it('searches for the target again when a slow agent pinch starts without one', () => {
  const gesture = createSelfInspectionFingerGesture();
  const button = document.createElement('button');
  // 動いている間(sticky あり)は近くの的が見つからなかったことにする。
  const resolve = (_x: number, _y: number, _current: HTMLElement | null, sticky?: boolean) => sticky === undefined ? button : null;
  let hit = gesture({ ...palm, capturedAt: 0 }, 0, false, () => null)!;
  for (let i = 1; i <= 220 && !hit.pinchStart; i++) {
    const hand = pose([]);
    const t = Math.min(1, i / 200);
    for (const joint of [4, 6]) {
      const from = palm.landmarks[0][joint];
      const to = pinch.landmarks[0][joint];
      hand.landmarks[0][joint] = { ...from, x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
    }
    hit = gesture({ ...hand, capturedAt: i * 33 }, i * 33, false, resolve)!;
  }
  expect(hit.pinchStart).toBe(true);
  expect(hit.target).toBe(button);
});

// 手首から中指の付け根まで0.15。画像と立体で距離の比を別々に動かす。
function depthFrame(image: number, world: number) {
  const hand = approachingPalm(0, image * 0.15);
  hand.worldLandmarks = approachingPalm(0, world * 0.15).landmarks;
  return hand;
}

it.each([33, 53, 67])('confirms one short button pinch despite depth noise at %i ms intervals', (interval) => {
  const { a, frame } = agentButtons(20);
  const count = interval === 33 ? 3 : 2;
  for (let i = 0; i < count; i++) {
    expect(frame(depthFrame(0.17, 0.24), 230 + interval * i).pinchStart).toBe(false);
  }
  const at = 230 + interval * count;
  expect(frame(depthFrame(0.24, 0.33), at)).toMatchObject({ target: a, pinchStart: true });
  expect(frame(palm, at + 50).pinchStart).toBe(false);
  expect(frame(palm, at + 130).pinchEnd).toBe(true);
});

it.each([[150, true], [151, false]] as const)('limits depth-noise confirmation to 150 ms (elapsed %i ms)', (elapsed, expected) => {
  const { frame } = agentButtons(20);
  expect(frame(depthFrame(0.17, 0.24), 230).pinchStart).toBe(false);
  expect(frame(depthFrame(0.17, 0.24), 305).pinchStart).toBe(false);
  expect(frame(depthFrame(0.24, 0.33), 230 + elapsed).pinchStart).toBe(expected);
});

it.each(['single', 'lost', 'wide', 'above release', 'early', 'late', 'empty', 'board', 'interrupted'])(
  'keeps the strict start requirement on %s evidence', (reason) => {
    const gesture = createSelfInspectionFingerGesture();
    const target = reason === 'empty' ? null : document.createElement('button');
    const frame = (input: HandLandmarkerResult, at: number) =>
      gesture({ ...input, capturedAt: at }, at, reason === 'board', () => target);
    for (let i = 0; i < 6; i++) frame(palm, 50 * i);
    frame(depthFrame(0.2, 0.22), 300);
    if (reason === 'lost') frame({ ...palm, landmarks: [] }, 325);
    if (reason === 'interrupted') frame(palm, 325);
    if (reason !== 'single') frame(depthFrame(0.18, 0.23), 353);
    const end = reason === 'early' ? 379 : reason === 'late' ? 480 : 406;
    expect(frame(depthFrame(reason === 'wide' ? 0.28 : 0.22, reason === 'above release' ? 0.38 : 0.33), end)?.pinchStart).toBe(false);
    expect(frame(palm, end + 90)?.pinchStart).toBe(false);
  }
);

it.each(['miss', 'open'])('does not count time before a brief %s as continuous depth evidence', (reason) => {
  const { frame } = agentButtons(20);
  const strict = depthFrame(0.2, 0.23);
  frame(strict, 300);
  frame(reason === 'miss' ? { ...palm, landmarks: [] } : palm, 325);
  frame(strict, 350);
  frame(strict, 375);
  expect(frame(depthFrame(0.22, 0.33), 400).pinchStart).toBe(false);
});

it.each(['turn', 'link', 'folded', 'steady'])('confirms only a steady button pinch (%s)', (kind) => {
  const gesture = createSelfInspectionFingerGesture();
  const target = document.createElement(kind === 'link' ? 'a' : 'button');
  const frame = (input: HandLandmarkerResult, at: number) =>
    gesture({ ...input, capturedAt: at }, at, false, () => target)!;
  for (let i = 0; i < 6; i++) frame(palm, i * 50);
  frame(depthFrame(0.20, 0.24), 300);
  frame(depthFrame(0.18, 0.23), 353);
  const last = depthFrame(0.22, 0.33);
  const shape = last.worldLandmarks[0];
  if (kind === 'turn') {
    // 106msで20度。従来の300度/秒より遅いひねり。
    for (const p of shape) p.z = (p.x - shape[0].x) * Math.tan(20 * Math.PI / 180);
  }
  if (kind === 'folded') for (const i of [12, 16, 20]) shape[i] = { ...shape[0] };
  expect(frame(last, 406).pinchStart).toBe(kind === 'steady');
  if (kind === 'steady') expect(frame(depthFrame(0.18, 0.23), 450).pinchStart).toBe(false);
});
