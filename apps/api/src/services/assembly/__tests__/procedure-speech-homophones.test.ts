import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { getSpeechHintWords, PROCEDURE_SPEECH_HINTS } from '../procedure-speech-hints.js';
import { PROCEDURE_SPEECH_HOMOPHONES } from '../procedure-speech-homophones.generated.js';
import { resolveDomainHomophones } from '../procedure-speech-homophones.js';

const entries = [{ word: '研削', reading: 'ケンサク', heard: ['検索', '健作'] }];

describe('resolveDomainHomophones', () => {
  it('replaces every occurrence and reports unique pairs', () => {
    expect(resolveDomainHomophones('検索と検索と健作', entries, [])).toEqual({
      text: '研削と研削と研削',
      replacements: [{ from: '検索', to: '研削' }, { from: '健作', to: '研削' }]
    });
  });
  it('returns no replacements for unchanged text', () => {
    expect(resolveDomainHomophones('検査', entries, [])).toEqual({ text: '検査', replacements: [] });
  });
  it('does not touch a heard surface inside a protected domain word', () => {
    expect(resolveDomainHomophones('検索結果と検索', entries, ['検索結果'])).toEqual({ text: '検索結果と研削', replacements: [{ from: '検索', to: '研削' }] });
  });
  it('replaces the longest heard surface first', () => {
    const e = [{ word: 'X', reading: 'ア', heard: ['検索'] }, { word: 'Y', reading: 'イ', heard: ['検索語'] }];
    expect(resolveDomainHomophones('検索語', e, []).text).toBe('Y');
  });
  it('does not cascade replacements', () => {
    const e = [{ word: '検索', reading: 'ア', heard: ['健作'] }, { word: '研削', reading: 'イ', heard: ['検索'] }];
    expect(resolveDomainHomophones('健作', e, []).text).toBe('検索');
  });
});

describe('generated homophones', () => {
  it.each(Object.keys(PROCEDURE_SPEECH_HOMOPHONES) as (keyof typeof PROCEDURE_SPEECH_HOMOPHONES)[])('%s is fresh', context => {
    const hash = createHash('sha256').update(PROCEDURE_SPEECH_HINTS[context]).digest('hex');
    expect(PROCEDURE_SPEECH_HOMOPHONES[context].sourceHash, 'hints changed: rerun scripts/generate-speech-homophones.ts').toBe(hash);
    const words = getSpeechHintWords(context);
    for (const entry of PROCEDURE_SPEECH_HOMOPHONES[context].entries) expect(words).toContain(entry.word);
  });
  it('grinding-chat maps 検索 to 研削', () => {
    const entry = PROCEDURE_SPEECH_HOMOPHONES['grinding-chat'].entries.find(e => e.word === '研削');
    expect(entry?.heard).toContain('検索');
    expect(entry?.heard).toEqual(expect.arrayContaining(['ケンサク', 'けんさく']));
  });
});
