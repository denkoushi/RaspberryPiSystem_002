import { Prisma } from '@prisma/client';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { matchesGuideTarget } from './business-hermes-guide-match.js';

it('呼びの表記が変わっても別のボルトの基準値を採用しない', () => {
  fc.assert(fc.property(
    fc.integer({ min: 1, max: 100 }), fc.constantFrom('x', ' × ', '*', 'Ｘ'),
    (length, separator) => {
      const bolt = {
        boltSpec: `M8x${length}`, unit: 'N·m', nominalTorque: new Prisma.Decimal(24),
        lowerLimit: new Prisma.Decimal(22), upperLimit: new Prisma.Decimal(26)
      };
      const call = `ｍ８${separator}${length}`;
      expect(matchesGuideTarget(`${call} 24 N·m 3本`, bolt)).toBe(true);
      expect(matchesGuideTarget(`${call} 42 N·m M10x30 24 N·m`, bolt)).toBe(false);
    }
  ));
});
