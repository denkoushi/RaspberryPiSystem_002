import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { buildReadingIndex, speechCandidates } from '../procedure-speech-reading.js';

it('keeps the decision for each occurrence independent of the other occurrences', async () => {
  const index = await buildReadingIndex(new Set(['研削']));
  fc.assert(fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 3 }), schedule => {
    const heard = schedule.map(s => s ? '検索の予定' : '製番で検索して').join('、');
    const expected = schedule.map(s => s ? '研削の予定' : '製番で検索して').join('、');
    const { ranked, toScore } = speechCandidates(heard, index);
    expect(ranked[0].text).toBe(expected);
    expect(ranked).toHaveLength(2 ** schedule.length);
    expect(toScore).toHaveLength(0);
  }));
}, 15_000);
