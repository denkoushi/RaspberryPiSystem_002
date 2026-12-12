import { describe, expect, it } from 'vitest';

import { REPETITION_LOOP_COVERAGE, repetitionCoverage } from '../procedure-speech-repetition.js';

describe('repetitionCoverage', () => {
  it('flags the Whisper loop heard on the grinding Xperia on 2026-12-12', () => {
    const loop = '一つ目の内容は、数値が分からないとき、数値が分からないとき、数値が分からないときは、数値が分からないときが分からないとき、数値が分からないとき出すべきをしていま';
    expect(repetitionCoverage(loop)).toBeGreaterThanOrEqual(REPETITION_LOOP_COVERAGE);
  });
  it.each([
    '今日の研削の予定は?',
    '一つ目の内容は、えーと、数値が分からないとき、数値が分からないときに、出すべき書類を探しています。',
    'ジプシーという言葉は特にロマ人以外の人たちの間でひどく使われていますが否定的な固定観念やロマ人に対する不正確な認識と結びついているため往々にして不快な言葉とみなされます',
    '研削の着と完の件数、研削の着と完の件数を教えて',
    ''
  ])('does not flag normal speech: %s', text => {
    expect(repetitionCoverage(text)).toBeLessThan(REPETITION_LOOP_COVERAGE);
  });
});
