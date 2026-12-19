import { createHash } from 'node:crypto';

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { containsReviewChange, reviewedText, reviewTextHash } from './procedureReviewText';

const base = {
  id: 'item', pageIndex: 0, elementId: 'field', elementTextHash: 'a'.repeat(64),
  note: '確認', options: null, outcome: null, outcomeText: null
};

const applied = (before: string, item: { before: string; after: string }) => ({ before, after: before.replace(item.before, item.after) });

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

  it('tracks the rewritten occurrence even when another line already has the replacement', () => {
    const before = 'みる\n見る';
    const item = { ...base, kind: 'REWRITE' as const, anchor: 'みる', before: 'みる', after: '見る',
      elementTextHash: reviewTextHash(before) };
    expect(containsReviewChange('見る\n見る', item, null, applied(before, item))).toBe(true);
    expect(containsReviewChange('確認する\n見る', item, null, applied(before, item))).toBe(false);
    expect(containsReviewChange('見る\n確認する', item, null, applied(before, item))).toBe(true);
    expect(containsReviewChange('見る。\n見る', item, null, applied(before, item))).toBe(true);
  });

  it('keeps a rewrite accepted when other text on the same line is edited', () => {
    const before = '手順をみる';
    const item = { ...base, kind: 'REWRITE' as const, anchor: 'みる', before: 'みる', after: '見る',
      elementTextHash: reviewTextHash(before) };
    expect(containsReviewChange('手順を見る。', item, null, applied(before, item))).toBe(true);
    expect(containsReviewChange('手順の見る', item, null, applied(before, item))).toBe(true);
    expect(containsReviewChange('手順を確認する。', item, null, applied(before, item))).toBe(false);
    const twice = '手順をみる\n図を見る';
    const other = { ...item, elementTextHash: reviewTextHash(twice) };
    expect(containsReviewChange('手順を確認する\n図を見る', other, null, applied(twice, other))).toBe(false);
    expect(containsReviewChange('手順を確認する。図を見る', item, null, applied(before, item))).toBe(false);
    expect(containsReviewChange('手順を見る。\n図を見る', other, null, applied(twice, other))).toBe(true);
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
