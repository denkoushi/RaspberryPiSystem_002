import { describe, expect, it } from 'vitest';
import { createNameMasker, reviewMaskOptions } from './procedure-review-names.js';
import { buildProcedureReviewPrompt, validateReviewItems } from './procedure-review.prompt.js';

const source = '𠮷川が確認\n確認\n寸法１２．５\n山川が測る\n幅10mm\n紙面の作業者A';
const prompt = buildProcedureReviewPrompt({
  name: '山川の手順書',
  headings: ['吉川が確認', '寸法'],
  elements: [{ id: 'private-id', text: source }, { id: 'second', text: '山川が指示し、山川太郎が確認' }],
  mask: createNameMasker([
    { displayName: '山川 太郎', lastName: '山川', firstName: '太郎' },
    { displayName: '吉川 花子', lastName: '吉川', firstName: '花子' }
  ], reviewMaskOptions)
});

const question = { kind: 'QUESTION', field: '欄1', anchor: '寸法', note: 'どこで測る？' };
const rewrite = { ...question, kind: 'REWRITE', anchor: '〈作業者A〉が測る', before: '〈作業者A〉が測る', after: '〈作業者A〉が測定する' };
const add = { ...question, kind: 'ADD', after: '測定値を記録する' };
const decide = { ...question, kind: 'DECIDE', options: ['測る', '測らない'] };
const validate = (...items: unknown[]) => validateReviewItems(JSON.stringify({ items }), prompt.fields, 1)!;

describe('procedure review prompt', () => {
  it('only exposes masked content and local numbers', () => {
    expect(prompt.modelInput).not.toMatch(/private-id|山川|吉川|𠮷川/);
    expect(prompt.modelInput).toContain('[欄1]\n〈作業者B〉が確認');
    expect(prompt.promptVersion).toMatch(/^[0-9a-f]{12}$/);
  });

  it('rejects unusable envelopes separately from empty results', () => {
    for (const raw of ['{', 'null', '{"items":{}}']) {
      expect(validateReviewItems(raw, prompt.fields, 1)).toBeNull();
    }
    expect(validate()).toEqual({ items: [], rejected: {}, returnedCount: 0 });
  });

  it.each([
    ['invalid_kind', { ...question, kind: 'OTHER' }],
    ['invalid_field', { ...question, field: '欄3' }],
    ['invalid_anchor', { ...question, anchor: '確認\n確認' }],
    ['invalid_anchor', { ...question, anchor: '' }],
    ['anchor_not_unique', { ...question, anchor: '確認' }],
    ['anchor_not_unique', { ...question, anchor: '不足' }],
    ['anchor_not_unique', { ...question, anchor: '者A〉が測る' }],
    ['anchor_not_unique', { ...question, field: '欄2', anchor: '〈作業者A〉が' }],
    ['invalid_note', { ...question, note: ' ' }],
    ['invalid_after', { ...add, after: null }],
    ['invalid_before', { ...rewrite, before: '' }],
    ['before_not_unique', { ...rewrite, before: '確認' }],
    ['unchanged', { ...rewrite, after: rewrite.before }],
    ['label_mismatch', { ...rewrite, after: '〈作業者A〉と〈作業者A〉が測る' }],
    ['invalid_options', { ...decide, options: ['測る', ' '] }],
    ['invalid_options', { ...decide, options: ['測る'] }],
    ['new_number', { ...add, after: '一般例 15\n16' }],
    ['new_number', { ...decide, options: ['１２', '測らない'] }],
    ['unknown_label', { ...question, note: '〈作業者C〉は？' }],
    ['unknown_label', { ...decide, options: ['〈作業者C〉', '〈作業者B〉'] }],
    ['new_number', { ...add, after: '締付トルク10N・m' }],
    ['new_number', { ...add, after: '回転数999［要記入: 担当］' }],
    ['new_number', { ...question, note: '回転数は999で固定' }],
    ['internal_reference', { ...question, note: '参照K17です' }],
    ['internal_reference', { ...add, after: 'R5・R6' }],
    ['internal_reference', { ...question, note: '一般例（Ｋ１７参照）' }],
    ['new_number', { ...rewrite, anchor: '0mm', before: '0mm', after: '10mm' }],
    ['new_number', { ...add, after: '-10mm' }],
    ['new_number', { ...add, after: '10 cm' }],
    ['internal_reference', { ...decide, options: ['専門知識', '確認'] }]
  ] as const)('rejects %s', (reason, item) => {
    expect(validate(item)).toEqual({ items: [], rejected: { [reason]: 1 }, returnedCount: 1 });
  });

  it('restores original quotes, notes, replacements and options', () => {
    const result = validate(
      { ...rewrite, anchor: '〈作業者B〉が確認', note: '〈作業者B〉が担当' },
      { ...add, after: '12.5\n一般例 16\n［要記入: 2段目］\n[要記入: 3段目]' },
      { ...decide, options: ['〈作業者A〉', '〈作業者B〉'] }, question
    );
    expect(result.rejected).toEqual({});
    expect(result.items).toHaveLength(4);
    expect(result.items[0]).toMatchObject({
      anchor: '山川が測る', before: '山川が測る', after: '山川が測定する', note: '𠮷川が担当'
    });
    expect(result.items[2].options).toEqual(['山川', '𠮷川']);
    for (const item of result.items) expect(source.split(item.anchor)).toHaveLength(2);
  });

  it('allows existing units, placeholders and list markers', () => {
    const after = '10mm\n10 mm\n［要記入: 回転数 例 999］\n[要記入 999]\n1. 〜\n2. 〜\n３．記録\n(4) 確認\n① 測定';
    expect(validate({ ...add, after }).rejected).toEqual({});
  });

  it('uses the quote spelling for rewrites and the first scoped spelling for other text', () => {
    const result = validate(
      { ...rewrite, field: '欄2', before: '〈作業者A〉が確認', after: '〈作業者A〉Bが点検', note: '〈作業者A〉の確認' },
      { ...decide, field: '欄2', anchor: '指示', options: ['〈作業者B〉', '作業者A'] },
      { ...add, after: '作業者Aと〈作業者A〉' }
    );
    expect(result.items[0]).toMatchObject({
      anchor: '山川太郎が確認', before: '山川太郎が確認', after: '山川太郎Bが点検', note: '山川の確認'
    });
    expect(result.items[1].options).toEqual(['𠮷川', '作業者A']);
    expect(result.items[2].after).toBe('作業者Aと山川');
  });

  // 1つの欄の原文に、引用と置換前をそろえた直しを1件だけ当てる。
  const rewriteOne = (
    text: string, anchor: string, after: string,
    names: Parameters<typeof createNameMasker>[0] = []
  ) => {
    const page = buildProcedureReviewPrompt({
      name: '', headings: [], elements: [{ id: 'field', text }], mask: createNameMasker(names, reviewMaskOptions)
    });
    return validateReviewItems(JSON.stringify({ items: [
      { ...rewrite, field: '欄1', anchor, before: anchor, after }
    ] }), page.fields, 1)!;
  };

  it('does not let a label already printed on the page stand for a masked name', () => {
    const result = rewriteOne('〈作業者A〉が確認\n山川が測る', '〈作業者A〉が確認', '〈作業者A〉が点検',
      [{ displayName: '山川 太郎', lastName: '山川', firstName: '太郎' }]);
    expect(result.items).toEqual([]);
    expect(result.rejected).toEqual({ unknown_label: 1 });
  });

  it('checks knowledge numbers only in the proposed text', () => {
    expect(rewriteOne('R5で確認', '確認', '点検').rejected).toEqual({});
    expect(rewriteOne('R5で確認', '確認', 'K17で点検').rejected).toEqual({ internal_reference: 1 });
  });

  it('rejects a knowledge number formed at the rewrite boundary', () => {
    expect(rewriteOne('番号17を確認', '番号', 'K').rejected).toEqual({ internal_reference: 1 });
    expect(rewriteOne('K17と番号17を確認', '番号', 'K').rejected).toEqual({ internal_reference: 1 });
    expect(rewriteOne('K17と番号17を確認', 'K17と番号', '次にK').rejected).toEqual({ internal_reference: 1 });
    expect(rewriteOne('K 17を確認', 'K ', 'K').rejected).toEqual({ internal_reference: 1 });
    expect(rewriteOne('K17の後に確認', '確認', '点検').rejected).toEqual({});
    expect(rewriteOne('AK17を確認', 'A', '次に').rejected).toEqual({ internal_reference: 1 });
    expect(rewriteOne('K17を確認', 'を確認', 'を点検').rejected).toEqual({});
  });

  it('keeps different questions and choices at the same anchor', () => {
    expect(validate(question, { ...question, note: 'いつ？' }, decide,
      { ...decide, options: ['朝', '夕'] }).items).toHaveLength(4);
  });

  it('limits headings by length and keeps the prompt version independent of knowledge', () => {
    const headings = [...Array(65).fill('短'), '末尾' + '長'.repeat(2000)];
    const other = buildProcedureReviewPrompt({
      name: '', headings, elements: [{ id: 'field', text: 'タップ' }], mask: createNameMasker([], reviewMaskOptions)
    });
    expect(other.modelInput.split('文書全体の見出し\n')[1].split('\n\n専門知識')[0]).toBe(headings.join('\n').slice(0, 2000));
    expect(other.knowledgeIds).not.toEqual(prompt.knowledgeIds);
    expect(other.promptVersion).toBe(prompt.promptVersion);
  });

  it('deduplicates proposals and independently caps questions and remaining items', () => {
    const anchors = ['寸法', '寸法１', '寸法１２', '寸法１２．'];
    const additions = Array.from({ length: 9 }, (_, i) => ({ ...add, after: '記録' + '欄'.repeat(i) }));
    const result = validate(...anchors.map(anchor => ({ ...question, anchor })), question, ...additions);
    expect(result.items).toHaveLength(11);
    expect(result.rejected).toEqual({ duplicate: 1, limit_exceeded: 2 });
  });
});
