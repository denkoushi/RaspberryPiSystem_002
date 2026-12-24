import { createHash } from 'node:crypto';

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { containsReviewChange, reviewedText, reviewTextHash } from './procedureReviewText';

const base = {
  id: 'item', pageIndex: 0, elementId: 'field', elementTextHash: 'a'.repeat(64),
  note: '確認', options: null, outcome: null, outcomeText: null
};

describe('procedure review text', () => {
  it('matches the server SHA-256 for exact UTF-8 text without Web Crypto', () => {
    fc.assert(fc.property(fc.string({ unit: 'grapheme' }), text => {
      expect(reviewTextHash(text)).toBe(createHash('sha256').update(text).digest('hex'));
    }), { examples: [[''], ['作業者A\r\n🔴  '], ['あ'.repeat(10000)], ['a'.repeat(56)], ['a'.repeat(64)]] });
  });

  it('replaces only a unique before, treating replacement characters literally', () => {
    fc.assert(fc.property(fc.string(), fc.string(), (left, right) => {
      const item = { ...base, kind: 'REWRITE' as const, anchor: '見出し', before: 'ああ', after: '$&' };
      expect(reviewedText(left + 'ああ' + right, item)).toBe(left + '$&' + right);
      expect(reviewedText(left + 'あああ' + right, item)).toBeNull();
      expect(reviewedText(left + right, item)).toBeNull();
    }));
  });

  it('keeps an accepted rewrite through later edits until the field returns to the reviewed text', () => {
    const before = '準備\n手順をみる\n記録';
    const item = { ...base, kind: 'REWRITE' as const, anchor: 'みる', before: 'みる', after: '見る',
      elementTextHash: reviewTextHash(before) };
    expect(containsReviewChange('準備\n手順を見る\n記録', item)).toBe(true);
    expect(containsReviewChange('段取り\n手順を見る\n記録する', item)).toBe(true);
    expect(containsReviewChange('段取り\n記録する', item)).toBe(true);
    expect(containsReviewChange(before, item)).toBe(false);
  });

  it('does not add a second decision even when the first one has no space after the colon', () => {
    const item = { ...base, kind: 'DECIDE' as const, anchor: '順序', before: null, after: null, options: ['先に記録', '後で記録'] };
    expect(reviewedText('順序を決める\n→決定:先に記録', item, '後で記録')).toBeNull();
    expect(reviewedText('順序を決める', item, '後で記録')).toBe('順序を決める\n→決定: 後で記録');
  });

  it('inserts after the whole quoted line only if the quote is unique', () => {
    const item = { ...base, kind: 'ADD' as const, anchor: '準備', before: null, after: '追加' };
    expect(reviewedText('準備する\n次へ', item)).toBe('準備する\n追加\n次へ');
    expect(reviewedText('準備する\n準備', item)).toBeNull();
    expect(reviewedText('次へ', item)).toBeNull();
  });
});
