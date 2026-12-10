import { describe, expect, it } from 'vitest';

import {
  buildPhotoProcessSuggestionPrompt, checkPhotoProcessSuggestion, parsePhotoProcessSuggestion, photoProcessSuggestionText,
  type DrawingDimension, type SuggestionBadge,
} from '../photo-process-suggestion.js';

const photo = { partNumber: 'P-10', shootingTarget: '研削', memo: '砥石で外径を仕上げる。' };
const badge: SuggestionBadge = {
  id: 'b3', name: '研削', fields: [
    { id: 'b3-f1', name: '砥石', unit: '', definitionVersion: 1 },
    { id: 'b3-f4', name: '仕上げ寸法', unit: 'mm', definitionVersion: 2 },
  ],
};
const dimension: DrawingDimension = {
  measurementLabel: '外径 h6', measurementPoint: '軸端', nominalValue: '20.000',
  lowerLimit: '19.987', upperLimit: '20.000', unit: 'mm',
};

function draft(value: string, source: 'DRAWING' | 'PROCEDURE' = 'DRAWING') {
  return {
    badgeId: badge.id,
    values: [{ fieldId: 'b3-f4', definitionVersion: 2, value, source, evidence: null }],
  };
}

describe('photo process suggestion prompt and response', () => {
  it('includes the part, target, memo, candidate definitions and drawing tolerances', () => {
    const prompt = buildPhotoProcessSuggestionPrompt(photo, [badge], [dimension]);
    expect(JSON.parse(prompt.split('\n').at(-1)!)).toEqual({ ...photo, badges: [badge], dimensions: [dimension] });
  });

  it.each(['{', '{"badgeId":"b3","values":"2"}', '{"badgeId":"b3"}', 'null'])('rejects malformed output %s', (raw) => {
    expect(parsePhotoProcessSuggestion(raw, [badge])).toBeNull();
  });

  it('keeps a valid badge and only its fields and uses the trusted field definition version', () => {
    const raw = JSON.stringify({ badgeId: 'b3', values: [
      { fieldId: 'other', value: '99', source: null },
      { fieldId: 'b3-f4', value: ' 19.99 ', source: 'DRAWING', evidence: '19.99' },
      { fieldId: 'b3-f1', value: '', source: null },
    ] });
    expect(parsePhotoProcessSuggestion(raw, [badge])).toEqual({
      ...draft('19.99'), values: [{ ...draft('19.99').values[0], evidence: '19.99' }],
    });
  });

  it.each(['unavailable', null])('returns no badge and drops values for selection %s', (badgeId) => {
    const raw = JSON.stringify({ badgeId, values: [{ fieldId: 'b3-f4', value: '20', source: 'DRAWING' }] });
    expect(parsePhotoProcessSuggestion(raw, [badge])).toEqual({ badgeId: null, values: [] });
  });

  it('produces a warning at the form level if no badge matched', () => {
    expect(checkPhotoProcessSuggestion({ badgeId: null, values: [] }, [], [])).toEqual([
      { fieldId: null, reason: '撮影対象に合うバッジが見つかりません' },
    ]);
  });
});

describe('photo process suggestion checks', () => {
  it.each(['19.987', '19.99', '20mm', '２０ ｍｍ'])('accepts a value inside or on the tolerance boundary: %s', (value) => {
    expect(checkPhotoProcessSuggestion(draft(value), badge.fields, [dimension])).toEqual([]);
  });

  it.each(['19.986', '20.001'])('flags the actual drawing range for %s', (value) => {
    expect(checkPhotoProcessSuggestion(draft(value), badge.fields, [dimension])).toEqual([
      { fieldId: 'b3-f4', reason: '図面の寸法 19.987〜20.000 に合いません' },
    ]);
  });

  it('checks against any comparable drawing dimension and ignores dimensions in other units', () => {
    const nominal = { ...dimension, nominalValue: '21', lowerLimit: null, upperLimit: null };
    expect(checkPhotoProcessSuggestion(draft('21'), badge.fields, [dimension, nominal])).toEqual([]);
    expect(checkPhotoProcessSuggestion(draft('21'), badge.fields, [dimension, { ...nominal, unit: 'cm' }])).toHaveLength(1);
    expect(checkPhotoProcessSuggestion(draft('21.01'), badge.fields, [nominal])).toEqual([
      { fieldId: 'b3-f4', reason: '図面の寸法 21 に合いません' },
    ]);
  });

  it.each([
    ['2 cm', '単位は mm で入力してください'],
    ['仕上げ', '数値として読み取れません'],
  ])('flags invalid unit or number in %s using a single-line reason', (value, reason) => {
    expect(checkPhotoProcessSuggestion(draft(value, 'PROCEDURE'), badge.fields, [dimension])).toEqual([
      { fieldId: 'b3-f4', reason },
    ]);
  });

  it('checks the drawing range only for drawing-sourced numbers', () => {
    expect(checkPhotoProcessSuggestion(draft('21', 'PROCEDURE'), badge.fields, [dimension])).toEqual([]);
    expect(checkPhotoProcessSuggestion(draft('21'), badge.fields, [])).toEqual([
      { fieldId: 'b3-f4', reason: '照合できる図面の寸法がありません' },
    ]);
  });
});

describe('photo process suggestion text', () => {
  it('renders the badge and populated fields in a fixed template and adds each unit once', () => {
    expect(photoProcessSuggestionText('外径', badge.name, [
      { name: '砥石', value: 'WA', unit: '' },
      { name: '仕上げ寸法', value: '20mm', unit: 'mm' },
      { name: '切込み', value: '0.02', unit: 'mm' },
      { name: '公差', value: '0.01', unit: '±mm' },
      { name: '送り', value: '', unit: 'mm/min' },
    ])).toBe('外径：研削（砥石 WA、仕上げ寸法 20mm、切込み 0.02mm、公差 ±0.01mm）。');
    expect(photoProcessSuggestionText('外径', badge.name, [])).toBe('外径：研削。');
    expect(photoProcessSuggestionText('外径', null, [])).toBe('');
  });
});
