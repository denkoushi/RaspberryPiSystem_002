import { randomUUID } from 'node:crypto';
import { mkdtemp, open, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pruneVoiceAudio } from '../../../services/voice-eval/voice-utterance-store.js';
import { logger } from '../../../lib/logger.js';
import { env } from '../../../config/env.js';
import { prisma } from '../../../lib/prisma.js';
import * as meetingAdapter from '../../../services/inference/adapters/http-meeting-transcription.adapter.js';
import { ApiError } from '../../../lib/errors.js';
import { registerErrorHandler } from '../../../plugins/error-handler.js';
import { registerRateLimit } from '../../../plugins/rate-limit.js';
import { PROCEDURE_SPEECH_HINTS } from '../../../services/assembly/procedure-speech-hints.js';
import { ProcedureSpeechToTextService } from '../../../services/assembly/procedure-speech-to-text.service.js';
import * as adapter from '../../../services/inference/adapters/http-speech-to-text.adapter.js';
import { SpeechToTextUpstreamError } from '../../../services/inference/ports/speech-to-text.port.js';
import { registerAssemblyProcedureDocumentRevisionRoutes } from '../procedure-document-revisions.js';

const base = '/assembly/procedure-documents/dictation';
let app: ReturnType<typeof Fastify>;
const port = { isHealthy: vi.fn(), transcribe: vi.fn() };
function upload(size = 5, extra = '', field = 'file', type = 'audio/webm') {
  return Buffer.concat([
    Buffer.from(`--test-boundary\r\nContent-Disposition: form-data; name="${field}"; filename="private-name.webm"\r\nContent-Type: ${type}\r\n\r\n`),
    Buffer.alloc(size, 65), Buffer.from(`\r\n${extra}--test-boundary--\r\n`)
  ]);
}
function contextPart(value: string, name = 'context') {
  return `--test-boundary\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
}
const headers = { 'content-type': 'multipart/form-data; boundary=test-boundary' };
function register(allowWriteKiosk: import('fastify').preHandlerHookHandler = async () => {}) {
  registerAssemblyProcedureDocumentRevisionRoutes(app, { allowView: async () => {}, allowWriteKiosk });
}
beforeEach(async () => {
  app = Fastify(); registerErrorHandler(app); await app.register(multipart);
  port.isHealthy.mockReset().mockResolvedValue(true); port.transcribe.mockReset().mockResolvedValue('  棚  ');
  vi.spyOn(adapter, 'createHttpSpeechToTextAdapter').mockReturnValue(port);
});
afterEach(async () => { await app.close(); vi.restoreAllMocks(); });

describe('procedure speech to text routes', () => {
  it.each(['before', 'after'])('accepts context %s the file', async order => {
    register();
    const context = contextPart('procedure-grinding');
    const payload = order === 'before' ? Buffer.concat([Buffer.from(context), upload()]) : upload(5, context);
    const result = await app.inject({ method: 'POST', url: `${base}/transcribe`, headers, payload });
    expect(result.statusCode).toBe(200);
    expect(port.transcribe).toHaveBeenCalledExactlyOnceWith(Buffer.from('AAAAA'), 'audio/webm', expect.any(AbortSignal), PROCEDURE_SPEECH_HINTS['procedure-grinding']);
  });
  it.each(['unknown', '', '__proto__'])('accepts unknown context %j without hints', async value => {
    register();
    const result = await app.inject({ method: 'POST', url: `${base}/transcribe`, headers, payload: upload(5, contextPart(value)) });
    expect(result.statusCode).toBe(200);
    expect(port.transcribe).toHaveBeenCalledExactlyOnceWith(Buffer.from('AAAAA'), 'audio/webm', expect.any(AbortSignal), undefined);
  });
  it.each([
    upload(5, contextPart('procedure-assembly') + contextPart('procedure-grinding')),
    Buffer.concat([Buffer.from(contextPart('')), upload(5, contextPart('procedure-assembly'))]),
    upload(5, contextPart('a'.repeat(65))),
    Buffer.concat([Buffer.from(contextPart('ja', 'language')), upload()])
  ])('rejects duplicate, oversized or unrecognized fields', async payload => {
    register();
    const result = await app.inject({ method: 'POST', url: `${base}/transcribe`, headers, payload });
    expect(result.statusCode).toBe(400);
    expect(result.json().errorCode).toBe('ASSEMBLY_PROCEDURE_SPEECH_TO_TEXT_INVALID');
    expect(port.transcribe).not.toHaveBeenCalled();
  });
  it.each(['speech-to-text', 'transcribe'])('requires kiosk write permission for %s', async route => {
    register(async () => { throw new ApiError(403, '権限がありません'); });
    const result = await app.inject({ method: route === 'transcribe' ? 'POST' : 'GET', url: `${base}/${route}`, ...(route === 'transcribe' ? { headers, payload: upload() } : {}) });
    expect(result.statusCode).toBe(403); expect(port.isHealthy).not.toHaveBeenCalled(); expect(port.transcribe).not.toHaveBeenCalled();
  });
  it.each(['healthy', 'unhealthy', 'failed', 'off'])('returns safe availability when %s', async state => {
    if (state === 'unhealthy') port.isHealthy.mockResolvedValue(false);
    if (state === 'failed') port.isHealthy.mockRejectedValue(new Error('private detail'));
    if (state === 'off') vi.mocked(adapter.createHttpSpeechToTextAdapter).mockRestore();
    expect(env.PROCEDURE_SPEECH_TO_TEXT_ENABLED).toBe(false);
    register();
    const result = await app.inject({ method: 'GET', url: `${base}/speech-to-text` });
    expect(result.statusCode).toBe(200); expect(result.json()).toEqual({ available: state === 'healthy', meetingAvailable: false });
  });
  it('returns trimmed text and forwards only in-memory audio, mime and signal', async () => {
    register();
    const result = await app.inject({ method: 'POST', url: `${base}/transcribe`, headers, payload: upload() });
    expect(result.statusCode).toBe(200); expect(result.json()).toEqual({ text: '棚' });
    expect(port.transcribe).toHaveBeenCalledExactlyOnceWith(Buffer.from('AAAAA'), 'audio/webm', expect.any(AbortSignal), undefined);
  });
  it('returns 503 with flag off without calling upstream', async () => {
    vi.mocked(adapter.createHttpSpeechToTextAdapter).mockRestore(); register();
    const result = await app.inject({ method: 'POST', url: `${base}/transcribe`, headers, payload: upload() });
    expect(result.statusCode).toBe(503); expect(result.json().errorCode).toBe('ASSEMBLY_PROCEDURE_SPEECH_TO_TEXT_UNAVAILABLE');
    expect(port.transcribe).not.toHaveBeenCalled();
  });
  it.each([
    [400, 400, 'INVALID'], [413, 413, 'TOO_LARGE'], [429, 429, 'BUSY'], [401, 503, 'UNAVAILABLE'], [503, 503, 'UNAVAILABLE'], [500, 503, 'UNAVAILABLE']
  ])('maps upstream %s to %s', async (upstream, status, code) => {
    port.transcribe.mockRejectedValue(new SpeechToTextUpstreamError(upstream, '3')); register();
    const result = await app.inject({ method: 'POST', url: `${base}/transcribe`, headers, payload: upload() });
    expect(result.statusCode).toBe(status); expect(result.json().errorCode).toBe(`ASSEMBLY_PROCEDURE_SPEECH_TO_TEXT_${code}`);
    if (status === 429) expect(result.headers['retry-after']).toBe('3');
  });
  it.each([null, '0', 'invalid', '1000'])('defaults invalid Retry-After %s to 2', async value => {
    port.transcribe.mockRejectedValue(new SpeechToTextUpstreamError(429, value)); register();
    expect((await app.inject({ method: 'POST', url: `${base}/transcribe`, headers, payload: upload() })).headers['retry-after']).toBe('2');
  });
  it.each(['network', 'timeout'])('maps %s failure safely', async kind => {
    port.transcribe.mockRejectedValue(new Error(`${kind}: private transcript`)); register();
    const result = await app.inject({ method: 'POST', url: `${base}/transcribe`, headers, payload: upload() });
    expect(result.statusCode).toBe(503); expect(result.body).not.toContain('private');
  });
  it.each([2_000_001, 2_100_000])('rejects %s bytes before forwarding', async size => {
    register(); const result = await app.inject({ method: 'POST', url: `${base}/transcribe`, headers, payload: upload(size) });
    expect(result.statusCode).toBe(413); expect(result.json().errorCode).toBe('ASSEMBLY_PROCEDURE_SPEECH_TO_TEXT_TOO_LARGE');
    expect(port.transcribe).not.toHaveBeenCalled();
  });
  it('accepts exactly 2,000,000 bytes', async () => {
    register(); expect((await app.inject({ method: 'POST', url: `${base}/transcribe`, headers, payload: upload(2_000_000) })).statusCode).toBe(200);
  });
  it.each([
    Buffer.from('--test-boundary--\r\n'), upload(0), upload(5, '', 'other'),
    upload(5, '--test-boundary\r\nContent-Disposition: form-data; name="file"; filename="extra.webm"\r\nContent-Type: audio/webm\r\n\r\naudio\r\n'),
    upload(5, '--test-boundary\r\nContent-Disposition: form-data; name="language"\r\n\r\nja\r\n')
  ])('rejects missing or extra parts without forwarding', async payload => {
    register(); const result = await app.inject({ method: 'POST', url: `${base}/transcribe`, headers, payload });
    expect(result.statusCode).toBe(400); expect(result.json().errorCode).toBe('ASSEMBLY_PROCEDURE_SPEECH_TO_TEXT_INVALID');
    expect(port.transcribe).not.toHaveBeenCalled();
  });
  it('rejects non-multipart input', async () => {
    register(); const result = await app.inject({ method: 'POST', url: `${base}/transcribe`, payload: {} });
    expect(result.statusCode).toBe(400); expect(port.transcribe).not.toHaveBeenCalled();
  });
  it('logs only safe metadata for upload failures', async () => {
    const logs: unknown[][] = [];
    app.addHook('onRequest', async request => {
      vi.spyOn(request.log, 'warn').mockImplementation((...args: unknown[]) => { logs.push(args); });
    });
    port.transcribe.mockRejectedValue(new Error('private transcript and upstream body')); register();
    const result = await app.inject({ method: 'POST', url: `${base}/transcribe`, headers, payload: upload() });
    expect(result.statusCode).toBe(503);
    expect(logs).toEqual([[{ status: 503, code: 'ASSEMBLY_PROCEDURE_SPEECH_TO_TEXT_UNAVAILABLE', aborted: false }, 'assembly_procedure_speech_to_text_failed']]);
    expect(result.body).not.toContain('private');
  });
  it('aborts upstream on client disconnect', async () => {
    let close = () => {}; let signal: AbortSignal | undefined;
    app.addHook('onRequest', async (_request, reply) => { close = () => { reply.raw.emit('close'); }; });
    port.transcribe.mockImplementation(async (_audio, _mime, inputSignal) => { signal = inputSignal; close(); throw new Error('aborted'); }); register();
    await expect(app.inject({ method: 'POST', url: `${base}/transcribe`, headers, payload: upload() })).rejects.toThrow('response destroyed before completion');
    expect(signal?.aborted).toBe(true);
  });
  it('limits transcription to twenty per minute', async () => {
    await app.register(registerRateLimit); register();
    for (let i = 0; i < 20; i++) expect((await app.inject({ method: 'POST', url: `${base}/transcribe`, headers, payload: upload() })).statusCode).toBe(200);
    const limited = await app.inject({ method: 'POST', url: `${base}/transcribe`, headers, payload: upload() });
    expect(limited.statusCode).toBe(429); expect(limited.json().statusCode).toBeUndefined();
    expect(port.transcribe).toHaveBeenCalledTimes(20);
  });
});

describe('procedure meeting transcription routes', () => {
  const meetings = `${base}/meetings`;
  const userId = 'test-user';
  let spool: string;
  beforeEach(async () => {
    spool = await mkdtemp(join(tmpdir(), 'procedure-meeting-upload-test-'));
    vi.stubEnv('PROCEDURE_MEETING_AUDIO_DIR', spool);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(spool, { recursive: true, force: true });
  });
  const registerMeetingWriter = () => register(async request => {
    request.user = { id: userId, username: userId, role: 'ADMIN' };
  });
  const enableMeeting = () => vi.spyOn(meetingAdapter, 'resolveMeetingTranscriptionProvider').mockReturnValue({} as never);

  it('hides meeting availability by default and rejects a meeting upload when disabled', async () => {
    registerMeetingWriter();
    const result = await app.inject({ method: 'POST', url: meetings, headers, payload: upload(5, '', 'audio') });
    expect(result.statusCode).toBe(503);
    expect(result.json().errorCode).toBe('ASSEMBLY_PROCEDURE_SPEECH_TO_TEXT_UNAVAILABLE');
  });

  it('requires the same kiosk write permission for submission and polling', async () => {
    enableMeeting();
    register(async () => { throw new ApiError(403, '権限がありません'); });
    expect((await app.inject({ method: 'POST', url: meetings, headers, payload: upload(5, '', 'audio') })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `${meetings}/00000000-0000-4000-8000-000000000001` })).statusCode).toBe(403);
  });

  it('accepts audio larger than the short-dictation limit and returns an owned job', async () => {
    enableMeeting();
    registerMeetingWriter();
    const create = vi.spyOn(prisma.procedureMeetingTranscriptionJob, 'create').mockResolvedValue({} as never);
    const size = 2_000_001;
    const availability = await app.inject({ method: 'GET', url: `${base}/speech-to-text` });
    expect(availability.json()).toEqual({ available: true, meetingAvailable: true });
    const result = await app.inject({ method: 'POST', url: meetings, headers, payload: upload(size, '', 'audio') });
    const row = create.mock.calls[0]?.[0].data;
    expect(result.statusCode).toBe(202);
    expect(row).toMatchObject({ id: result.json().jobId, ownerKey: `user:${userId}`, audioBytes: size, mimeType: 'audio/webm' });
    const file = await open(row!.audioPath!, 'r');
    try {
      expect((await file.stat()).size).toBe(size);
      const { buffer } = await file.read(Buffer.alloc(5), 0, 5, size - 5);
      expect(buffer.toString()).toBe('AAAAA');
    } finally {
      await file.close();
    }
  });

  it.each([64 * 1024 * 1024, 64 * 1024 * 1024 + 1])('enforces the 64 MiB upload limit for %d bytes', async size => {
    enableMeeting();
    registerMeetingWriter();
    const create = vi.spyOn(prisma.procedureMeetingTranscriptionJob, 'create').mockResolvedValue({} as never);
    const result = await app.inject({ method: 'POST', url: meetings, headers, payload: upload(size, '', 'audio') });
    const fits = size === 64 * 1024 * 1024;
    expect(result.statusCode).toBe(fits ? 202 : 413);
    expect(create).toHaveBeenCalledTimes(fits ? 1 : 0);
  });

  it.each([
    upload(0, '', 'audio'), upload(5, '', 'file'),
    upload(5, contextPart('unexpected'), 'audio'),
    upload(5, '--test-boundary\r\nContent-Disposition: form-data; name="audio"; filename="second.webm"\r\nContent-Type: audio/webm\r\n\r\naudio\r\n', 'audio')
  ])('rejects empty audio, a wrong field or extra parts', async payload => {
    enableMeeting();
    registerMeetingWriter();
    const create = vi.spyOn(prisma.procedureMeetingTranscriptionJob, 'create');
    expect((await app.inject({ method: 'POST', url: meetings, headers, payload })).statusCode).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    ['QUEUED', null, null, { status: 'QUEUED' }],
    ['SUCCEEDED', '話者1: 棚', null, { status: 'SUCCEEDED', text: '話者1: 棚' }],
    ['FAILED', null, 'meeting_transcribe_timeout', { status: 'FAILED', errorCode: 'meeting_transcribe_timeout' }]
  ] as const)('returns %s to the submitting writer', async (status, resultText, errorCode, body) => {
    registerMeetingWriter();
    const find = vi.spyOn(prisma.procedureMeetingTranscriptionJob, 'findFirst').mockResolvedValue({ status, resultText, errorCode } as never);
    const id = '00000000-0000-4000-8000-000000000001';
    const result = await app.inject({ method: 'GET', url: `${meetings}/${id}` });
    expect(result.statusCode).toBe(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.json()).toEqual(body);
    expect(find.mock.calls[0]?.[0]?.where).toMatchObject({ id, ownerKey: `user:${userId}`, createdAt: { gt: expect.any(Date) } });
  });

  it.each([true, false])('keeps the device owner when JWT presence changes (upload JWT %s)', async uploadHasJwt => {
    enableMeeting();
    register(async request => {
      if (request.headers.authorization) request.user = { id: userId, username: userId, role: 'ADMIN' };
    });
    const deviceHeaders = { 'x-client-key': 'meeting-device-key' };
    const authorization = { authorization: 'Bearer test-jwt' };
    const device = vi.spyOn(prisma.clientDevice, 'findUnique').mockResolvedValue({ id: 'meeting-device' } as never);
    const create = vi.spyOn(prisma.procedureMeetingTranscriptionJob, 'create').mockResolvedValue({} as never);
    const find = vi.spyOn(prisma.procedureMeetingTranscriptionJob, 'findFirst').mockImplementation(async args =>
      args?.where?.ownerKey === create.mock.calls[0]?.[0].data.ownerKey
        ? { status: 'QUEUED', resultText: null, errorCode: null } as never : null);

    const uploadResult = await app.inject({
      method: 'POST', url: meetings, headers: { ...headers, ...deviceHeaders, ...(uploadHasJwt && authorization) },
      payload: upload(5, '', 'audio')
    });
    expect(uploadResult.statusCode).toBe(202);
    const { jobId } = uploadResult.json();
    const result = await app.inject({
      method: 'GET', url: `${meetings}/${jobId}`, headers: { ...deviceHeaders, ...(!uploadHasJwt && authorization) }
    });
    expect(result.statusCode).toBe(200);
    expect(device).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0]?.[0].data.ownerKey).toBe('device:meeting-device');
    expect(find.mock.calls[0]?.[0]?.where).toMatchObject({ id: jobId, ownerKey: 'device:meeting-device' });
  });

  it('returns 404 when the job is outside the writer scope', async () => {
    registerMeetingWriter();
    vi.spyOn(prisma.procedureMeetingTranscriptionJob, 'findFirst').mockResolvedValue(null);
    expect((await app.inject({ method: 'GET', url: `${meetings}/00000000-0000-4000-8000-000000000001` })).statusCode).toBe(404);
  });
});

describe('grinding voice marks without a consultation', () => {
  const utteranceId = randomUUID();
  const marks = {
    recordStartAt: '2026-12-14T00:00:00Z', lastVoiceMs: 300, recordStopMs: 700,
    transcribeSendMs: 710, transcribeDoneMs: null, chatSendMs: null, answerReceivedMs: null,
    ttsStartMs: null, endReason: 'SILENCE', endRule: 'silero_end_wait', outcome: 'error'
  };
  const post = (id: string = utteranceId, value: object = marks) => app.inject({
    method: 'POST', url: `${base}/utterances/${id}/marks`, payload: { marks: value }
  });

  beforeEach(() => {
    vi.spyOn(prisma.voiceUtteranceRecord, 'upsert').mockResolvedValue({} as never);
  });

  it('logs and upserts only marks for the utterance', async () => {
    register();
    const info = vi.spyOn(logger, 'info');
    expect((await post()).statusCode).toBe(204);
    expect(info).toHaveBeenCalledWith(expect.objectContaining({ utteranceId, marks }), expect.any(String));
    expect(prisma.voiceUtteranceRecord.upsert).toHaveBeenCalledExactlyOnceWith({
      where: { utteranceId }, create: { utteranceId, context: 'grinding-chat', marks }, update: { marks }
    });
  });

  it('rejects invalid IDs and malformed marks', async () => {
    register();
    expect((await post('utt-1')).statusCode).toBe(400);
    expect((await post(utteranceId, { ...marks, recordStopMs: -1 })).statusCode).toBe(400);
    expect(prisma.voiceUtteranceRecord.upsert).not.toHaveBeenCalled();
  });

  it('acknowledges logged marks even if storage fails', async () => {
    register();
    vi.mocked(prisma.voiceUtteranceRecord.upsert).mockRejectedValueOnce(new Error('storage unavailable'));
    expect((await post()).statusCode).toBe(204);
  });

  it('requires kiosk write permission', async () => {
    register(async () => { throw new ApiError(403, '権限がありません'); });
    expect((await post()).statusCode).toBe(403);
    expect(prisma.voiceUtteranceRecord.upsert).not.toHaveBeenCalled();
  });
});

describe('grinding voice recordings', () => {
  let dir: string;
  const utteranceId = randomUUID();
  const send = (context: string, id?: string, size = 5, type = 'audio/webm') => app.inject({
    method: 'POST', url: `${base}/transcribe`, payload: upload(size, contextPart(context), 'file', type),
    headers: { ...headers, 'x-grinding-speech-end': 'limit', ...(id && { 'x-grinding-utterance-id': id }) }
  });
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'voice-eval-'));
    vi.stubEnv('VOICE_EVAL_STORAGE_DIR', dir);
    vi.spyOn(prisma.voiceUtteranceRecord, 'upsert').mockResolvedValue({} as never);
    vi.spyOn(prisma.voiceUtteranceRecord, 'deleteMany').mockResolvedValue({ count: 0 });
    vi.spyOn(prisma.voiceUtteranceRecord, 'updateMany').mockResolvedValue({ count: 0 });
    register();
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it('stores the original bytes and transcript independently', async () => {
    expect((await send('grinding-chat', utteranceId)).statusCode).toBe(200);
    const audioPath = join(dir, utteranceId + '.webm');
    const upsert = prisma.voiceUtteranceRecord.upsert;
    await vi.waitFor(() => expect(upsert).toHaveBeenCalledTimes(2));
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { utteranceId }, update: { audioPath, audioBytes: 5, speechEnd: 'limit' }
    }));
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { utteranceId }, update: { transcript: '棚', heardTranscript: '棚' } }));
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    expect((await stat(audioPath)).mode & 0o777).toBe(0o600);
    expect(await readFile(audioPath)).toEqual(Buffer.from('AAAAA'));
  });

  it('keeps the WAV extension for WAV uploads', async () => {
    expect((await send('grinding-chat', utteranceId, 5, 'audio/wav')).statusCode).toBe(200);
    const audioPath = join(dir, utteranceId + '.wav');
    await vi.waitFor(() => expect(prisma.voiceUtteranceRecord.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { utteranceId }, update: { audioPath, audioBytes: 5, speechEnd: 'limit' }
    })));
    expect(await readFile(audioPath)).toEqual(Buffer.from('AAAAA'));
  });

  it('keeps the uncorrected words next to the corrected transcript', async () => {
    vi.spyOn(ProcedureSpeechToTextService.prototype, 'transcribe').mockImplementation(async (_a, _t, _s, _h, onHeard) => {
      onHeard?.('今日の検索の予定は');
      return { text: '今日の研削の予定は' };
    });
    expect((await send('grinding-chat', utteranceId)).json()).toEqual({ text: '今日の研削の予定は' });
    await vi.waitFor(() => expect(prisma.voiceUtteranceRecord.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { utteranceId }, update: { transcript: '今日の研削の予定は', heardTranscript: '今日の検索の予定は' }
    })));
  });

  it.each([['procedure-grinding', utteranceId], ['grinding-chat', undefined], ['grinding-chat', '../bad']])(
    'skips storage for context %s and id %s', async (context, id) => {
      expect((await send(context!, id)).statusCode).toBe(200);
      expect(prisma.voiceUtteranceRecord.upsert).not.toHaveBeenCalled();
      expect(await readdir(dir)).toEqual([]);
    }
  );

  it('still transcribes when the audio directory cannot be created', async () => {
    const warn = vi.spyOn(logger, 'warn');
    await writeFile(join(dir, 'blocked'), '');
    vi.stubEnv('VOICE_EVAL_STORAGE_DIR', join(dir, 'blocked'));
    expect((await send('grinding-chat', utteranceId)).statusCode).toBe(200);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.objectContaining({ stage: 'audio' }), expect.any(String)));
  });

  it('deletes records created strictly before the 30-day cutoff even without audio', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-14T12:00:00Z'));
    await pruneVoiceAudio(dir);
    expect(prisma.voiceUtteranceRecord.deleteMany).toHaveBeenCalledExactlyOnceWith({
      where: { createdAt: { lt: new Date('2026-11-14T12:00:00Z') } }
    });
  });

  it('prunes expired and excess recordings only', async () => {
    const old = randomUUID() + '.wav';
    const excess = randomUUID() + '.webm';
    for (const [name, days] of [[old, 31], [excess, 1], ['other.wav', 31]] as const) {
      const path = join(dir, name);
      await writeFile(path, '');
      const time = new Date(Date.now() - days * 86_400_000);
      await utimes(path, time, time);
    }
    for (let i = 0; i < 2000; i++) await writeFile(join(dir, randomUUID() + '.wav'), '');
    await pruneVoiceAudio(dir);
    const kept = await readdir(dir);
    expect(kept).toHaveLength(2001);
    expect(kept).toContain('other.wav');
    expect(kept).not.toContain(old);
    expect(kept).not.toContain(excess);
    const [call] = vi.mocked(prisma.voiceUtteranceRecord.updateMany).mock.calls;
    expect(call[0]).toEqual({
      where: { audioPath: { in: expect.arrayContaining([join(dir, old), join(dir, excess)]) } },
      data: { audioPath: null, audioBytes: null }
    });
    expect((call[0]!.where!.audioPath as { in: string[] }).in).toHaveLength(2);
  });

  it('retries a record write once when a concurrent write created the row first', async () => {
    vi.mocked(prisma.voiceUtteranceRecord.upsert).mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
    expect((await send('grinding-chat', utteranceId)).statusCode).toBe(200);
    await vi.waitFor(() => expect(prisma.voiceUtteranceRecord.upsert).toHaveBeenCalledTimes(3));
  });
});
