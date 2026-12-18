import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { createSelfInspectionFingerGesture } from '../selfInspectionFingerGesture';

it('never leaves the screen and stays fixed whenever the fingers meet', () => {
  const frame = fc.record({ x: fc.integer({ min: 0, max: 100 }), y: fc.integer({ min: 0, max: 100 }), close: fc.boolean() });
  fc.assert(fc.property(fc.array(frame, { minLength: 2, maxLength: 30 }), (frames) => {
    const gesture = createSelfInspectionFingerGesture();
    let previous = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    for (const [i, { x, y, close }] of frames.entries()) {
      const hand = Array.from({ length: 21 }, () => ({ x: x / 100, y: y / 100, z: 0, visibility: 1 }));
      hand[0].y += 0.2;
      hand[17].x += 0.2;
      hand[4].x += close ? 0 : 0.2;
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
