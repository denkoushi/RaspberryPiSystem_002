import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { BusinessHermesConsultationService } from '../../services/business-hermes/business-hermes-consultation.service.js';
import { BusinessHermesVoiceAnswer, VOICE_UNSUPPORTED_ANSWER } from '../../services/business-hermes/business-hermes-voice-answer.js';
import { VoiceLateAnswers } from '../../services/business-hermes/business-hermes-voice-late-answer.js';
import * as availability from '../../services/system/local-llm-availability.js';
import { registerBusinessHermesRoutes } from './business-hermes.js';

const base = '/assembly/business-hermes';
const question = '先月と今月の件数を比較して';
const answer = '先月より3件少ないです。';
const readyAnswer = { status: 'ready', message: answer, needsClarification: false, clarificationMessage: null,
  evidence: [], evidenceVisible: false, evidenceVisibleIds: [], recordIds: [] };
const completed = { status: 'completed', output_text: answer };
const failed = { status: 'failed', message: '答えを用意できませんでした。もう一度聞いてください。' };
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

async function setup() {
  const consultationId = randomUUID();
  const messages: Array<{ id: string; role: string; content: string; searchDiagnostics: unknown }> = [];
  const row = {
    id: consultationId, createdByClientDeviceId: 'device-a', createdByUserId: null,
    title: null, relatedIdentifiers: [], confirmedFacts: [], openQuestions: [], summary: null, updatedAt: new Date()
  };
  const db = {
    businessHermesConsultation: {
      findUnique: async () => ({ ...row, messages: [...messages].reverse() }),
      update: async ({ data }: { data: object }) => Object.assign(row, data)
    },
    businessHermesConsultationMessage: {
      create: async ({ data }: { data: typeof messages[number] }) => {
        const message = { ...data, id: randomUUID(), createdAt: new Date() };
        messages.push(message);
        return message;
      },
      findFirst: async ({ where }: { where: { id: string } }) => messages.find(m => m.id === where.id),
      update: async ({ where, data }: { where: { id: string }; data: object }) =>
        Object.assign(messages.find(m => m.id === where.id)!, data)
    }
  };
  const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  const ready = vi.spyOn(availability, 'probeBusinessLocalLlmAvailability').mockResolvedValue(true);
  const inference = Promise.withResolvers<typeof completed>();
  const generate = vi.fn().mockReturnValue(inference.promise);
  const route = vi.fn().mockImplementation(async ({ measurement, message }) => {
    const diagnostic = { type: 'complex', elapsedMs: 1, corrected: message !== question };
    measurement.voiceRoute = diagnostic;
    return { question, route: { type: 'complex', restatement: '集計・比較', correctedQuestion: diagnostic.corrected ? question : null },
      direct: false, diagnostic };
  });
  const voice = { route, directText: vi.fn(), store: BusinessHermesVoiceAnswer.prototype.store };
  const records = vi.fn();
  const service = new BusinessHermesConsultationService({
    db: db as never, voiceAnswer: voice, openJevResponder: { generate },
    answerCache: { answer: vi.fn(), suggest: vi.fn() },
    recordSearch: () => ({ isEnabled: () => true, answer: records }),
    config: { timeoutMs: 60_000 }
  });
  const waiting = Promise.withResolvers<void>();
  const wait = service.waitVoiceAnswer.bind(service);
  vi.spyOn(service, 'waitVoiceAnswer').mockImplementation((...args) => {
    const result = wait(...args);
    waiting.resolve();
    return result;
  });
  vi.spyOn(prisma.clientDevice, 'findUnique').mockResolvedValue({ id: 'device-a' } as never);
  const app = Fastify();
  await registerBusinessHermesRoutes(app, {
    consultationService: service, recordVoiceTurn: vi.fn(),
    requireClientDevice: vi.fn(async (key: string) => ({ clientDevice: { id: key } })) as never
  });
  await app.ready();
  const headers = { 'x-client-key': 'device-a' };
  const chat = async (voiceLateAnswer?: boolean, message = question) => {
    const response = await app.inject({ method: 'POST', url: base + '/chat', headers,
      payload: { inputMode: 'voice', consultationId, message, voiceLateAnswer } });
    expect(response.statusCode).toBe(200);
    return response.json();
  };
  const get = async (id: string, waitMs?: number, device = 'device-a', consultation = consultationId) =>
    app.inject({ method: 'GET', headers: { 'x-client-key': device },
      url: `${base}/consultations/${consultation}/voice-answers/${id}` + (waitMs === undefined ? '' : '?waitMs=' + waitMs) });
  const cancel = () => app.inject({ method: 'POST', headers, url: `${base}/consultations/${consultationId}/cancel` });
  return { chat, get, cancel, waiting, ready, generate, inference, messages, info, voice, route, records, consultationId, db };
}

describe('voice late answers', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([undefined, false])('従来の同期応答を保つ (%s)', async flag => {
    const { chat, generate, inference } = await setup();
    const started = Promise.withResolvers<void>();
    generate.mockImplementationOnce(() => {
      started.resolve();
      return inference.promise;
    });
    let returned = false;
    const result = chat(flag).then(body => { returned = true; return body; });
    await Promise.race([started.promise, result]);
    await tick();
    expect(generate).toHaveBeenCalledOnce();
    expect(returned).toBe(false);
    inference.resolve(completed);
    const body = await result;
    expect(body).toMatchObject({ status: 'ready', message: answer, clarificationMessage: null, needsClarification: false });
    expect(body).not.toHaveProperty('pendingAnswerId');
  });

  it.each([undefined, false, true])('未準備なら起こさず範囲を即答する (%s)', async flag => {
    const { ready, chat, generate } = await setup();
    ready.mockResolvedValue(false);
    const body = await chat(flag);
    expect(body).toMatchObject({ status: 'ready', message: 'いまは詳しく調べられません。' + VOICE_UNSUPPORTED_ANSWER });
    expect(body).not.toHaveProperty('pendingAnswerId');
    expect(generate).not.toHaveBeenCalled();
  });

  it('終わらない推論でも受付を返し、明示取り消しで失敗を返す', async () => {
    const { chat, generate, get, cancel, info } = await setup();
    generate.mockReturnValue(new Promise(() => {}));
    const body = await chat(true, '先月と今月の件数を比較');
    expect(generate).toHaveBeenCalledOnce();
    expect(body.message).toBe(`調べます。『${question}』ですね。`);
    expect(body.pendingAnswerId).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    expect(info).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'voice-timing' }), expect.any(String));
    expect((await cancel()).json()).toEqual({ cancelled: true });
    expect(info).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'voice-timing', voiceLateAnswer: true, firstSentenceMs: null, lateAnswerStatus: 'cancelled'
    }), expect.any(String));
    const response = await get(body.pendingAnswerId, 0);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(failed);
  }, 2000);

  it('待ち受け中に保存した答えを返し、再取得でき、計測に印を残す', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { chat, get, inference, messages, waiting, info } = await setup();
    const { pendingAnswerId } = await chat(true);
    expect(messages.map(m => m.content)).toEqual([question]);
    let returned = false;
    const pending = get(pendingAnswerId).then(response => { returned = true; return response; });
    await waiting.promise;
    await tick();
    expect(returned).toBe(false);
    vi.setSystemTime(Date.now() + 1500);
    inference.resolve(completed);
    const response = await pending;
    expect(info).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'voice-timing', acknowledgementMs: 0, firstSentenceMs: 1500, lateAnswerMs: 1500, lateAnswerStatus: 'ready'
    }), expect.any(String));
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(readyAnswer);
    expect((await get(pendingAnswerId, 0)).json()).toEqual(response.json());
    expect(messages.map(m => m.content)).toEqual([question, answer]);
    expect(messages[0]?.searchDiagnostics).toContainEqual(expect.objectContaining({
      kind: 'business-hermes-learning-v1', voiceLateAnswer: true, answerMessageId: messages[1]?.id,
      acknowledgementMs: 0, lateAnswerMs: 1500, lateAnswerStatus: 'ready',
      voiceRoute: expect.objectContaining({ firstSentenceMs: 1500 })
    }));
  }, 2000);

  it.each([[undefined, 20_000], [25, 25], [90_000, 25_000]] as const)('待ち時間 %s で204を返し推論は続ける', async (requested, actual) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const { chat, get, inference, waiting } = await setup();
    const { pendingAnswerId } = await chat(true);
    let returned = false;
    const pending = get(pendingAnswerId, requested).then(response => { returned = true; return response; });
    await waiting.promise;
    await tick();
    await vi.advanceTimersByTimeAsync(actual - 1);
    expect(returned).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const response = await pending;
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
    inference.resolve(completed);
    await tick();
    expect((await get(pendingAnswerId, 0)).json()).toEqual(readyAnswer);
  });

  it.each([true, false])('聞き返しの印と選択肢をGETでも保つ (選択肢 %s)', async withOptions => {
    const { chat, get, inference } = await setup();
    const { pendingAnswerId } = await chat(true);
    const message = 'どちらの期間ですか。';
    const confirmation = withOptions ? { prompt: message, options: ['今月', '先月'] } : undefined;
    inference.resolve({ status: 'completed', output_text: JSON.stringify({ message, needsClarification: true, confirmation }) });
    expect((await get(pendingAnswerId)).json()).toEqual({
      ...readyAnswer, message, needsClarification: true, clarificationMessage: withOptions ? null : message, confirmation
    });
  });

  it('推論エラーは読み上げ用の失敗文だけを返す', async () => {
    const { chat, get, inference, info } = await setup();
    const { pendingAnswerId } = await chat(true);
    inference.reject(new Error('upstream error'));
    const response = await get(pendingAnswerId);
    expect(info).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'voice-timing', firstSentenceMs: null, lateAnswerStatus: 'failed', lateAnswerMs: expect.any(Number)
    }), expect.any(String));
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(failed);
  });

  it('推論が中断を無視しても制限時間で失敗を返す', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const { chat, get, generate } = await setup();
    const { pendingAnswerId } = await chat(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(generate.mock.calls[0]![0].signal.aborted).toBe(true);
    expect((await get(pendingAnswerId, 0)).json()).toEqual(failed);
  });

  it.each([
    ['研削の予定', 'grinding_schedule', 'G1は部品2です。', false],
    ['記録検索', 'record_search', '検索した記録は3件です。', false],
    ['聞き返し', 'nonconformity', 'どの部署ですか。', true]
  ] as const)('%s は待ちに回さない', async (name, type, message, clarification) => {
    const { chat, route, voice, records, generate, messages, info } = await setup();
    const direct = type === 'grinding_schedule';
    route.mockResolvedValue({ question: name, route: { type }, direct, diagnostic: { type } });
    voice.directText.mockResolvedValue(message);
    records.mockResolvedValue({ status: clarification ? 'clarification' : 'completed', answer: message, recordIds: [] });
    const body = await chat(true, name);
    expect(body).toMatchObject({ status: 'ready', message, needsClarification: clarification });
    expect(body).not.toHaveProperty('pendingAnswerId');
    expect(generate).not.toHaveBeenCalled();
    expect(records).toHaveBeenCalledTimes(direct ? 0 : 1);
    expect(messages[0]?.searchDiagnostics).toContainEqual(expect.objectContaining({ voiceLateAnswer: false }));
    expect(info).toHaveBeenCalledWith(expect.objectContaining({ kind: 'voice-timing', voiceLateAnswer: false }), expect.any(String));
  });

  it('別端末・別相談・未知のIDを同じ404にする', async () => {
    const { chat, get, inference } = await setup();
    const { pendingAnswerId } = await chat(true);
    inference.resolve(completed);
    expect((await get(pendingAnswerId)).statusCode).toBe(200);
    for (const response of [
      await get(pendingAnswerId, 0, 'device-b'),
      await get(pendingAnswerId, 0, 'device-a', randomUUID()),
      await get(randomUUID(), 0)
    ]) {
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ code: 'BUSINESS_HERMES_VOICE_ANSWER_NOT_FOUND' });
    }
  });

  it('作成10分後は404で、履歴の答えは残る', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const { chat, get, inference, messages } = await setup();
    const { pendingAnswerId } = await chat(true);
    await vi.advanceTimersByTimeAsync(10_000);
    inference.resolve(completed);
    await vi.advanceTimersByTimeAsync(589_999);
    expect((await get(pendingAnswerId, 0)).statusCode).toBe(200);
    await vi.advanceTimersByTimeAsync(1);
    expect((await get(pendingAnswerId, 0)).statusCode).toBe(404);
    expect(messages.at(-1)).toMatchObject({ role: 'assistant', content: answer });
  });

  it('再起動後は見つからず、未取得の待ち記録も自動で全件消える', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const { db, consultationId } = await setup();
    const answers = new VoiceLateAnswers();
    for (let batch = 0; batch < 3; batch++) {
      const ids = Array.from({ length: 100 }, () => answers.create(consultationId));
      expect(new Set(ids).size).toBe(100);
      expect(answers.size).toBe(100);
      expect(await new VoiceLateAnswers().wait(db as never, consultationId, ids[0]!,
        { kind: 'device', clientDeviceId: 'device-a' }, 0)).toBeUndefined();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(answers.size).toBe(0);
    }
  });

  it('保存中の次の質問は保存完了まで待ってから受ける', async () => {
    const { chat, get, db, generate, inference } = await setup();
    const saving = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const update = db.businessHermesConsultation.update;
    vi.spyOn(db.businessHermesConsultation, 'update').mockImplementationOnce(async args => {
      saving.resolve();
      await resume.promise;
      return update(args);
    });
    const first = await chat(true);
    inference.resolve(completed);
    await saving.promise;
    const next = chat(true, '今月の件数は');
    await tick();
    expect(generate).toHaveBeenCalledOnce();
    expect(generate.mock.calls[0]![0].signal.aborted).toBe(false);
    resume.resolve();
    const second = await next;
    expect(second.pendingAnswerId).toBeDefined();
    for (const turn of [first, second]) expect((await get(turn.pendingAnswerId)).json()).toEqual(readyAnswer);
  });

  it('次の質問で前の推論を中断し、遅れて届いても保存しない', async () => {
    const { chat, get, generate, inference, messages } = await setup();
    const first = await chat(true);
    generate.mockResolvedValueOnce(completed);
    const second = await chat(true, '今月の件数は');
    expect(generate.mock.calls[0]![0].signal.aborted).toBe(true);
    expect(second.pendingAnswerId).not.toBe(first.pendingAnswerId);
    expect((await get(first.pendingAnswerId, 0)).json()).toEqual(failed);
    expect((await get(second.pendingAnswerId)).json()).toEqual(readyAnswer);
    inference.resolve({ status: 'completed', output_text: '取り消した答え' });
    await tick();
    expect(messages.map(m => m.content)).toEqual([question, '今月の件数は', answer]);
  });
});
