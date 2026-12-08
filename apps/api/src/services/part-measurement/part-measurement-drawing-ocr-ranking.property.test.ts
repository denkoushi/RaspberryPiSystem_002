import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import {
  PART_MEASUREMENT_DRAWING_OCR_PAYLOAD_SCHEMA_VERSION,
  type PartMeasurementDrawingOcrPayload
} from './part-measurement-drawing-ocr-payload.js';
import { rankPartMeasurementDrawingOcrCandidates } from './part-measurement-drawing-ocr-ranking.js';

it('preserves the numeric value of a rotated four-digit decimal regardless of the decimal separator', () => {
  fc.assert(fc.property(
    fc.integer({ min: 1000, max: 9999 }),
    fc.integer({ min: 1, max: 3 }),
    fc.constantFrom('.', ','),
    fc.constantFrom(90, 270),
    (digits, decimalAt, separator, rotation) => {
      const raw = String(digits);
      const text = `${raw.slice(0, decimalAt)}${separator}${raw.slice(decimalAt)}`;
      const payload: PartMeasurementDrawingOcrPayload = {
        schemaVersion: PART_MEASUREMENT_DRAWING_OCR_PAYLOAD_SCHEMA_VERSION,
        ocrVersion: 'test', engine: 'test', createdAt: '2026-12-08T00:00:00Z',
        image: { width: 1000, height: 1000 },
        tokens: [{
          text, rotation, confidence: 90, xRatio: 0.5, yRatio: 0.5, widthRatio: 0.03, heightRatio: 0.02,
          passId: 'test', passKind: 'full', preprocessKind: 'raw'
        }]
      };
      const candidates = rankPartMeasurementDrawingOcrCandidates(payload, { xRatio: 0.5, yRatio: 0.5 });
      const expected = Number(text.replace(',', '.'));
      expect(candidates.some(({ valueText }) => Number(valueText) === expected)).toBe(true);
    }
  ));
});
