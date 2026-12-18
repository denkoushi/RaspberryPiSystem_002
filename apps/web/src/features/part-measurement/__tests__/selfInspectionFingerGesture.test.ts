import { expect, it, vi } from 'vitest';

import { createSelfInspectionFingerGesture } from '../selfInspectionFingerGesture';

import type { HandLandmarkerResult } from '@mediapipe/tasks-vision';

function pose(folded: number[], categoryName = 'Left'): HandLandmarkerResult {
  const hand = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.8, z: 0, visibility: 1 }));
  hand[5].x = 0.4;
  hand[17].x = 0.6;
  hand[5].y = hand[17].y = hand[9].y = 0.65;
  for (const tip of [8, 12, 16, 20]) {
    hand[tip - 2].y = 0.6;
    hand[tip].y = folded.includes(tip) ? 0.7 : 0.4;
  }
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
  expect(gesture(moved(palm, 0.3, 0.3), 190, false)).toMatchObject(corner);
  expect(gesture({ ...palm, landmarks: [] }, 380, false)).toBeNull();
  expect(gesture(moved(palm, -0.3), 570, false)).toMatchObject(corner);
  const slow = gesture(moved(palm, -0.33), 760, false)!;
  const fast = gesture(moved(palm, -0.36), 810, false)!;
  expect(slow.x).toBeGreaterThan(0);
  expect(fast.x - slow.x).toBeGreaterThan(slow.x);
  expect(gesture(moved(palm, -0.8, -0.4), 1000, false)).toMatchObject({ x: window.innerWidth, y: 0 });
});

it.each([0.055, 0.056])('checks the 1500 px/s limit just before the first close frame (dx %f)', (dx) => {
  const gesture = createSelfInspectionFingerGesture();
  const start = gesture(palm, 0, false)!;
  const aim = gesture(moved(palm, dx), 100, false)!;
  const allowed = dx === 0.055;
  expect(start.x - aim.x <= 150).toBe(allowed);
  expect(twice(gesture, pinch, 300, false)?.pinchStart).toBe(allowed);
});

it('keeps the previous button from the first close frame and rebases after release', () => {
  const gesture = createSelfInspectionFingerGesture();
  const initial = document.createElement('button');
  const other = document.createElement('button');
  const { x, y } = gesture(palm, 0, false, () => initial)!;
  for (const at of [190, 380, 570]) {
    const hit = gesture(moved(pinch, at / 2000, 0.2), at, false, () => other);
    expect(hit).toMatchObject({ x, y, target: initial, pinchStart: at === 380 });
  }
  expect(gesture(palm, 760, false)).toMatchObject({ x, y, pinching: true });
  expect(gesture(moved(palm, -0.2), 950, false)).toMatchObject({ x, y, pinching: false });
  expect(gesture(moved(palm, -0.22), 1140, false)!.x).toBeGreaterThan(x);
});

it('drops the previous target when the scope changes between close frames', () => {
  const gesture = createSelfInspectionFingerGesture();
  const button = document.createElement('button');
  gesture(pinch, 0, false, () => button);
  expect(gesture(pinch, 190, false, () => button, 'next')).toMatchObject({ target: null, pinchStart: false });
});
