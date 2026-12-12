import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { machineTypeDisplayKey } from '../string-normalize.js';
import { legacyMachineTypeDisplayKey } from './legacy/string-normalize.legacy.js';

const piece = fc.oneof(
  fc.string({ unit: fc.constantFrom(...'ＡＢＣｘｙｚ０１２９ABCxyz0129') }),
  fc.string({ unit: fc.constantFrom(...'！＂＃＄％＆（）＊＋，．／：；＜＝＞？＠［＼］＾＿｀｛｜｝～!"#$%&()*+,./:;<=>?@[]^_`{|}~') }),
  fc.constantFrom(' ', '　', '\t', '-', '--', '－', 'ー', 'ひらがな', 'ｱｲｳ', '😀', '👨‍👩‍👧'),
  fc.string(),
);

describe('machineTypeDisplayKey', () => {
  it('gives the same key as the pre-move implementation for mixed full-width and half-width text', () => {
    fc.assert(fc.property(fc.array(piece, { maxLength: 8 }).map(parts => parts.join('')), raw => {
      expect(machineTypeDisplayKey(raw)).toBe(legacyMachineTypeDisplayKey(raw));
    }), { numRuns: 2000 });
  });
});
