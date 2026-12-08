import { fitAssemblyProcedureOverlayToPage, isValidAssemblyProcedureOverlayBBox } from '@raspi-system/shared-types';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';

it('retains the physical aspect of each overlay and keeps it within the new page', () => {
  const size = fc.integer({ min: 1, max: 1000 });
  fc.assert(fc.property(size, size, size, size, fc.boolean(), (x, y, width, height, landscape) => {
    const from = landscape ? { width: 1754, height: 1240 } : { width: 1240, height: 1754 };
    const to = { width: from.height, height: from.width };
    const bbox = {
      xRatio: x * (1000 - width) / 1_000_000, yRatio: y * (1000 - height) / 1_000_000,
      widthRatio: width / 1000, heightRatio: height / 1000
    };
    const fitted = fitAssemblyProcedureOverlayToPage({ id: 'photo', kind: 'IMAGE', assetId: 'asset', pageIndex: 0, zIndex: 0, bbox }, from, to).bbox;
    expect(isValidAssemblyProcedureOverlayBBox(fitted)).toBe(true);
    const widthScale = fitted.widthRatio * to.width / (bbox.widthRatio * from.width);
    const heightScale = fitted.heightRatio * to.height / (bbox.heightRatio * from.height);
    expect(widthScale).toBeCloseTo(heightScale, 12);
    expect(widthScale).toBeCloseTo(Math.min(1, to.width / (bbox.widthRatio * from.width), to.height / (bbox.heightRatio * from.height)), 12);
    expect(fitted.xRatio * to.width).toBeCloseTo(Math.min(bbox.xRatio * from.width, (1 - fitted.widthRatio) * to.width), 12);
    expect(fitted.yRatio * to.height).toBeCloseTo(Math.min(bbox.yRatio * from.height, (1 - fitted.heightRatio) * to.height), 12);
  }));
});
