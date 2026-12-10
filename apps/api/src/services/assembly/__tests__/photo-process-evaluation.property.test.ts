import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { scorePhotoProcess } from '../photo-process-evaluation.js';

it('preserves the score when whitespace is added to field values and text', () => {
  fc.assert(fc.property(fc.array(fc.string()), fc.string(), (values, text) => {
    const expected = {
      badgeId: 'b3',
      values: values.map((value, index) => ({ fieldId: `field-${index}`, definitionVersion: 1, value, source: null })),
      text,
    };
    const suggestion = {
      ...expected,
      values: expected.values.map((field) => ({ ...field, value: `\n ${field.value} \t` })),
      text: `\t${text}\n`,
    };
    expect(scorePhotoProcess(expected, suggestion)).toEqual(scorePhotoProcess(expected, expected));
  }));
});

it('keeps the badge and field score when only the text changes', () => {
  fc.assert(fc.property(fc.array(fc.string()), fc.string(), (values, text) => {
    const expected = {
      badgeId: 'b3',
      values: values.map((value, index) => ({ fieldId: `field-${index}`, definitionVersion: 1, value, source: null })),
      text,
    };
    expect(scorePhotoProcess(expected, { ...expected, text: `${text}。` }))
      .toMatchObject({ kept: false, keptIgnoringText: true });
  }));
});
