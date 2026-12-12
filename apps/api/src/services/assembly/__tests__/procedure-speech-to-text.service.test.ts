import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../config/env.js';
import { logger } from '../../../lib/logger.js';
import { createHttpSpeechToTextAdapter, HttpSpeechToTextAdapter } from '../../inference/adapters/http-speech-to-text.adapter.js';
import * as inferenceRuntime from '../../inference/inference-runtime.js';
import { SpeechToTextUpstreamError, type SpeechToTextPort } from '../../inference/ports/speech-to-text.port.js';
import * as runtimeController from '../../inference/runtime/get-local-llm-runtime-controller.js';
import * as hints from '../procedure-speech-hints.js';
import * as homophones from '../procedure-speech-homophones.js';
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
    const favour = (needle: string) => vi.fn(async (sentences: readonly string[]) => sentences.map(t => (t.includes(needle) ? -1 : -5)));
    const say = (text: string, key?: string, scorer: SpeechSentenceScorer | null = favour('研削')) => {
      vi.mocked(port.transcribe).mockResolvedValue(text);
      return new ProcedureSpeechToTextService(port, scorer).transcribe(audio, 'audio/webm', signal, key);
    };
    it('returns the better scoring candidate and keeps the heard text as an alternative, logging only the pair', async () => {
      const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
      const scorer = favour('研削');
      expect(await say('今日の検索の予定は?', 'grinding-chat', scorer)).toEqual({
        text: '今日の研削の予定は?',
        alternatives: [{ text: '今日の検索の予定は?', replacements: [{ from: '研削', to: '検索' }] }],
        scoreMargin: 4
      });
      expect(scorer).toHaveBeenCalledExactlyOnceWith(['今日の検索の予定は?', '今日の研削の予定は?'], expect.any(AbortSignal));
      expect(info).toHaveBeenCalledExactlyOnceWith({ context: 'grinding-chat', replacements: [{ from: '検索', to: '研削' }], chosen: 'replaced', chosenReplacements: [{ from: '検索', to: '研削' }], scoreMargin: 4, recognitionMs: expect.any(Number), scoringMs: expect.any(Number) }, 'assembly_procedure_speech_homophone_candidate');
    });
    it('keeps a genuine use of the word when the heard text scores better', async () => {
      expect(await say('製番で検索して', 'grinding-chat', favour('検索'))).toEqual({
        text: '製番で検索して',
        alternatives: [{ text: '製番で研削して', replacements: [{ from: '検索', to: '研削' }] }],
        scoreMargin: 4
      });
    });
    it('resolves a kana transcript when the candidate is favoured', async () => {
      expect(await say('けんさくの予定', 'grinding-chat')).toMatchObject({ text: '研削の予定' });
    });
    it('keeps the heard text on a tie', async () => {
      expect(await say('今日の検索の予定は?', 'grinding-chat', vi.fn(async s => s.map(() => -3)))).toMatchObject({ text: '今日の検索の予定は?', scoreMargin: 0 });
    });
    it.each(['検査の進捗は?', '研削の着の件数は?'])('does not score %s', async text => {
      const scorer = favour('研削');
      const result = await say(text, 'grinding-chat', scorer);
      expect(result).toEqual({ text });
      expect(scorer).not.toHaveBeenCalled();
    });
    const old = { text: '今日の検索の予定は?', alternatives: [{ text: '今日の研削の予定は?', replacements: [{ from: '検索', to: '研削' }] }] };
    it.each([
      ['rejects', vi.fn().mockRejectedValue(new Error('private text')), 'failed'],
      ['is missing', null, 'unavailable'],
      ['returns an invalid result', vi.fn().mockResolvedValue([Number.NaN, 1]), 'failed']
    ] as const)('falls back to the old behaviour when the scorer %s', async (_name, scorer, reason) => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      expect(await say('今日の検索の予定は?', 'grinding-chat', scorer as SpeechSentenceScorer | null)).toEqual(old);
      expect(warn).toHaveBeenCalledExactlyOnceWith({ context: 'grinding-chat', reason, recognitionMs: expect.any(Number), scoringMs: expect.any(Number) }, 'assembly_procedure_speech_homophone_scoring_failed');
    });
    it('falls back when the scorer exceeds 1500 ms', async () => {
      vi.useFakeTimers();
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const scorer = vi.fn((_s: readonly string[], sig: AbortSignal) => new Promise<number[]>((_r, reject) => sig.addEventListener('abort', () => reject(new Error('x')))));
      const pending = say('今日の検索の予定は?', 'grinding-chat', scorer);
      await vi.advanceTimersByTimeAsync(1500);
      expect(await pending).toEqual(old);
      expect(warn).toHaveBeenCalledExactlyOnceWith({ context: 'grinding-chat', reason: 'timeout', recognitionMs: expect.any(Number), scoringMs: expect.any(Number) }, 'assembly_procedure_speech_homophone_scoring_failed');
    });
    it('keeps the heard text and expresses every alternative from the returned text when several pairs apply', async () => {
      const scorer = favour('検査の研削');
      expect(await say('けんさの検索の予定', 'grinding-chat', scorer)).toEqual({
        text: '検査の研削の予定',
        alternatives: [
          { text: 'けんさの検索の予定', replacements: [{ from: '検査', to: 'けんさ' }, { from: '研削', to: '検索' }] },
          { text: '検査の検索の予定', replacements: [{ from: '研削', to: '検索' }] }
        ],
        scoreMargin: 4
      });
      expect(scorer).toHaveBeenCalledExactlyOnceWith(['けんさの検索の予定', '検査の検索の予定', 'けんさの研削の予定', '検査の研削の予定'], expect.any(AbortSignal));
    });
    it('maps a caller abort during scoring to 499', async () => {
      const abort = new AbortController();
      const scorer = vi.fn(async () => { abort.abort(); throw new Error('aborted'); });
      vi.mocked(port.transcribe).mockResolvedValue('今日の検索の予定は?');
      await expect(new ProcedureSpeechToTextService(port, scorer).transcribe(audio, 'audio/webm', abort.signal, 'grinding-chat')).rejects.toMatchObject({ statusCode: 499 });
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
      vi.spyOn(homophones, 'resolveDomainHomophones').mockImplementation(() => { throw new Error('private'); });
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
    [400, 400, 'INVALID'], [413, 413, 'TOO_LARGE'], [429, 429, 'BUSY'],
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
