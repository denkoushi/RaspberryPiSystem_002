import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { buildReadingIndex, speechCandidates } from '../procedure-speech-reading.js';

it('keeps the decision for each occurrence independent of the other occurrences', async () => {
  const index = await buildReadingIndex(new Set(['研削', '検索']));
  fc.assert(fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 3 }), schedule => {
    const heard = schedule.map(s => s ? 'ケンサクの予定' : '製番でケンサクして').join('、');
    const expected = schedule.map(s => s ? '研削の予定' : '製番でケンサクして').join('、');
    const { ranked, chosen, toScore } = speechCandidates(heard, index);
    expect(chosen.text).toBe(expected);
    expect(ranked).toHaveLength(3 ** schedule.length);
    expect(toScore).toHaveLength(schedule.every(Boolean) ? 0 : 3 ** schedule.filter(s => !s).length);
  }));
}, 15_000);
