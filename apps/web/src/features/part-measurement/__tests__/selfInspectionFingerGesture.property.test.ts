import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { createSelfInspectionFingerGesture } from '../selfInspectionFingerGesture';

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
    expect(hit.pinchProgress).toBe(Math.min(1, elapsed / 140));
    expect(hit.pinchStart).toBe(elapsed >= 140);
  }));
});
