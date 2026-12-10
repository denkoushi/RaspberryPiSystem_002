import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { summarizePhotoProcessDocumentEdits } from '../photo-process-learning.js';

it('accounts for each original and current photo exactly once, including added copies', () => {
  fc.assert(fc.property(
    fc.uniqueArray(fc.string({ minLength: 1 })), fc.array(fc.string({ minLength: 1 })),
    (originals, current) => {
      const steps = originals.map((sha256) => ({ sha256, text: '', values: [] }));
      const elements = current.map((sha256, pageIndex) => ({
        kind: 'IMAGE', pageIndex, xRatio: 0, yRatio: 0, widthRatio: 1, heightRatio: 1,
        text: null, asset: { sha256, derivedFromAsset: null },
      }));
      const summary = summarizePhotoProcessDocumentEdits(steps, elements);
      expect(summary.removedPhotos).toBe(originals.filter((sha256) => !current.includes(sha256)).length);
      expect(originals.length - summary.removedPhotos + summary.addedPhotos).toBe(current.length);
      expect(summary.editedTexts).toBe(0);
    },
  ));
});
