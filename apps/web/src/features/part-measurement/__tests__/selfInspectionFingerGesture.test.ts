import { expect, it, vi } from 'vitest';

import { createSelfInspectionFingerGesture, pinchOrigin } from '../selfInspectionFingerGesture';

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

function samples(ratios: number[], interval: number) {
  return ratios.map((ratio, i) => ({ ratio, at: i * interval, x: i * 5, y: 50, target: null }));
}

it.each([
  { ratios: [0.31, 0.36, 0.3, 0.32, 0.21, 0.15], interval: 67, start: 1 },
  { ratios: [0.5, 0.3, 0.321, 0.2, 0.15], interval: 67, start: 2 },
  { ratios: [0.8, 0.7, 0.6, 0.5, 0.4, 0.21, 0.15], interval: 100, start: 1 },
  { ratios: [0.6, 0.4, 0.21, 0.16], interval: 200, start: 1 },
  { ratios: [0.35, 0.15, 0.2], interval: 150, start: 1 },
  { ratios: [0.2, 0.2, 0.2], interval: 150, start: 1 }
])('finds the onset for $ratios at $interval ms per frame', ({ ratios, interval, start }) => {
  const trail = samples(ratios, interval);
  expect(pinchOrigin(trail).origin).toBe(trail[start]);
});

it('rejects speed above 1500 px/s before closing', () => {
  const trail = samples([0.32, 0.4, 0.2, 0.15], 100);
  trail[1].x = 150;
  trail[2].x = trail[3].x = 150;
  expect(pinchOrigin(trail).tooFast).toBe(false);
  trail[1].x++;
  expect(pinchOrigin(trail).tooFast).toBe(true);
});

it('rejects 450px of movement in 100ms during a pinch', () => {
  const trail = samples([0.32, 0.4, 0.2, 0.15], 100);
  trail[1].x = 150;
  trail[2].x = 600;
  expect(pinchOrigin(trail)).toEqual({ origin: trail[3], tooFast: true });
  trail[3].x = 600;
  expect(pinchOrigin(trail)).toEqual({ origin: trail[2], tooFast: true });
});

it('stops at the first excursion beyond 48px even if the hand returns', () => {
  const trail = samples([0.5, 0.4, 0.2, 0.15], 100);
  trail[1].x = trail[3].x + 49;
  trail[2].x = trail[3].x + 48;
  expect(pinchOrigin(trail).origin).toBe(trail[2]);
});

it('resolves the current button if the previous frame is already beyond 48px', () => {
  const gesture = createSelfInspectionFingerGesture();
  const initial = document.createElement('button');
  const other = document.createElement('button');
  gesture(pinch, 0, false, () => initial);
  const moved = structuredClone(pinch);
  moved.landmarks[0][4].x = moved.landmarks[0][8].x = 0.4;
  expect(gesture(moved, 200, false, () => other)).toMatchObject({ target: other, pinchStart: true });
});

it('rewinds onto the first button when the closing drift lands on a neighbor', () => {
  const gesture = createSelfInspectionFingerGesture();
  const initial = document.createElement('button');
  const other = document.createElement('button');
  const aim = gesture(palm, 0, false, () => initial)!;
  const moved = structuredClone(pinch);
  moved.landmarks[0][4].x = moved.landmarks[0][8].x = 0.49;
  gesture(moved, 200, false, () => other);
  expect(gesture(moved, 400, false, () => other)).toMatchObject({ x: aim.x, target: initial, pinchStart: true });
  expect(gesture(moved, 600, false, () => other)).toMatchObject({ x: aim.x, target: initial, pinchStart: false });
});
