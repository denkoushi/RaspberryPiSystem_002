import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseDgxActiveModelRuntimeState } from '../dgx-active-model-runtime-state.js';
import { parseLegacyDgxActiveModelRuntimeState } from './legacy/dgx-active-model-runtime-state.legacy.js';

const profileIds = [
  'business_glm53_flash_fp4_tp2',
  'business_deepseek_v41_flash_tp2',
  'business_qwen38_flash_next_orcarouter_fp8_tp2',
  'business_deepseek_v41_flash_1214_tp2',
  'business_unknown',
  '',
  ' ',
];
const maybe = <T>(arb: fc.Arbitrary<T>) => fc.option(arb, { nil: undefined });
const text = fc.oneof(fc.string(), fc.constantFrom('', ' ', 'text', 'vision', 'reason'));
const shaped = fc.record({
  runtimeReadyCapabilities: maybe(fc.oneof(fc.array(fc.oneof(text, fc.integer(), fc.constant(null))), fc.string(), fc.constant(null))),
  visionReadyReason: maybe(fc.oneof(text, fc.integer(), fc.constant(null))),
  selectedBusinessProfileId: maybe(fc.oneof(fc.constantFrom(...profileIds), fc.integer(), fc.constant(null))),
  selectionRevision: maybe(fc.oneof(fc.integer({ min: -3, max: 1000 }), fc.double(), fc.string(), fc.constant(Number.MAX_SAFE_INTEGER + 2))),
  businessTransition: maybe(fc.oneof(fc.constantFrom('idle', 'loading', 'ready', 'failed', 'other', ''), fc.integer())),
}, { requiredKeys: [] });

describe('DGX active model runtime state parser', () => {
  it('gives the same result as before the move for arbitrary JSON-like values', () => {
    fc.assert(fc.property(fc.anything(), value => {
      expect(parseDgxActiveModelRuntimeState(value)).toEqual(parseLegacyDgxActiveModelRuntimeState(value));
    }), { numRuns: 1000 });
  });

  it('gives the same result as before the move for objects shaped like the contract', () => {
    fc.assert(fc.property(shaped, value => {
      expect(parseDgxActiveModelRuntimeState(value)).toEqual(parseLegacyDgxActiveModelRuntimeState(value));
    }), { numRuns: 2000 });
  });
});
