import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { INSPECTION_DRAWING_PREVIEW_PRINT_TEMPLATE } from '../inspectionDrawingPreviewFixtures';
import { buildInspectionDrawingPrintViewModel } from '../inspectionDrawingPrintViewModel';

it('fits all supported integer and fraction lengths without changing page count', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 12 }),
      fc.integer({ min: 0, max: 6 }),
      fc.integer({ min: 0, max: 6 }),
      fc.boolean(),
      (integer, fraction, decimalPlaces, negative) => {
        const template = INSPECTION_DRAWING_PREVIEW_PRINT_TEMPLATE;
        const [item, ...otherItems] = template.items;
        const magnitude = ['9'.repeat(integer), '9'.repeat(fraction)].filter(Boolean).join('.');
        const limit = negative ? `-${magnitude}` : magnitude;
        const viewModel = buildInspectionDrawingPrintViewModel({
          template: {
            ...template,
            items: [{ ...item, lowerLimit: limit, upperLimit: limit, decimalPlaces }, ...otherItems]
          },
          resourceName: 'R001',
          issuedAt: new Date('2026-06-14T08:51:00.000Z')
        });

        expect(viewModel.totalPages).toBe(2);
        expect(viewModel.recordPages[0].valueDigits).toEqual({
          integer: Math.max(4, integer),
          fraction: Math.max(3, fraction, decimalPlaces)
        });
      }
    )
  );
});
