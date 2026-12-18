import { expect, it, vi } from 'vitest';

import { createSelfInspectionFingerGesture } from '../selfInspectionFingerGesture';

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

// Pi4 の従来の2コマ分、同じ形を190ms続ける。
function twice(gesture: ReturnType<typeof createSelfInspectionFingerGesture>, result: HandLandmarkerResult, now: number, open: boolean) {
  gesture(result, now, open);
  return gesture(result, now + 190, open);
}

it('opens once at 1000 ms and ignores a palm or fist alone', () => {
  const gesture = createSelfInspectionFingerGesture();
  expect(twice(gesture, palm, 0, false)?.openBoard).toBe(false);
  expect(twice(gesture, fist, 200, false)?.openBoard).toBe(false);
  expect(twice(gesture, palm, 1200, false)?.openBoard).toBe(true);
  expect(twice(gesture, palm, 1400, false)?.openBoard).toBe(false);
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
  expect(twice(gesture, pose([8, 12, 16, 20], 'Right'), 1300, false)).not.toBeNull();
  expect(twice(gesture, palm, 1500, false)?.openBoard).toBe(true);
});

// グーとパーは指4本の開き具合の平均で見る(1本だけ伸び切らなくてもパーと数える)。
it.each([8, 12, 16, 20])('needs a real fist but accepts a palm with finger %i still bent', (tip) => {
  const gesture = createSelfInspectionFingerGesture();
  twice(gesture, pose([8, 12, 16, 20].filter((i) => i !== tip)), 0, false);
  expect(twice(gesture, palm, 200, false)?.openBoard).toBe(false);
  twice(gesture, fist, 400, false);
  expect(twice(gesture, pose([tip]), 600, false)?.openBoard).toBe(true);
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

it.each([0.19, 0.45, 0.9])('moves the same distance in 200 ms at 5 and 30 Hz (speed %f)', (speed) => {
  function travel(hz: number) {
    const gesture = createSelfInspectionFingerGesture();
    const start = gesture(palm, 0, false)!;
    let end = start;
    for (let i = 1; i <= hz / 5; i++) {
      end = gesture(moved(palm, speed * i / hz), 1000 * i / hz, false)!;
    }
    expect(end.intervalMs).toBeCloseTo(1000 / hz);
    return start.x - end.x;
  }
  const distance = travel(5);
  expect(distance).toBeGreaterThan(0);
  expect(travel(30)).toBeCloseTo(distance);
});

it.each([5, 30])('clicks the still target after 200 ms despite drifting into its neighbor at %i Hz', (hz) => {
  const gesture = createSelfInspectionFingerGesture();
  const original = document.createElement('button');
  const adjacent = document.createElement('button');
  const x = window.innerWidth / 2;
  const resolve = (px: number) => px < x - 3 ? adjacent : original;
  const clicks = [];
  let drifted = false;
  for (let i = 0; i <= hz; i++) {
    const at = i * 1000 / hz;
    // 500msから付け根がずれ、600msで指先が触れ、その後もずれる。
    const dx = Math.min(0.05, Math.max(0, at - 500) * 0.0002);
    const hit = gesture(moved(at >= 600 ? pinch : palm, dx), at, false, resolve)!;
    if (!hit.frozen && hit.target === adjacent) drifted = true;
    if (hit.pinchStart) {
      expect(hit.target).toBe(original);
      clicks.push({ at, x: hit.x, elapsed: at - hit.pinchAt });
    }
  }
  if (hz === 30) expect(drifted).toBe(true);
  expect(clicks).toEqual([{ at: 800, x, elapsed: 200 }]);
});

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

it.each([0.075, 0.076])('checks the 1500 px/s limit just before the first close frame (dx %f)', (dx) => {
  const gesture = createSelfInspectionFingerGesture();
  const start = gesture(palm, 0, false)!;
  const aim = gesture(moved(palm, dx), 100, false)!;
  const allowed = dx === 0.075;
  expect(start.x - aim.x).toBeCloseTo(250 * 100 / 190);
  gesture(moved(pinch, dx), 200, false);
  expect(gesture(moved(pinch, dx + 0.01), 390, false)?.pinchStart).toBe(allowed);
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
    const approaching = moved(palm, dx);
    const hand = approaching.landmarks[0];
    hand[4] = { ...hand[8], x: hand[8].x + 0.06 };
    const drift = gesture(approaching, 190, false, () => adjacent)!;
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
