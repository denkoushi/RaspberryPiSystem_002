import { describe, expect, it } from 'vitest';
import { createNameMasker, nameVariantGroups, reviewMaskOptions } from './procedure-review-names.js';
import { createNameRedactor } from './procedure-document-feedback.prompt.js';

const employees = [
  { displayName: '斉藤 太郎', lastName: '斉藤', firstName: '太郎' },
  { displayName: '吉川 花子', lastName: '吉川', firstName: '花子' }
];

describe('createNameMasker', () => {
  it('recognizes variants and keeps labels across calls and name forms', () => {
    const mask = createNameMasker(employees, reviewMaskOptions);
    expect(mask('斎藤、齋藤、齊藤　太郎').masked).toBe('〈作業者A〉、〈作業者A〉、〈作業者A〉');
    expect(mask('吉川と斉藤').masked).toBe('〈作業者B〉と〈作業者A〉');
    expect(createNameRedactor(employees)('斎藤、齋藤、星雲さん')).toBe('作業者A、作業者A、星雲さん');
  });

  it.each(nameVariantGroups)('matches every ordered pair in %s', group => {
    expect(new Set(group).size).toBeGreaterThan(1);
    for (const letter of group) {
      const lastName = letter + '虚';
      const mask = createNameMasker([{ displayName: lastName, lastName, firstName: null }], reviewMaskOptions);
      for (const other of group) expect(mask(other + '虚').masked).toBe('〈作業者A〉');
    }
  });

  it('keeps roles and preceding kanji intact and limits one-character aliases to honorifics', () => {
    const staff = [...employees, { displayName: '原 夢', lastName: '原', firstName: '夢' }];
    const mask = createNameMasker(staff, reviewMaskOptions);
    expect(mask('斉藤が確認後斉藤さんに渡す').masked).toBe('〈作業者A〉が確認後〈作業者A〉さんに渡す');
    expect(mask('担当者さんと新人さん向け').masked).toBe('担当者さんと新人さん向け');
    expect(mask('原さんと夢くん、原君、原料').masked).toBe('〈作業者B〉さんと〈作業者B〉くん、〈作業者B〉君、原料');
    expect(createNameRedactor(staff)('原さんと夢くん')).toBe('原さんと夢くん');
  });

  it('masks unlisted names only with an honorific', () => {
    const mask = createNameMasker([], reviewMaskOptions);
    expect(mask('森田さん、森田くん、山川さん\n森田').masked).toBe('〈作業者A〉さん、〈作業者A〉くん、〈作業者B〉さん\n森田');
  });

  it('preserves offsets for supplementary characters and mixed aliases', () => {
    const text = '🔧𠮷川と斎藤 太郎、森田さん';
    const { masked, tokens } = createNameMasker(employees, reviewMaskOptions)(text);
    expect(masked).toBe('🔧〈作業者A〉と〈作業者B〉、〈作業者C〉さん');
    let restored = masked;
    for (const { start, end, label, original } of tokens.reverse()) {
      expect(masked.slice(start, end)).toBe(label);
      restored = restored.slice(0, start) + original + restored.slice(end);
    }
    expect(restored).toBe(text);
  });
});
