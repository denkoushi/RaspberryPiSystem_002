import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { springStep } from '../../kiosk/finger-pointer/FingerPointer';
import { magneticPoint } from '../../kiosk/finger-pointer/fingerTarget';
import { AGENT_PINCH_HOLD_MS, createSelfInspectionFingerGesture } from '../selfInspectionFingerGesture';

import { handLandmarks } from './handLandmarksFixture';

it('never leaves the screen and stays fixed whenever the fingers meet', () => {
  const frame = fc.record({ x: fc.integer({ min: 0, max: 100 }), y: fc.integer({ min: 0, max: 100 }), close: fc.boolean() });
  fc.assert(fc.property(fc.array(frame, { minLength: 2, maxLength: 30 }), (frames) => {
    const gesture = createSelfInspectionFingerGesture();
    let previous = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    for (const [i, { x, y, close }] of frames.entries()) {
      const hand = handLandmarks({ x: x / 100, y: y / 100, z: 0, visibility: 1 }, {
        0: { y: y / 100 + 0.2 },
        17: { x: x / 100 + 0.2 },
        4: { x: x / 100 + (close ? 0 : 0.2) },
      });
      const hit = gesture({ landmarks: [hand], worldLandmarks: [], handedness: [], handednesses: [] }, i * 190, false)!;
      expect(hit.x).toBeGreaterThanOrEqual(0);
      expect(hit.x).toBeLessThanOrEqual(window.innerWidth);
      expect(hit.y).toBeGreaterThanOrEqual(0);
      expect(hit.y).toBeLessThanOrEqual(window.innerHeight);
      if (close) expect(hit).toMatchObject(previous);
      previous = { x: hit.x, y: hit.y };
    }
  }));
});

it('bounds agent pinch progress and never fires before the hold threshold', () => {
  fc.assert(fc.property(fc.integer({ min: 0, max: 249 }), (elapsed) => {
    const gesture = createSelfInspectionFingerGesture();
    const hand = handLandmarks({ x: 0.5, y: 0.5, z: 0, visibility: 1 }, { 0: { y: 0.7 }, 17: { x: 0.7 } });
    const result = { landmarks: [hand], worldLandmarks: [], handedness: [], handednesses: [] };
    gesture({ ...result, capturedAt: 0 }, 0, false);
    const hit = gesture({ ...result, capturedAt: elapsed }, elapsed, false)!;
    expect(hit.pinchProgress).toBe(Math.min(1, elapsed / AGENT_PINCH_HOLD_MS));
    expect(hit.pinchStart).toBe(elapsed >= AGENT_PINCH_HOLD_MS);
  }));
});

it('bounds agent coordinates and never shortens a normal stroke as width increases', () => {
  const width = fc.integer({ min: 320, max: 3840 });
  const height = fc.integer({ min: 240, max: 2160 });
  const aspect = fc.double({ min: 0.5, max: 1.5, noNaN: true });
  const coordinate = fc.integer({ min: 0, max: 100 });
  const frames = fc.array(fc.record({ x: coordinate, y: coordinate, close: fc.boolean() }), { minLength: 2, maxLength: 30 });
  const original = { innerWidth: window.innerWidth, innerHeight: window.innerHeight };
  try {
    fc.assert(fc.property(width, width, height, aspect, frames, (a, b, innerHeight, heightOverWidth, samples) => {
      function track(innerWidth: number) {
        Object.assign(window, { innerWidth, innerHeight });
        const gesture = createSelfInspectionFingerGesture();
        return (x: number, y: number, close: boolean, i: number) => {
          const hand = handLandmarks({ x, y, z: 0, visibility: 1 }, {
            0: { y: y + 0.2 }, 17: { x: x + 0.2 }, 4: { x: x + (close ? 0 : 0.2) },
          });
          const result = { landmarks: [hand], worldLandmarks: [], handedness: [], handednesses: [], heightOverWidth, capturedAt: i * 33 };
          return gesture(result, i * 33, false)!;
        };
      }
      const frame = track(a);
      for (const [i, { x, y, close }] of samples.entries()) {
        const hit = frame(x / 100, y / 100, close, i);
        expect(hit.x).toBeGreaterThanOrEqual(0);
        expect(hit.x).toBeLessThanOrEqual(a);
        expect(hit.y).toBeGreaterThanOrEqual(0);
        expect(hit.y).toBeLessThanOrEqual(innerHeight);
      }
      function shift(w: number) {
        const step = track(w);
        const start = step(0.5, 0.5, false, 0);
        // 極端な縦長(320x2160, aspect=0.5)でも端のクランプに当たらない2コマ(0.25/秒)で比較する。
        step(0.5 + 0.00825, 0.5, false, 1);
        const end = step(0.5 + 0.0165, 0.5, false, 2);
        expect(end.x).toBeGreaterThan(0);
        return start.x - end.x;
      }
      expect(shift(Math.max(a, b)) + 1e-9).toBeGreaterThanOrEqual(shift(Math.min(a, b)));
    }));
  } finally {
    Object.assign(window, original);
  }
});

it('keeps magnetic coordinates finite, on screen and no farther from the control', () => {
  const axis = fc.integer({ min: 0, max: 1000 });
  fc.assert(fc.property(axis, axis, axis, axis, fc.boolean(), (x, y, width, height, locked) => {
    const rect = new DOMRect(0, 0, width, height);
    const p = magneticPoint(x, y, rect, locked);
    const gap = (a: number, b: number) => Math.hypot(Math.max(0, a - width), Math.max(0, b - height));
    expect([p.x, p.y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1000)).toBe(true);
    expect(gap(p.x, p.y)).toBeLessThanOrEqual(gap(x, y));
    if (!gap(x, y)) expect(Math.hypot(p.x - x, p.y - y)).toBeLessThanOrEqual((locked ? 88 : 36) + 1e-9);
  }));
  fc.assert(fc.property(fc.integer({ min: 16, max: 260 }), fc.integer({ min: 16, max: 260 }), (width, height) => {
    const rect = new DOMRect(0, 0, width, height);
    const out = magneticPoint(width + 0.001, height / 2, rect, false);
    const edge = magneticPoint(width, height / 2, rect, false);
    expect(Math.hypot(out.x - edge.x, out.y - edge.y)).toBeLessThan(0.05);
  }));
});

it('keeps ±0.0008 jitter below one pixel and unlocks beyond 0.012', () => {
  const button = document.createElement('button');
  fc.assert(fc.property(fc.integer({ min: -8, max: 8 }), fc.boolean(), (jitter, right) => {
    const gesture = createSelfInspectionFingerGesture();
    const step = (capturedAt: number, dx: number) => {
      const x = 0.5 + dx;
      const hand = handLandmarks({ x, y: 0.5 }, { 0: { y: 0.7 }, 17: { x: x + 0.2 }, 4: { x: x + 0.2 } });
      return gesture({ landmarks: [hand], worldLandmarks: [], handedness: [], handednesses: [], capturedAt },
        capturedAt, false, () => button)!;
    };
    const start = step(0, 0);
    expect(step(85, 0).locked).toBe(true);
    for (let i = 1; i <= 20; i++) {
      const hit = step(85 + 50 * i, (-1) ** i * jitter / 10000);
      expect(hit.locked).toBe(true);
      expect(Math.abs(hit.x - start.x)).toBeLessThan(1);
    }
    const resumed = step(1135, right ? 0.01201 : -0.01201);
    expect(resumed.locked).toBe(false);
    expect(right ? resumed.x < start.x : resumed.x > start.x).toBe(true);
  }));
});

it('keeps oscillating agent drags bounded with negligible steady drift', () => {
  const range = (min: number, max: number) => fc.double({ min, max, noNaN: true });
  const original = { innerWidth: window.innerWidth, innerHeight: window.innerHeight };
  try {
    Object.assign(window, { innerWidth: 1920, innerHeight: 1080 });
    fc.assert(fc.property(range(6, 12), range(0.003, 0.008), range(0, 2 * Math.PI), (hz, amplitude, phase) => {
      const gesture = createSelfInspectionFingerGesture();
      const samples = Array.from({ length: 180 }, (_, i) => {
        const delta = amplitude * Math.sin(2 * Math.PI * hz * i / 30 + phase);
        const x = 0.5 + delta;
        const hand = handLandmarks({ x, y: 0.5 }, { 0: { y: 0.7 }, 17: { x: x + 0.2 } });
        const capturedAt = i * 1000 / 30;
        return gesture({ landmarks: [hand], worldLandmarks: [], handedness: [], handednesses: [], capturedAt },
          capturedAt, false)!;
      });
      expect(samples.some((hit) => hit.pinchStart)).toBe(true);
      expect(samples.every(({ x, y }) => x >= 0 && x <= 1920 && y >= 0 && y <= 1080)).toBe(true);
      const steady = samples.slice(60);
      expect(steady.every((hit) => hit.pinching && !hit.locked)).toBe(true);
      const xs = steady.map((hit) => hit.x);
      expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(6);
      // 任意の周波数で端点の位相差をドリフトと誤認しないよう、前後の平均位置を比較する。
      // 6〜12Hz・振幅0.003〜0.008の実測の最悪は2秒で約1.1px(10Hz)。
      const mean = (values: number[]) => values.reduce((sum, x) => sum + x, 0) / values.length;
      expect(Math.abs(mean(xs.slice(60)) - mean(xs.slice(0, 60)))).toBeLessThan(1.5);
    }));
  } finally {
    Object.assign(window, original);
  }
});

it.each([15, 20, 30])('does not creep towards a drag while a trembling pinch is held at %i fps', (fps) => {
  for (const hz of [8, 10, 12]) for (const phase of [0, 1, 2, 3, 4, 5]) {
    const gesture = createSelfInspectionFingerGesture();
    const xs = Array.from({ length: fps * 10 }, (_, i) => {
      const capturedAt = i * 1000 / fps;
      const x = 0.5 + 0.008 * Math.sin(2 * Math.PI * hz * i / fps + phase);
      const hand = handLandmarks({ x, y: 0.5 }, { 0: { x, y: 0.7 }, 17: { x: x + 0.2 } });
      return gesture({ landmarks: [hand], worldLandmarks: [], handedness: [], handednesses: [], capturedAt },
        capturedAt, false)!;
    }).filter((hit) => hit.pinching).map((hit) => hit.x);
    expect(xs.length).toBeGreaterThan(fps * 8);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(8);
  }
});

it('reaches the same spring position and velocity at 16 and 33 ms render intervals', () => {
  const coord = fc.integer({ min: 0, max: 3840 });
  fc.assert(fc.property(coord, coord, coord, (start, first, second) => {
    function draw(interval: number) {
      let x = start, v = 0;
      for (const goal of [first, second]) {
        for (let ms = 0; ms < 50; ms += interval) {
          [x, v] = springStep(x, v, goal, Math.min(interval, 50 - ms) / 1000);
        }
      }
      return { x, v };
    }
    expect(draw(16).x).toBeCloseTo(draw(33).x, 8);
    expect(draw(16).v).toBeCloseTo(draw(33).v, 8);
  }));
});
