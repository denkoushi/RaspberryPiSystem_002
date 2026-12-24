import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { inspectionDrawingEnvShape } from '../env/inspection-drawing.js';

const schema = z.object(inspectionDrawingEnvShape);
const computeDefaults = {
  INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_ENABLED: false,
  INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_LIMIT: 10,
  INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_TIMEOUT_MS: 1200000,
  INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_MAX_RUN_MS: 2400000,
  INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_MAX_PIXELS: 130000000
};

describe('inspection drawing transfer JEV configuration', () => {
  it('defaults OFF with a 20 second timeout', () => {
    expect(schema.parse({})).toEqual({ INSPECTION_DRAWING_TRANSFER_JEV_ENABLED: false, INSPECTION_DRAWING_TRANSFER_JEV_TIMEOUT_MS: 20000,
      INSPECTION_DRAWING_LAYOUT_PLACEMENT_ENABLED: true, INSPECTION_DRAWING_REFERENCE_PLACEMENT_ENABLED: false, INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED: true, INSPECTION_DRAWING_SIBLING_VISION_ENABLED: true, INSPECTION_DRAWING_SIBLING_CANDIDATE_LIMIT: 12, INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS: [], ...computeDefaults });
  });
  it('normalizes the flag and parses a bounded timeout', () => {
    expect(schema.parse({ INSPECTION_DRAWING_TRANSFER_JEV_ENABLED: ' TRUE ', INSPECTION_DRAWING_TRANSFER_JEV_TIMEOUT_MS: '1000',
      INSPECTION_DRAWING_REFERENCE_PLACEMENT_ENABLED: ' TRUE ', INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED: ' FALSE ', INSPECTION_DRAWING_SIBLING_VISION_ENABLED: 'false' }))
      .toEqual({ INSPECTION_DRAWING_TRANSFER_JEV_ENABLED: true, INSPECTION_DRAWING_TRANSFER_JEV_TIMEOUT_MS: 1000,
        INSPECTION_DRAWING_LAYOUT_PLACEMENT_ENABLED: true, INSPECTION_DRAWING_REFERENCE_PLACEMENT_ENABLED: true, INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED: false, INSPECTION_DRAWING_SIBLING_VISION_ENABLED: false, INSPECTION_DRAWING_SIBLING_CANDIDATE_LIMIT: 12, INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS: [], ...computeDefaults });
  });
  it.each([0, 999, 60001, 'bad'])('rejects invalid timeout %s', (timeout) => {
    expect(schema.safeParse({ INSPECTION_DRAWING_TRANSFER_JEV_TIMEOUT_MS: timeout }).success).toBe(false);
  });
  it('rejects a misspelled flag', () => {
    expect(schema.safeParse({ INSPECTION_DRAWING_TRANSFER_JEV_ENABLED: 'enabled' }).success).toBe(false);
    expect(schema.safeParse({ INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED: 'enabled' }).success).toBe(false);
    expect(schema.parse({ INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED: ' TRUE ' }).INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED).toBe(true);
    expect(schema.safeParse({ INSPECTION_DRAWING_REFERENCE_PLACEMENT_ENABLED: 'enabled' }).success).toBe(false);
    expect(schema.parse({ INSPECTION_DRAWING_REFERENCE_PLACEMENT_ENABLED: ' FALSE ' }).INSPECTION_DRAWING_REFERENCE_PLACEMENT_ENABLED).toBe(false);
  });
});

it.each([1, 30, '12'])('accepts sibling candidate limit %s', (limit) => {
  expect(schema.parse({ INSPECTION_DRAWING_SIBLING_CANDIDATE_LIMIT: limit }).INSPECTION_DRAWING_SIBLING_CANDIDATE_LIMIT).toBe(Number(limit));
});
it.each([0, 31, 1.5, 'bad'])('rejects sibling candidate limit %s', (limit) => {
  expect(schema.safeParse({ INSPECTION_DRAWING_SIBLING_CANDIDATE_LIMIT: limit }).success).toBe(false);
});

it('defaults layout placement ON and normalizes false', () => {
  expect(schema.parse({}).INSPECTION_DRAWING_LAYOUT_PLACEMENT_ENABLED).toBe(true);
  expect(schema.parse({ INSPECTION_DRAWING_LAYOUT_PLACEMENT_ENABLED: ' FALSE ' }).INSPECTION_DRAWING_LAYOUT_PLACEMENT_ENABLED).toBe(false);
  expect(schema.safeParse({ INSPECTION_DRAWING_LAYOUT_PLACEMENT_ENABLED: 'enabled' }).success).toBe(false);
});

it('parses the baseline placement client allowlist', () => {
  expect(schema.parse({}).INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS).toEqual([]);
  expect(schema.parse({ INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS: ' ' }).INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS).toEqual([]);
  expect(schema.parse({ INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS: ' kiosk-a, ,kiosk-b ' }).INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS)
    .toEqual(['kiosk-a', 'kiosk-b']);
});

it('defaults the baseline placement compute OFF and bounds its limits', () => {
  expect(schema.parse({}).INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_ENABLED).toBe(false);
  expect(schema.parse({ INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_ENABLED: ' TRUE ' }).INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_ENABLED).toBe(true);
  expect(schema.safeParse({ INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_ENABLED: 'enabled' }).success).toBe(false);
  expect(schema.parse({ INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_LIMIT: '50' }).INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_LIMIT).toBe(50);
  for (const limit of [0, 51, 'bad']) expect(schema.safeParse({ INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_LIMIT: limit }).success).toBe(false);
  expect(schema.safeParse({ INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_MAX_RUN_MS: 0 }).success).toBe(false);
  expect(schema.safeParse({ INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_MAX_PIXELS: -1 }).success).toBe(false);
  for (const timeout of [59999, 3600001, 'bad']) expect(schema.safeParse({ INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_TIMEOUT_MS: timeout }).success).toBe(false);
});
