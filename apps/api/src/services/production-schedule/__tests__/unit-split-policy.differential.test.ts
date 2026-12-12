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

const kioskFlags = (flags?: Record<string, unknown>) => flags as Record<string, boolean> | undefined;
const apiSettings = (flags?: Record<string, unknown>) =>
  flags ? { unitSplitEnabledByResource: flags } as unknown as GrindingPlanningBoardResourceCapacityResponse : undefined;

it('the API and the kiosk decide the unit split of a resource the same way', () => {
  // The resource's own key and an inherited key are generated on every run so the own-key and boolean checks are always reached.
  fc.assert(fc.property(resourceCds, fc.dictionary(resourceCds, storedValue), fc.option(storedValue, { nil: undefined }),
    fc.option(storedValue, { nil: undefined }), fc.boolean(),
    (resourceCd, entries, own, inheritedValue, withFlags) => {
      const flags: Record<string, unknown> = Object.create(inheritedValue === undefined ? null : { [resourceCd]: inheritedValue });
      Object.assign(flags, entries);
      if (own !== undefined) flags[resourceCd] = own;
      const given = withFlags ? flags : undefined;
      expect(isUnitSplitEnabled(resourceCd, apiSettings(given))).toBe(kiosk.isPlanningBoardUnitSplitEnabled(resourceCd, kioskFlags(given)));
    }), { numRuns: 1000 });
});

it.each([
  ['021', undefined, true], ['022', undefined, true], ['305', undefined, false],
  ['021', { '021': false }, false], ['305', { '305': true }, true], ['021', { '021': 'false' }, true],
  ['305', Object.create({ '305': true }), false], ['constructor', {}, false], ['__proto__', {}, false]
] as const)('resource %s with flags %o is %s on both sides', (resourceCd, flags, expected) => {
  expect(isUnitSplitEnabled(resourceCd, apiSettings(flags))).toBe(expected);
  expect(kiosk.isPlanningBoardUnitSplitEnabled(resourceCd, kioskFlags(flags))).toBe(expected);
});

it('keeps the API-only answer for an item without a resource', () => {
  expect(isUnitSplitEnabled(null)).toBe(false);
  expect(isUnitSplitEnabled(null, apiSettings({ '021': true }))).toBe(false);
});
