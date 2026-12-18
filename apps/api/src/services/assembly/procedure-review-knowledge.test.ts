import { describe, expect, it } from 'vitest';
import { PROCEDURE_REVIEW_KNOWLEDGE } from './procedure-review-knowledge.data.js';
import { selectReviewKnowledge } from './procedure-review-knowledge.js';

describe('selectReviewKnowledge', () => {
  it('prioritizes the scoped body over the same document headings', () => {
    const headings = ['加工原点', '治具'];
    const select = (text: string) => selectReviewKnowledge({ headings, text }).sectionIds;
    expect(select('')).toEqual(['K17', 'R12']);
    expect(select('バイスの締め付けと口金')).toEqual(['K17', 'R12', 'K05', 'K21']);
    expect(select('タップの下穴とねじ')).toEqual(['K17', 'R12', 'K09', 'R7']);
  });

  it('breaks ties by body hits, counts each key once and follows only explicit references', () => {
    const result = selectReviewKnowledge({ headings: ['加工原点 基準 治具'], text: '治具 材質' }, 20000);
    expect(result.sectionIds).toEqual(['K17', 'R12', 'K05', 'K08', 'K06', 'R5', 'R6', 'R2']);
  });

  it('keeps only the required sections even below their combined size', () => {
    const base = selectReviewKnowledge({ headings: [], text: '' });
    for (const budget of [0, base.text.length - 3, base.text.length]) {
      expect(selectReviewKnowledge({ headings: [], text: '治具' }, budget)).toEqual(base);
    }
  });

  it('keeps all 23 section headings in the source text', () => {
    expect(PROCEDURE_REVIEW_KNOWLEDGE).toHaveLength(23);
    for (const { id, text } of PROCEDURE_REVIEW_KNOWLEDGE) expect(text.startsWith('[' + id + ' ')).toBe(true);
  });
});
