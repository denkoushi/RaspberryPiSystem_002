import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { createNameMasker, reviewMaskOptions } from './procedure-review-names.js';

it('round trips arbitrary text and assigns stable labels across calls', () => {
  const employee = fc.record({
    lastName: fc.constantFrom('山川', '斉藤', '森田', '吉川'),
    firstName: fc.constantFrom('太郎', '花子', '一郎')
  }).map(person => ({ ...person, displayName: person.lastName + ' ' + person.firstName }));
  fc.assert(fc.property(
    fc.array(employee, { minLength: 1, maxLength: 6 }),
    fc.array(fc.oneof(fc.string({ unit: 'grapheme' }), fc.constantFrom('𠮷川', '山川さん', '齋藤', '🔧', '\n'))),
    (employees, parts) => {
      const mask = createNameMasker(employees, reviewMaskOptions);
      const text = parts.join('') + employees[0].displayName;
      const result = mask(text);
      let restored = result.masked;
      for (const token of [...result.tokens].reverse()) {
        expect(result.masked.slice(token.start, token.end)).toBe(token.label);
        restored = restored.slice(0, token.start) + token.original + restored.slice(token.end);
      }
      expect(restored).toBe(text);
      expect(mask(text)).toEqual(result);
    }
  ));
});
