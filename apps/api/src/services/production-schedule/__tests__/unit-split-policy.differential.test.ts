import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import type { GrindingPlanningBoardResourceCapacityResponse } from '@raspi-system/shared-types';
import { isUnitSplitEnabled } from '../sessaku-pieces/unit-split-policy.js';
import * as kiosk from './legacy/planning-board-unit-split-policy.web.js';

const resourceCds = fc.oneof(
  fc.constantFrom('021', '022', '305', '21', ' 021', '021+022', '', 'constructor', 'toString', '__proto__', 'hasOwnProperty'),
  fc.string({ maxLength: 6 })
);
const storedValue = fc.oneof(fc.boolean(), fc.constantFrom<unknown>(null, undefined, 0, 1, 'true', 'false'));

it('the API and the kiosk decide the unit split of a resource the same way', () => {
  fc.assert(fc.property(resourceCds, fc.dictionary(resourceCds, storedValue), fc.boolean(), fc.boolean(),
    (resourceCd, entries, inherited, withFlags) => {
      const flags = (inherited ? Object.assign(Object.create(entries), {}) : entries) as Record<string, boolean>;
      const settings = withFlags ? { unitSplitEnabledByResource: flags } as GrindingPlanningBoardResourceCapacityResponse : undefined;
      expect(isUnitSplitEnabled(resourceCd, settings)).toBe(kiosk.isPlanningBoardUnitSplitEnabled(resourceCd, withFlags ? flags : undefined));
    }));
});

it('keeps the API-only answer for an item without a resource', () => {
  expect(isUnitSplitEnabled(null)).toBe(false);
  expect(isUnitSplitEnabled(null, { unitSplitEnabledByResource: { '021': true } } as unknown as GrindingPlanningBoardResourceCapacityResponse)).toBe(false);
});
