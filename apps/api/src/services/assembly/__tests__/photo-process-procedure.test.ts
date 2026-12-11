import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { photoProcessAnnotationKey } from '../photo-process-evaluation.js';
import { assemblePhotoProcessProcedure, photoProcessProcedureCellLayout } from '../photo-process-procedure.js';

const photo = (sha256: string, id: number, shootingTarget = '研削') => ({
  sha256, shootingTarget, confirmation: { id, badgeId: 'b3', text: `手順${id}`, values: [] },
});
const badges = [{
  id: 'b3', name: '研削', fields: [{ id: 'diameter', name: '外径', unit: 'mm', definitionVersion: 1 }],
}];

describe('assemblePhotoProcessProcedure', () => {
  it('keeps the first confirmed occurrence in draft order and groups steps by four', () => {
    const source = photo('e', 1, '切削');
    const first = {
      ...source,
      confirmation: {
        ...source.confirmation,
        values: [{ fieldId: 'diameter', value: '0', definitionVersion: 1, source: 'MEASURED' }],
      },
    };
    const second = photo('b', 2);
    const last = photo('d', 5);
    const { steps, pages } = assemblePhotoProcessProcedure([
      { ...first, confirmation: null }, first, second, photo('e', 8),
      photo('a', 3), { ...photo('f', 9), confirmation: null }, photo('c', 4), last,
    ], badges);
    expect(steps.map(({ sha256 }) => sha256)).toEqual(['e', 'b', 'a', 'c', 'd']);
    expect(steps[0]).toEqual({
      annotationKey: photoProcessAnnotationKey(first), confirmationId: 1,
      sha256: first.sha256, badgeId: 'b3', text: '手順1', shootingTarget: '切削',
      badgeName: '研削', values: [{ fieldId: 'diameter', value: '0', name: '外径', unit: 'mm' }],
    });
    expect(pages).toEqual([steps.slice(0, 4), steps.slice(4)]);
  });

  it('uses the photo memo when the confirmation has no text', () => {
    const source = photo('a', 1);
    const { steps } = assemblePhotoProcessProcedure([
      { ...source, memo: '元のメモ', confirmation: { ...source.confirmation, text: ' ' } },
      { ...photo('b', 2), memo: '使わないメモ' },
    ], badges);
    expect(steps.map(({ text }) => text)).toEqual(['元のメモ', '手順2']);
  });

  it('returns no pages when no photo is confirmed', () => {
    expect(assemblePhotoProcessProcedure([{ ...photo('a', 1), confirmation: null }], badges)).toEqual({ steps: [], pages: [] });
  });

  it('preserves the order of unique confirmed photos across page boundaries', () => {
    fc.assert(fc.property(fc.array(fc.tuple(fc.integer({ min: 0, max: 15 }), fc.boolean())), (rows) => {
      const photos = rows.map(([hash, confirmed], index) => {
        const source = photo(String(hash), index);
        return { ...source, confirmation: confirmed ? source.confirmation : null };
      });
      const confirmedByHash = [...new Set(photos.filter(({ confirmation }) => confirmation).map(({ sha256 }) => sha256))];
      const { steps, pages } = assemblePhotoProcessProcedure(photos, badges);
      expect(steps.map(({ sha256 }) => sha256)).toEqual(confirmedByHash);
      expect(pages.flat()).toEqual(steps);
      expect(pages.every((page, index) => page.length === 4 || (index === pages.length - 1 && page.length < 4))).toBe(true);
    }));
  });
});

describe('photoProcessProcedureCellLayout', () => {
  it('stacks the four photos of a page in one left column with each caption to its right', () => {
    const cells = [0, 1, 2, 3].map(photoProcessProcedureCellLayout);
    expect(cells.map(({ image }) => image.xRatio)).toEqual([0.05, 0.05, 0.05, 0.05]);
    expect(cells.map(({ image }) => image.yRatio)).toEqual([0.05, 0.275, 0.5, 0.725]);
    for (const [index, { image, text }] of cells.entries()) {
      expect(text.yRatio).toBe(image.yRatio);
      expect(text.xRatio).toBeGreaterThan(image.xRatio + image.widthRatio);
      expect(text.xRatio + text.widthRatio).toBeLessThanOrEqual(0.95);
      if (index > 0) expect(image.yRatio).toBeGreaterThanOrEqual(cells[index - 1].image.yRatio + cells[index - 1].image.heightRatio);
    }
    expect(cells[3].image.yRatio + cells[3].image.heightRatio).toBeLessThanOrEqual(0.95);
  });
});
