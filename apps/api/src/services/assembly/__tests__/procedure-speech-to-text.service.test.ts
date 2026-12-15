import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../config/env.js';
import { logger } from '../../../lib/logger.js';
import { createHttpSpeechToTextAdapter, HttpSpeechToTextAdapter } from '../../inference/adapters/http-speech-to-text.adapter.js';
import * as inferenceRuntime from '../../inference/inference-runtime.js';
import { SpeechToTextUpstreamError, type SpeechToTextPort } from '../../inference/ports/speech-to-text.port.js';
import * as runtimeController from '../../inference/runtime/get-local-llm-runtime-controller.js';
import { median } from '../../part-measurement/self-inspection-reduction/reduction-stats.js';
import * as hints from '../procedure-speech-hints.js';
import * as reading from '../procedure-speech-reading.js';
import * as vocabulary from '../procedure-speech-vocabulary.js';
import { getSpeechIndex, refreshSpeechVocabulary } from '../procedure-speech-vocabulary.js';
import type { SpeechSentenceScorer } from '../procedure-speech-rescorer.js';
import { ProcedureSpeechToTextService } from '../procedure-speech-to-text.service.js';

const audio = Buffer.from('private audio');
const signal = new AbortController().signal;
let port: SpeechToTextPort;
let service: ProcedureSpeechToTextService;
beforeEach(() => {
  port = { isHealthy: vi.fn().mockResolvedValue(true), transcribe: vi.fn().mockResolvedValue('  棚に戻す。  ') };
  service = new ProcedureSpeechToTextService(port);
});
afterEach(() => { env.PROCEDURE_SPEECH_TO_TEXT_ENABLED = false; env.PROCEDURE_SPEECH_TO_TEXT_HINTS_ENABLED = true; vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('procedure speech to text service', () => {
  it.each(['procedure-assembly', 'procedure-grinding', 'kiosk-navigation', 'grinding-chat'] as const)('sends the allowlisted %s vocabulary', async key => {
    await service.transcribe(audio, 'audio/webm', signal, key);
    expect(port.transcribe).toHaveBeenCalledExactlyOnceWith(audio, 'audio/webm', signal, hints.PROCEDURE_SPEECH_HINTS[key]);
  });
  it.each([undefined, '', 'unknown', 'toString', '__proto__'])('omits hints for %j', async key => {
    await service.transcribe(audio, 'audio/webm', signal, key);
    expect(port.transcribe).toHaveBeenCalledExactlyOnceWith(audio, 'audio/webm', signal, undefined);
  });
  it.each(['procedure-assembly', 'procedure-grinding', 'kiosk-navigation', 'grinding-chat'])('omits %s hints when the kill switch is off', async key => {
    env.PROCEDURE_SPEECH_TO_TEXT_HINTS_ENABLED = false;
    await service.transcribe(audio, 'audio/webm', signal, key);
    expect(port.transcribe).toHaveBeenCalledExactlyOnceWith(audio, 'audio/webm', signal, undefined);
  });
  it('continues without hints and does not log hint-building failures', async () => {
    const log = vi.spyOn(logger, 'warn');
    vi.spyOn(hints, 'toWhisperPrompt').mockImplementation(() => { throw new Error('private hint'); });
    await expect(service.transcribe(audio, 'audio/webm', signal, 'procedure-grinding')).resolves.toEqual({ text: '棚に戻す。' });
    expect(port.transcribe).toHaveBeenCalledExactlyOnceWith(audio, 'audio/webm', signal, undefined);
    expect(log).not.toHaveBeenCalled();
  });
  describe('homophone resolution', () => {
    const flushScoring = () => new Promise<void>(resolve => setImmediate(resolve));
    afterEach(async () => {
      // 途中で assertion が失敗しても setImmediate と採点の finally を走らせる。
      if (vi.isFakeTimers()) await vi.runAllTimersAsync();
      else await flushScoring();
    });
    const event = 'assembly_procedure_speech_homophone_candidate';
    const scored = 'assembly_procedure_speech_homophone_scored';
    const words = ['研削', '機械課', '組立1課', '製番', '伝票', '検査'];
    let index: reading.ReadingIndex;
    beforeAll(async () => {
      index = await reading.buildReadingIndex(new Set(words));
    });
    const favour = (needle: string) => vi.fn(async (sentences: readonly string[]) => sentences.map(t => (t.includes(needle) ? -1 : -5)));
    const say = (text: string, key?: string, scorer: SpeechSentenceScorer | null = favour('研削')) => {
      vi.mocked(port.transcribe).mockResolvedValue(text);
      return new ProcedureSpeechToTextService(port, scorer, () => index).transcribe(audio, 'audio/webm', signal, key);
    };
    it('reports the uncorrected words before returning the correction', async () => {
      vi.mocked(port.transcribe).mockResolvedValue(' 今日の検索の予定は ');
      const onHeard = vi.fn();
      const result = await new ProcedureSpeechToTextService(port, favour('研削'), () => index)
        .transcribe(audio, 'audio/webm', signal, 'grinding-chat', onHeard);
      expect(result.text).toBe('今日の研削の予定は');
      expect(onHeard).toHaveBeenCalledExactlyOnceWith('今日の検索の予定は');
    });
    it('corrects the schedule without scoring and logs the candidates and prior decision', async () => {
      const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
      const scorer = vi.fn().mockRejectedValue(new Error('unavailable'));
      const expected = {
        text: '今日の研削の予定は',
        alternatives: [{ text: '今日の検索の予定は', replacements: [{ from: '研削', to: '検索' }] }]
      };
      expect(await say('今日の検索の予定は', 'grinding-chat', scorer)).toEqual(expected);
      await flushScoring();
      expect(scorer).not.toHaveBeenCalled();
      const pair = { start: 3, from: '検索', to: '研削' };
      expect(info).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        context: 'grinding-chat', replacements: [pair], chosen: 'replaced', chosenReplacements: [pair],
        decisionStage: 'prior', priorMargin: 6, matchMs: expect.any(Number), wordCount: 6, recognitionMs: expect.any(Number)
      }), 'assembly_procedure_speech_homophone_candidate');
      expect(await say('今日の検索の予定は', 'grinding-chat', null)).toEqual(expected);
    });
    it('keeps a weak match while scoring in the background', async () => {
      const scorer = favour('研削');
      expect(await say('製番で検索して', 'grinding-chat', scorer)).toEqual({
        text: '製番で検索して',
        alternatives: [{ text: '製番で研削して', replacements: [{ from: '検索', to: '研削' }] }]
      });
      await flushScoring();
      expect(scorer).toHaveBeenCalledOnce();
    });
    it('decides repeated words independently and describes each alternative from the chosen text', async () => {
      const scorer = favour('検索');
      expect(await say('検索の予定を製番で検索して', 'grinding-chat', scorer)).toEqual({
        text: '研削の予定を製番で検索して',
        alternatives: [
          { text: '検索の予定を製番で検索して', replacements: [{ from: '研削', to: '検索' }] },
          { text: '研削の予定を製番で研削して', replacements: [{ from: '検索', to: '研削' }] }
        ]
      });
      await flushScoring();
      expect(scorer).toHaveBeenCalledOnce();
    });
    const negatives = [
      '製番の検索', '伝票の検索', '検索は何件', '図面の検索はどうやるの', '検索', '検索の方法は',
      '製番の検索の方法を教えて', '検索の仕方を教えて', '製番で検索して', '品番で検索できる?',
      '図面を検索して見せて', '履歴を検索できる?', '検索して'
    ];
    it.each(negatives)('keeps %s with alternatives and requests a score', async heard => {
      const scorer = favour('検索');
      const result = await say(heard, 'grinding-chat', scorer);
      expect(result.text).toBe(heard);
      expect(result.alternatives?.map(c => c.text)).toContain(heard.replace('検索', '研削'));
      await flushScoring();
      expect(scorer).toHaveBeenCalledOnce();
    });
    it('reserves a position for stronger evidence late in the question', async () => {
      expect((await say('検索、検索、検索、検索の予定', 'grinding-chat')).text).toBe('検索、検索、検索、研削の予定');
    });
    it.each([
      ['機械化の最近の不適合3件', '機械課の最近の不適合3件', '機械課'],
      ['機械化を進める', '機械課を進める', '機械化']
    ])('scores the entire compound in %s', async (heard, candidate, preferred) => {
      const scorer = favour(preferred);
      const result = await say(heard, 'grinding-chat', scorer);
      await flushScoring();
      expect(scorer).toHaveBeenCalledExactlyOnceWith([heard, candidate], expect.any(AbortSignal));
      expect(result.text).toBe(heard);
    });
    it('scores each business word for an ambiguous kana reading', async () => {
      const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
      const ambiguous = await reading.buildReadingIndex(new Set(['研削', '検索']));
      const scorer = favour('検索');
      vi.mocked(port.transcribe).mockResolvedValue('ケンサク');
      const result = await new ProcedureSpeechToTextService(port, scorer, () => ambiguous).transcribe(audio, 'audio/webm', signal, 'grinding-chat');
      expect(result.text).toBe('ケンサク');
      expect(result.alternatives).toContainEqual({ text: '検索', replacements: [{ from: 'ケンサク', to: '検索' }] });
      expect(result).not.toHaveProperty('scoreMargin');
      expect(info).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        decisionStage: 'uncertain', priorMargin: 2, heard: 'ケンサク', returned: 'ケンサク',
        voiceTurnId: expect.any(String), chosenReplacements: []
      }), event);
      const { voiceTurnId } = info.mock.calls[0][0] as unknown as { voiceTurnId: string };
      await flushScoring();
      expect(scorer).toHaveBeenCalledExactlyOnceWith(['ケンサク', '研削', '検索'], expect.any(AbortSignal));
      expect(info).toHaveBeenLastCalledWith(expect.objectContaining({
        voiceTurnId, scoreMargin: 4, scoringMs: expect.any(Number), agreed: false,
        llmReplacements: [{ start: 0, from: 'ケンサク', to: '検索' }]
      }), scored);
    });
    it('keeps the transcript before loading, on first failure and with an empty index', async () => {
      const scorer = favour('研削');
      vi.mocked(port.transcribe).mockResolvedValue('検索');
      const transcribe = () => new ProcedureSpeechToTextService(port, scorer).transcribe(audio, 'audio/webm', signal, 'grinding-chat');
      expect(await transcribe()).toEqual({ text: '検索' });
      const fail = async () => { throw new Error('db unavailable'); };
      await refreshSpeechVocabulary(fail);
      expect(await transcribe()).toEqual({ text: '検索' });
      await refreshSpeechVocabulary(async () => new Set());
      expect(await transcribe()).toEqual({ text: '検索' });
      await flushScoring();
      expect(scorer).not.toHaveBeenCalled();
      await refreshSpeechVocabulary(async () => new Set(words));
      const previous = getSpeechIndex();
      await refreshSpeechVocabulary(fail);
      expect(getSpeechIndex()).toBe(previous);
      expect((await transcribe()).text).toBe('検索');
      await flushScoring();
    });
    it('learns only confirmed spellings and does not generalize from frequent grinding questions', async () => {
      const alternatives = [{ text: '検索', replacements: [] }];
      const turns = [
        ...Array.from({ length: 180 }, (_, i) => ({
          id: String(i), alternatives, homophoneRephrase: true,
          questionText: ['今日の研削の予定は', 'この製番の研削は終わった', '明日の研削は何件ある',
            '伝票の研削の進捗', '研削の着の件数は', '研削の担当は'][i % 6]
        })),
        { questionText: '機械課に連絡', alternatives, homophoneRephrase: true },
        { questionText: '機械課で確認', alternatives },
        { questionText: '機械課の手順', alternatives: null },
        { questionText: '機械課に相談', alternatives: [], homophoneRephrase: true },
        { questionText: '研削の方法は', alternatives: { candidates: alternatives, llmText: '検索の方法は' } }
      ];
      await refreshSpeechVocabulary(async () => new Set(words),
        { procedureSpeechVoiceTurn: { findMany: async () => turns } } as never);
      const decide = (text: string) => reading.speechCandidates(text, getSpeechIndex()!);
      for (const text of negatives) expect(decide(text).chosen.text).toBe(text);
      expect(decide('今日の検索の予定は').chosen.text).toBe('今日の研削の予定は');
      expect(decide('検索の方法は').toScore).toHaveLength(0);
      expect(decide('機械化に連絡').chosen.text).toBe('機械課に連絡');
      for (const text of ['機械化で確認', '機械化の手順', '機械化に相談']) {
        expect(decide(text).chosen.text).toBe(text);
        expect(decide(text).toScore).toHaveLength(2);
      }
    });
    it('skips the correction when matching takes longer than 0.1 seconds', async () => {
      const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
      let now = 0;
      vi.spyOn(performance, 'now').mockImplementation(() => (now += 200));
      const scorer = favour('研削');
      expect(await say('今日の検索の予定は?', 'grinding-chat', scorer)).toEqual({ text: '今日の検索の予定は?' });
      await flushScoring();
      expect(scorer).not.toHaveBeenCalled();
      expect(info).toHaveBeenCalledWith(expect.objectContaining({ chosen: 'skipped', matchMs: 200 }), 'assembly_procedure_speech_homophone_candidate');
    });
    it('never turns kana verbs and particles into a business word', async () => {
      const verbIndex = await reading.buildReadingIndex(new Set(['取手', '研削']));
      const match = reading.matchReadings('措置をとっていました', verbIndex);
      expect(match.pairs).toEqual([]);
    });
    it('matches IPADIC spellings outside the vocabulary and unifies rephrases from the saved table', () => {
      expect(index).not.toHaveProperty('tokenizer');
      expect(reading.speechCandidates('献策の予定', index).chosen.text).toBe('研削の予定');
      for (const text of ['研削', '検索', '献策']) {
        const match = reading.matchReadings(text, index, true);
        expect(match.render(match.pairs)).toBe('ケンサク');
      }
    });
    it('scores an unknown katakana word in the background', async () => {
      const scorer = favour('研削');
      expect((await say('製番でケンサクして', 'grinding-chat', scorer)).text).toBe('製番でケンサクして');
      await flushScoring();
      expect(scorer).toHaveBeenCalledExactlyOnceWith(['製番でケンサクして', '製番で研削して'], expect.any(AbortSignal));
    });
    it('still offers a longer business word when a shorter one is also in the vocabulary', async () => {
      const wide = await reading.buildReadingIndex(new Set(['機械', '機械課', '研削', '研削盤']));
      expect(reading.matchReadings('機械化の最近の不適合3件', wide).pairs).toEqual([{ start: 0, from: '機械化', to: '機械課' }]);
      expect(reading.matchReadings('研削版の予定', wide).pairs).toEqual([{ start: 0, from: '研削版', to: '研削盤' }]);
    });
    it('offers a same-reading business word even when the heard word is a business word too', async () => {
      const both = await reading.buildReadingIndex(new Set(['研削', '検索']));
      expect(reading.matchReadings('今日の検索の予定', both).pairs).toEqual([{ start: 3, from: '検索', to: '研削' }]);
    });
    it('keeps the other vocabulary sources when one table fails', async () => {
      const db = new Proxy({}, { get: (_, model) => ({ findMany: async (args: { select: Record<string, true> }) => {
        if (model === 'machine') throw new Error('private');
        return model === 'employee' && 'section' in args.select ? [{ section: '機械課' }] : [];
      } }) });
      const found = await vocabulary.readSpeechVocabulary(db as never);
      expect(found.has('機械課')).toBe(true);
      expect(found.has('研削')).toBe(true);
    });
    it.each([
      ['今日のけんさくの予定は', [{ from: 'けんさく', to: '研削' }]],
      ['けんさく工程の今週の予定', [{ from: 'けんさく', to: '研削' }]],
      ['でんぴょうをけんさくして', [{ from: 'でんぴょう', to: '伝票' }, { from: 'けんさく', to: '研削' }]],
      ['きかいかの不適合', [{ from: 'きかいか', to: '機械課' }]]
    ])('offers business words for hiragana in %s', async (heard, pairs) => {
      expect(reading.matchReadings(heard, index).pairs.map(({ from, to }) => ({ from, to }))).toEqual(pairs);
    });
    it('protects exact business terms while replacing other occurrences on token boundaries', async () => {
      const protectedIndex = await reading.buildReadingIndex(new Set(['研削', '検索結果', '組立1課', '機械課', '機械化1課']));
      const match = reading.matchReadings('検索結果と検索と機械化1課', protectedIndex);
      expect(match.render(match.pairs)).toBe('検索結果と研削と機械化1課');
    });
    it('matches one sentence in under 5 ms excluding dictionary and index construction', () => {
      // 初回は JIT 前で CI の遅い機械では揺れるので、温めてから測った中央値で判定する。
      const text = '今日の検索の予定は';
      for (let i = 0; i < 5; i += 1) reading.matchReadings(text, index);
      const samples: number[] = [];
      let result = reading.matchReadings(text, index);
      for (let i = 0; i < 21; i += 1) {
        const start = performance.now();
        result = reading.matchReadings(text, index);
        samples.push(performance.now() - start);
      }
      const middle = median(samples);
      console.info('matchMs', middle);
      expect(result.pairs).toEqual([{ start: 3, from: '検索', to: '研削' }]);
      expect(middle).toBeLessThan(5);
    });
    it.each(['組立1課の予定', '検査の進捗は?', '研削の着の件数は?'])('does not score %s', async text => {
      const scorer = favour('研削');
      const result = await say(text, 'grinding-chat', scorer);
      expect(result).toEqual({ text });
      await flushScoring();
      expect(scorer).not.toHaveBeenCalled();
    });
    const prior = { text: '検索', alternatives: [{ text: '研削', replacements: [{ from: '検索', to: '研削' }] }] };
    it.each([
      ['rejects', vi.fn().mockRejectedValue(new Error('private text')), 'failed'],
      ['is missing', null, 'unavailable'],
      ['returns tied scores', vi.fn().mockResolvedValue([0, 0]), 'tie'],
      ['returns an invalid result', vi.fn().mockResolvedValue([Number.NaN, 1]), 'failed']
    ] as const)('keeps the prior when the scorer %s', async (_name, scorer, reason) => {
      const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
      expect(await say('検索', 'grinding-chat', scorer as SpeechSentenceScorer | null)).toEqual(prior);
      await flushScoring();
      expect(info).toHaveBeenCalledWith(expect.objectContaining({ reason, scoringMs: expect.any(Number) }), scored);
    });
    it('returns before slow scoring starts and skips a second turn while it runs', async () => {
      vi.useFakeTimers({ toFake: ['performance', 'setImmediate', 'setTimeout', 'clearTimeout'] });
      const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
      const scorer = vi.fn(() => new Promise<number[]>(resolve => setTimeout(() => resolve([-5, -1]), 1200)));
      expect(await say('検索', 'grinding-chat', scorer)).toEqual(prior);
      expect(scorer).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(0);
      expect(scorer).toHaveBeenCalledOnce();
      expect(await say('検索', 'grinding-chat', scorer)).toEqual(prior);
      expect(info).toHaveBeenCalledWith(expect.objectContaining({ reason: 'skipped' }), scored);
      await vi.advanceTimersByTimeAsync(1200);
      expect(scorer).toHaveBeenCalledOnce();
      expect(info).toHaveBeenCalledTimes(4);
      expect(info).toHaveBeenLastCalledWith(expect.objectContaining({ agreed: false, scoreMargin: 4, scoringMs: 1200 }), scored);
    });
    it('logs a timeout after returning the prior', async () => {
      vi.useFakeTimers({ toFake: ['performance', 'setImmediate', 'setTimeout', 'clearTimeout'] });
      const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
      const scorer = vi.fn((_s: readonly string[], sig: AbortSignal) => new Promise<number[]>((_r, reject) => sig.addEventListener('abort', () => reject(new Error('x')))));
      expect(await say('検索', 'grinding-chat', scorer)).toEqual(prior);
      await vi.advanceTimersByTimeAsync(1500);
      expect(info).toHaveBeenCalledWith(expect.objectContaining({ reason: 'timeout', scoringMs: expect.any(Number) }), scored);
    });
    it('keeps the heard text and expresses every alternative from the returned text when several pairs apply', async () => {
      const scorer = favour('機械課の研削');
      expect(await say('機械化の検索の予定', 'grinding-chat', scorer)).toEqual({
        text: '機械化の研削の予定',
        alternatives: [
          { text: '機械化の検索の予定', replacements: [{ from: '研削', to: '検索' }] },
          { text: '機械課の研削の予定', replacements: [{ from: '機械化', to: '機械課' }] }
        ]
      });
      await flushScoring();
      expect(scorer).toHaveBeenCalledExactlyOnceWith(['機械化の研削の予定', '機械課の研削の予定'], expect.any(AbortSignal));
    });
    it('keeps scoring independent of the completed request', async () => {
      const abort = new AbortController();
      const scorer = favour('検索');
      vi.mocked(port.transcribe).mockResolvedValue('検索');
      expect(await new ProcedureSpeechToTextService(port, scorer, () => index).transcribe(audio, 'audio/webm', abort.signal, 'grinding-chat')).toEqual(prior);
      abort.abort();
      await flushScoring();
      expect(scorer).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ aborted: false }));
    });
    it.each(['procedure-grinding', 'toString', '__proto__'])('does not score in %s', async key => {
      const scorer = favour('研削');
      expect(await say('今日の検索の予定は?', key, scorer)).toEqual({ text: '今日の検索の予定は?' });
      expect(scorer).not.toHaveBeenCalled();
    });
    it('does not score when the kill switch is off', async () => {
      env.PROCEDURE_SPEECH_TO_TEXT_HINTS_ENABLED = false;
      const scorer = favour('研削');
      expect(await say('今日の検索の予定は?', 'grinding-chat', scorer)).toEqual({ text: '今日の検索の予定は?' });
      expect(scorer).not.toHaveBeenCalled();
    });
    it('falls back to the raw text without logging when the resolver throws', async () => {
      const warn = vi.spyOn(logger, 'warn');
      vi.spyOn(reading, 'speechCandidates').mockImplementation(() => { throw new Error('private'); });
      expect(await say('今日の検索の予定は?', 'grinding-chat')).toEqual({ text: '今日の検索の予定は?' });
      expect(warn).not.toHaveBeenCalled();
    });
  });
  it('trims text and never acquires a runtime lease', async () => {
    const runtime = vi.spyOn(runtimeController, 'getLocalLlmRuntimeController');
    expect(await service.transcribe(audio, 'audio/webm', signal)).toEqual({ text: '棚に戻す。' });
    expect(port.transcribe).toHaveBeenCalledExactlyOnceWith(audio, 'audio/webm', signal, undefined);
    expect(runtime).not.toHaveBeenCalled();
  });
  it('logs a Whisper repetition loop without the words and still returns the text', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const loop = '数値が分からないとき、数値が分からないとき、数値が分からないとき、数値が分からないとき';
    vi.mocked(port.transcribe).mockResolvedValue(loop);
    expect(await service.transcribe(audio, 'audio/webm', signal, 'procedure-assembly')).toEqual({ text: loop });
    expect(warn).toHaveBeenCalledExactlyOnceWith({ context: 'procedure-assembly', coverage: 1, chars: loop.length, recognitionMs: expect.any(Number) }, 'assembly_procedure_speech_repetition_loop');
  });
  it('returns unavailable for no port or failed health', async () => {
    expect(await new ProcedureSpeechToTextService(null).isAvailable()).toBe(false);
    await expect(new ProcedureSpeechToTextService(null).transcribe(audio, 'audio/webm', signal)).rejects.toMatchObject({ statusCode: 503 });
    expect(await service.isAvailable()).toBe(true);
    vi.mocked(port.isHealthy).mockRejectedValue(new Error('private upstream detail'));
    expect(await service.isAvailable()).toBe(false);
  });
  it.each([
    [400, 400, 'INVALID'], [415, 400, 'INVALID'], [413, 413, 'TOO_LARGE'], [429, 429, 'BUSY'],
    [401, 503, 'UNAVAILABLE'], [411, 503, 'UNAVAILABLE'], [500, 503, 'UNAVAILABLE'], [503, 503, 'UNAVAILABLE']
  ])('maps upstream %s to %s', async (upstream, statusCode, code) => {
    vi.mocked(port.transcribe).mockRejectedValue(new SpeechToTextUpstreamError(upstream));
    await expect(service.transcribe(audio, 'audio/webm', signal)).rejects.toMatchObject({ statusCode, code: `ASSEMBLY_PROCEDURE_SPEECH_TO_TEXT_${code}` });
  });
  it.each([['3', 3], ['99', 99], [null, 2], ['0', 2], ['-1', 2], ['100', 2], ['bad', 2], ['1.5', 2]])('sanitizes Retry-After %s', async (header, expected) => {
    vi.mocked(port.transcribe).mockRejectedValue(new SpeechToTextUpstreamError(429, header as string | null));
    await expect(service.transcribe(audio, 'audio/webm', signal)).rejects.toMatchObject({ details: { retryAfter: expected } });
  });
  it.each(['network', 'timeout'])('hides %s failures in response and logs', async kind => {
    const log = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.mocked(port.transcribe).mockRejectedValue(new Error(`${kind} private transcript`));
    await expect(service.transcribe(audio, 'audio/webm', signal)).rejects.toMatchObject({ statusCode: 503, message: '音声認識が動いていません' });
    expect(log).toHaveBeenCalledExactlyOnceWith({ status: 503, code: 'ASSEMBLY_PROCEDURE_SPEECH_TO_TEXT_UNAVAILABLE', aborted: false }, 'assembly_procedure_speech_to_text_failed');
  });
  it('rejects oversized audio before calling upstream', async () => {
    await expect(service.transcribe(Buffer.alloc(2_000_001), 'audio/webm', signal)).rejects.toMatchObject({ statusCode: 413 });
    expect(port.transcribe).not.toHaveBeenCalled();
  });
  it('maps aborts before and during transcription to 499', async () => {
    const abort = new AbortController(); abort.abort();
    await expect(service.transcribe(audio, 'audio/webm', abort.signal)).rejects.toMatchObject({ statusCode: 499 });
    expect(port.transcribe).not.toHaveBeenCalled();
    const active = new AbortController();
    vi.mocked(port.transcribe).mockImplementation(async () => { active.abort(); return 'private text'; });
    await expect(service.transcribe(audio, 'audio/webm', active.signal)).rejects.toMatchObject({ statusCode: 499 });
  });
});

describe('speech to text HTTP adapter', () => {
  it('defaults the flag off and resolves only the business provider when enabled', () => {
    expect(env.PROCEDURE_SPEECH_TO_TEXT_ENABLED).toBe(false);
    const resolve = vi.fn().mockReturnValue({ provider: { baseUrl: 'http://business:38081/path', sharedToken: 'business-token' } });
    vi.spyOn(inferenceRuntime, 'getInferenceRuntime').mockReturnValue({ router: { resolve } } as never);
    expect(createHttpSpeechToTextAdapter()).toBeNull(); expect(resolve).not.toHaveBeenCalled();
    env.PROCEDURE_SPEECH_TO_TEXT_ENABLED = true;
    expect(createHttpSpeechToTextAdapter()).toBeInstanceOf(HttpSpeechToTextAdapter);
    expect(resolve).toHaveBeenCalledExactlyOnceWith('business_hermes');
    resolve.mockImplementation(() => { throw new Error('No provider'); });
    expect(createHttpSpeechToTextAdapter()).toBeNull();
  });
  it.each([undefined, '', ' \r\n\t\u200b'])('keeps the original multipart bytes when the prompt is empty (%j)', async prompt => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{"text":"棚"}'));
    const adapter = new HttpSpeechToTextAdapter({ baseUrl: 'http://business:38081', sharedToken: 'token' }, fetchImpl);
    await adapter.transcribe(audio, 'audio/webm', signal, prompt);
    const init = fetchImpl.mock.calls[0][1];
    const boundary = init.headers['Content-Type'].split('boundary=')[1];
    expect(init.body).toEqual(Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio"\r\nContent-Type: audio/webm\r\n\r\n`),
      audio,
      Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nwhisper-large-v3-turbo\r\n--${boundary}--\r\n`)
    ]));
  });
  it.each([['シャコマン、LMガイド', 'シャコマン、LMガイド'], [' \r\nLMガイド\t\u200bサドル ', 'LMガイド サドル'], ['先頭' + '😀'.repeat(200), '😀'.repeat(200)]])('appends one sanitized prompt part (%s)', async (prompt, expected) => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{"text":"棚"}'));
    const adapter = new HttpSpeechToTextAdapter({ baseUrl: 'http://business:38081', sharedToken: 'token' }, fetchImpl);
    await adapter.transcribe(audio, 'audio/webm', signal, prompt);
    const [url, init] = fetchImpl.mock.calls[0];
    const form = await new Request(url, init).formData();
    expect([...form.keys()]).toEqual(['file', 'model', 'prompt']);
    expect(form.getAll('prompt')).toEqual([expected]);
    expect(init.headers['Content-Length']).toBe(String(init.body.length));
    expect(Buffer.from(await (form.get('file') as File).arrayBuffer())).toEqual(audio);
  });
  it('forwards exactly one file and the fixed model with token and known length', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ text: '  棚  ' })));
    const adapter = new HttpSpeechToTextAdapter({ baseUrl: 'http://business:38081/path', sharedToken: 'business-token' }, fetchImpl);
    expect(await adapter.transcribe(audio, 'audio/webm', signal)).toBe('棚');
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe('http://business:38081/v1/audio/transcriptions');
    expect(init.method).toBe('POST'); expect(Buffer.isBuffer(init.body)).toBe(true);
    expect(init.headers['X-LLM-Token']).toBe('business-token');
    expect(init.headers['Content-Length']).toBe(String(init.body.length));
    expect(init.body.length).toBeLessThan(2 * 1024 * 1024);
    const request = new Request(url, init);
    const form = await request.formData();
    expect([...form.keys()]).toEqual(['file', 'model']);
    expect(form.getAll('file')).toHaveLength(1);
    expect(form.get('model')).toBe('whisper-large-v3-turbo');
    expect(Buffer.from(await (form.get('file') as File).arrayBuffer())).toEqual(audio);
  });
  it.each([true, false])('checks authenticated health (%s)', async healthy => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: healthy, enabled: healthy, model: 'whisper-large-v3-turbo', upstreamStatus: 200 }), { status: healthy ? 200 : 503 }));
    expect(await new HttpSpeechToTextAdapter({ baseUrl: 'http://business:38081', sharedToken: 'token' }, fetchImpl).isHealthy()).toBe(healthy);
    expect(String(fetchImpl.mock.calls[0][0])).toBe('http://business:38081/system/speech-to-text/health');
    expect(fetchImpl.mock.calls[0][1].headers).toEqual({ 'X-LLM-Token': 'token' });
  });
  it('checks the enabled health field and hides network failures', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{"ok":true,"enabled":false}'));
    const adapter = new HttpSpeechToTextAdapter({ baseUrl: 'http://business:38081', sharedToken: 'token' }, fetchImpl);
    expect(await adapter.isHealthy()).toBe(false);
    fetchImpl.mockRejectedValue(new Error('network'));
    expect(await adapter.isHealthy()).toBe(false);
  });
  it.each([400, 401, 411, 413, 429, 503])('passes only status and Retry-After for HTTP %s', async status => {
    const response = new Response('private upstream transcript', { status, headers: { 'Retry-After': '3' } });
    const read = vi.spyOn(response, 'text');
    const adapter = new HttpSpeechToTextAdapter({ baseUrl: 'http://business:38081', sharedToken: 'token' }, vi.fn().mockResolvedValue(response));
    await expect(adapter.transcribe(audio, 'audio/webm', signal)).rejects.toMatchObject({ status, retryAfter: '3' });
    expect(read).not.toHaveBeenCalled();
  });
  it('rejects invalid response and whole-request oversize', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{"text":null}'));
    const adapter = new HttpSpeechToTextAdapter({ baseUrl: 'http://business:38081', sharedToken: 'token' }, fetchImpl);
    await expect(adapter.transcribe(audio, 'audio/webm', signal)).rejects.toMatchObject({ status: 503 });
    fetchImpl.mockClear();
    await expect(adapter.transcribe(Buffer.alloc(2 * 1024 * 1024), 'audio/webm', signal)).rejects.toMatchObject({ status: 413 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it.each(['caller', 'timeout', 'health'])('aborts the HTTP request on %s', async reason => {
    vi.useFakeTimers();
    let upstreamSignal: AbortSignal | undefined;
    const fetchImpl = vi.fn().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      upstreamSignal = init.signal;
      init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    const abort = new AbortController();
    const adapter = new HttpSpeechToTextAdapter({ baseUrl: 'http://business:38081', sharedToken: 'token' }, fetchImpl);
    const pending = reason === 'health' ? adapter.isHealthy() : adapter.transcribe(audio, 'audio/webm', abort.signal);
    const assertion = reason === 'health' ? expect(pending).resolves.toBe(false) : expect(pending).rejects.toThrow('aborted');
    if (reason === 'caller') abort.abort(); else await vi.advanceTimersByTimeAsync(reason === 'health' ? 3000 : 40000);
    await assertion; expect(upstreamSignal?.aborted).toBe(true);
  });
});
