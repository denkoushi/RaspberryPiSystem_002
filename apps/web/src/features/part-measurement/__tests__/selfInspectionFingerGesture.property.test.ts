import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { pinchOrigin } from '../selfInspectionFingerGesture';

it('uses the earliest frame in the last 500ms for any steadily closing pinch', () => {
  fc.assert(fc.property(fc.array(fc.integer({ min: 1, max: 250 }), { minLength: 2, maxLength: 30 }), (gaps) => {
    let at = 0;
    const trail = gaps.map((gap, i) => ({ at: at += gap, ratio: 1 - i / 40, x: i, y: 1, target: null }));
    expect(pinchOrigin(trail).origin).toBe(trail.find((frame) => at - frame.at <= 500));
  }));
});
