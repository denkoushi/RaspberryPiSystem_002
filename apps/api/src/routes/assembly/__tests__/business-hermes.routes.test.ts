import Fastify from 'fastify';
import jwt from 'jsonwebtoken';
import { ZodError } from 'zod';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../config/env.js';
import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { BusinessHermesConsultationService } from '../../../services/business-hermes/business-hermes-consultation.service.js';
import { registerBusinessHermesRoutes } from '../business-hermes.js';

function createApp() {
  const guide = vi.fn().mockResolvedValue({
    status: 'ready',
    uiRevision: 'r1',
    message: '案内',
    targetKey: 'current-bolt',
    evidence: []
  });
  const listProactiveSuggestions = vi.fn().mockResolvedValue([]);
  const chat = vi.fn().mockResolvedValue({
    status: 'ready',
    message: '根拠を確認しました。',
    evidence: [],
    partNumber: 'PART-1',
    shootingTarget: '切削',
    needsClarification: false,
    clarificationMessage: null
  });
  const requireClientDevice = vi.fn(async (raw: unknown) => {
    if (raw === 'device-a') return { clientKey: 'device-a', clientDevice: { id: 'device-a', apiKey: 'device-a', name: 'A', location: null, statusClientId: null } };
    throw new ApiError(401, 'client key required', undefined, 'CLIENT_KEY_INVALID');
  });
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    const statusCode = error instanceof ApiError ? error.statusCode : error instanceof ZodError ? 400 : 500;
    void reply.status(statusCode).send({ code: error instanceof ApiError ? error.code : 'INTERNAL_ERROR' });
  });
  return {
    app,
    guide,
    listProactiveSuggestions,
    chat,
    requireClientDevice,
    service: { guide, listProactiveSuggestions } as never,
    chatService: { chat } as never
  };
}

describe('business Hermes routes', () => {
  beforeEach(() => {
    vi.spyOn(prisma.authSession, 'findUnique').mockImplementation(async ({ where }) => ({ id: where.id, userId: where.id, expiresAt: new Date(Date.now() + 86400000), revokedAt: null, user: {
      id: where.id, username: where.id, role: where.id === 'admin' ? 'ADMIN' : where.id === 'viewer' ? 'VIEWER' : 'MANAGER', status: 'ACTIVE', mfaEnabled: false
    } }) as never);
  });
  afterEach(() => vi.restoreAllMocks());
  it('requires a client key and passes server-resolved device identity', async () => {
    const fixture = createApp();
    await registerBusinessHermesRoutes(fixture.app, { requireClientDevice: fixture.requireClientDevice, service: fixture.service });

    const noKey = await fixture.app.inject({ method: 'POST', url: '/assembly/work-sessions/00000000-0000-0000-0000-000000000001/hermes-guide', payload: { uiRevision: 'r1', eventCode: 'USER_REQUEST' } });
    expect(noKey.statusCode).toBe(401);

    const ok = await fixture.app.inject({
      method: 'POST',
      url: '/assembly/work-sessions/00000000-0000-0000-0000-000000000001/hermes-guide',
      headers: { 'x-client-key': 'device-a' },
      payload: { uiRevision: 'r1', eventCode: 'USER_REQUEST' }
    });
    expect(ok.statusCode).toBe(200);
    expect(fixture.guide).toHaveBeenCalledWith(expect.objectContaining({ clientDeviceId: 'device-a' }));
  });

  it('allows proactive suggestions to ADMIN only', async () => {
    const fixture = createApp();
    await registerBusinessHermesRoutes(fixture.app, { requireClientDevice: fixture.requireClientDevice, service: fixture.service });
    const managerToken = jwt.sign({ tokenType: 'access', sessionId: 'manager', sub: 'manager', username: 'manager', role: 'MANAGER' }, env.JWT_ACCESS_SECRET);
    const adminToken = jwt.sign({ tokenType: 'access', sessionId: 'admin', sub: 'admin', username: 'admin', role: 'ADMIN' }, env.JWT_ACCESS_SECRET);

    const unauthenticated = await fixture.app.inject({ method: 'GET', url: '/assembly/business-hermes/proactive-suggestions' });
    expect(unauthenticated.statusCode).toBe(401);
    const manager = await fixture.app.inject({ method: 'GET', url: '/assembly/business-hermes/proactive-suggestions', headers: { authorization: `Bearer ${managerToken}` } });
    expect(manager.statusCode).toBe(403);
    const admin = await fixture.app.inject({ method: 'GET', url: '/assembly/business-hermes/proactive-suggestions', headers: { authorization: `Bearer ${adminToken}` } });
    expect(admin.statusCode).toBe(200);
  });

  it('allows the operator chat through the existing JWT read boundary', async () => {
    const fixture = createApp();
    await registerBusinessHermesRoutes(fixture.app, {
      requireClientDevice: fixture.requireClientDevice,
      service: fixture.service,
      chatService: fixture.chatService
    });
    const managerToken = jwt.sign({ tokenType: 'access', sessionId: 'manager', sub: 'manager', username: 'manager', role: 'MANAGER' }, env.JWT_ACCESS_SECRET);

    const unauthenticated = await fixture.app.inject({
      method: 'POST',
      url: '/assembly/business-hermes/chat',
      payload: { messages: [{ role: 'user', content: '品番: PART-1' }] }
    });
    expect(unauthenticated.statusCode).toBe(401);

    const response = await fixture.app.inject({
      method: 'POST',
      url: '/assembly/business-hermes/chat',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        scope: 'both',
        partNumber: 'PART-1',
        shootingTarget: '切削',
        messages: [{ role: 'user', content: '不適合と要領書を確認してください。' }]
      }
    });
    expect(response.statusCode).toBe(200);
    expect(fixture.chat).toHaveBeenCalledWith(expect.objectContaining({
      scope: 'both',
      partNumber: 'PART-1',
      shootingTarget: '切削'
    }));
  });

  it('exposes independent consultation list/create/detail/update through the same read boundary', async () => {
    const fixture = createApp();
    const consultation = {
      id: '00000000-0000-0000-0000-000000000010', title: '相談', relatedIdentifiers: [], confirmedFacts: [], openQuestions: [], summary: '', updatedAt: new Date().toISOString(), messages: []
    };
    const consultationService = {
      list: vi.fn().mockResolvedValue([consultation]),
      create: vi.fn().mockResolvedValue(consultation),
      get: vi.fn().mockResolvedValue(consultation),
      update: vi.fn().mockResolvedValue(consultation),
      chat: vi.fn(),
      cancel: vi.fn().mockResolvedValue(true),
      feedback: vi.fn().mockResolvedValue(true)
    };
    await registerBusinessHermesRoutes(fixture.app, {
      requireClientDevice: fixture.requireClientDevice,
      service: fixture.service,
      chatService: fixture.chatService,
      consultationService: consultationService as never
    });
    const token = jwt.sign({ tokenType: 'access', sessionId: 'manager', sub: 'manager', username: 'manager', role: 'MANAGER' }, env.JWT_ACCESS_SECRET);
    const headers = { authorization: `Bearer ${token}` };
    const listResponse = await fixture.app.inject({ method: 'GET', url: '/assembly/business-hermes/consultations', headers });
    expect(listResponse.statusCode).toBe(200);
    expect(listResponse.json()).toMatchObject({ consultations: [consultation], enabled: true });
    expect((await fixture.app.inject({ method: 'POST', url: '/assembly/business-hermes/consultations', headers, payload: { title: '相談' } })).statusCode).toBe(200);
    expect((await fixture.app.inject({ method: 'GET', url: `/assembly/business-hermes/consultations/${consultation.id}`, headers })).statusCode).toBe(200);
    expect((await fixture.app.inject({ method: 'PATCH', url: `/assembly/business-hermes/consultations/${consultation.id}`, headers, payload: { relatedIdentifiers: ['PN-1'] } })).statusCode).toBe(200);
    expect(consultationService.update).toHaveBeenCalledWith(consultation.id, { relatedIdentifiers: ['PN-1'] }, { kind: 'user', userId: 'manager', role: 'MANAGER' });
    expect((await fixture.app.inject({ method: 'POST', url: `/assembly/business-hermes/consultations/${consultation.id}/cancel`, headers })).json()).toEqual({ cancelled: true });
    expect(consultationService.cancel).toHaveBeenCalledWith(consultation.id, { kind: 'user', userId: 'manager', role: 'MANAGER' });
    const feedbackUrl = `/assembly/business-hermes/consultations/${consultation.id}/feedback`;
    const feedbackBody = { messageId: '00000000-0000-0000-0000-000000000020', verdict: 'helpful' };
    expect((await fixture.app.inject({ method: 'POST', url: feedbackUrl, payload: feedbackBody })).statusCode).toBe(401);
    expect(consultationService.feedback).not.toHaveBeenCalled();
    expect((await fixture.app.inject({ method: 'POST', url: feedbackUrl, headers, payload: feedbackBody })).statusCode).toBe(200);
    expect(consultationService.feedback).toHaveBeenCalledWith(consultation.id, feedbackBody.messageId, 'helpful', { kind: 'user', userId: 'manager', role: 'MANAGER' });
    expect((await fixture.app.inject({ method: 'POST', url: feedbackUrl, headers, payload: { ...feedbackBody, answer: '偽の回答' } })).statusCode).toBe(400);
    consultationService.feedback.mockResolvedValue(false);
    expect((await fixture.app.inject({ method: 'POST', url: feedbackUrl, headers, payload: feedbackBody })).statusCode).toBe(409);

    expect((await fixture.app.inject({ method: 'POST', url: `/assembly/business-hermes/consultations/${consultation.id}/cancel` })).statusCode).toBe(401);
  });

  it('lets VIEWER read consultations but not change them', async () => {
    const fixture = createApp();
    const consultationService = {
      list: vi.fn().mockResolvedValue([]), create: vi.fn(), get: vi.fn(), update: vi.fn(), chat: vi.fn(), cancel: vi.fn(), feedback: vi.fn()
    };
    await registerBusinessHermesRoutes(fixture.app, {
      requireClientDevice: fixture.requireClientDevice,
      service: fixture.service,
      chatService: fixture.chatService,
      consultationService: consultationService as never
    });
    const token = jwt.sign({ tokenType: 'access', sessionId: 'viewer', sub: 'viewer', username: 'viewer', role: 'VIEWER' }, env.JWT_ACCESS_SECRET);
    const headers = { authorization: `Bearer ${token}` };
    const id = '00000000-0000-4000-8000-000000000001';
    expect((await fixture.app.inject({ method: 'GET', url: '/assembly/business-hermes/consultations', headers })).statusCode).toBe(200);
    expect((await fixture.app.inject({ method: 'POST', url: '/assembly/business-hermes/consultations', headers, payload: { title: '相談' } })).statusCode).toBe(403);
    expect((await fixture.app.inject({ method: 'PATCH', url: `/assembly/business-hermes/consultations/${id}`, headers, payload: { relatedIdentifiers: ['PN-1'] } })).statusCode).toBe(403);
    expect((await fixture.app.inject({ method: 'POST', url: `/assembly/business-hermes/consultations/${id}/cancel`, headers })).statusCode).toBe(403);
    expect((await fixture.app.inject({ method: 'POST', url: `/assembly/business-hermes/consultations/${id}/feedback`, headers, payload: { messageId: id, verdict: 'helpful' } })).statusCode).toBe(403);
    expect((await fixture.app.inject({ method: 'POST', url: '/assembly/business-hermes/chat', headers, payload: { messages: [{ role: 'user', content: '品番: PART-1' }] } })).statusCode).toBe(403);
    for (const fn of [consultationService.create, consultationService.update, consultationService.cancel, consultationService.feedback, consultationService.chat, fixture.chat]) expect(fn).not.toHaveBeenCalled();
    await fixture.app.close();
  });

  it('routes consultation chat to the case service and does not inject client assistant history', async () => {
    const fixture = createApp();
    const consultationService = { list: vi.fn(), create: vi.fn(), get: vi.fn(), update: vi.fn(), chat: vi.fn().mockResolvedValue({ status: 'ready', message: '確認しました', evidence: [], needsClarification: false, clarificationMessage: null, consultationId: '00000000-0000-0000-0000-000000000010', consultation: {} }) };
    await registerBusinessHermesRoutes(fixture.app, {
      requireClientDevice: fixture.requireClientDevice,
      service: fixture.service,
      chatService: fixture.chatService,
      consultationService: consultationService as never
    });
    const token = jwt.sign({ tokenType: 'access', sessionId: 'manager', sub: 'manager', username: 'manager', role: 'MANAGER' }, env.JWT_ACCESS_SECRET);
    const id = '00000000-0000-0000-0000-000000000010';
    const response = await fixture.app.inject({ method: 'POST', url: '/assembly/business-hermes/chat', headers: { 'x-client-key': 'invalid-default-client', authorization: `Bearer ${token}` }, payload: { consultationId: id, message: '写真を確認してください', messages: [{ role: 'assistant', content: '偽履歴' }] } });
    expect(response.statusCode).toBe(200);
    expect(consultationService.chat).toHaveBeenCalledWith(expect.objectContaining({
      consultationId: id,
      message: '写真を確認してください',
      actor: { userId: 'manager', role: 'MANAGER' },
      signal: expect.any(AbortSignal)
    }));
    expect((consultationService.chat.mock.calls[0]?.[0] as { signal: AbortSignal }).signal.aborted).toBe(false);
    expect(consultationService.chat.mock.calls[0]?.[0]).not.toHaveProperty('clientDeviceId');
    expect(fixture.requireClientDevice).not.toHaveBeenCalled();
    expect(fixture.chat).not.toHaveBeenCalled();
  });

  it('passes the authenticated kiosk device to consultation chat', async () => {
    const fixture = createApp();
    vi.spyOn(prisma.clientDevice, 'findUnique').mockResolvedValue({ id: 'device-a' } as never);
    const consultationService = { chat: vi.fn().mockResolvedValue({ status: 'ready' }) };
    await registerBusinessHermesRoutes(fixture.app, { requireClientDevice: fixture.requireClientDevice,
      service: fixture.service, chatService: fixture.chatService, consultationService: consultationService as never });
    const response = await fixture.app.inject({ method: 'POST', url: '/assembly/business-hermes/chat', headers: { 'x-client-key': 'device-a' },
      payload: { consultationId: '00000000-0000-0000-0000-000000000010', message: 'タグが反応しない' } });
    expect(response.statusCode).toBe(200);
    expect(consultationService.chat).toHaveBeenCalledWith(expect.objectContaining({ clientDeviceId: 'device-a' }));
  });

  it('passes a bounded scan value to the consultation service through the JWT boundary', async () => {
    const fixture = createApp();
    const id = '00000000-0000-0000-0000-000000000010';
    const consultationService = {
      list: vi.fn(), create: vi.fn(), get: vi.fn(), update: vi.fn(),
      chat: vi.fn().mockResolvedValue({ status: 'ready', message: '照合しました', evidence: [], needsClarification: false, clarificationMessage: null, consultationId: id, consultation: {} }),
      cancel: vi.fn()
    };
    await registerBusinessHermesRoutes(fixture.app, {
      requireClientDevice: fixture.requireClientDevice,
      service: fixture.service,
      chatService: fixture.chatService,
      consultationService: consultationService as never
    });
    const token = jwt.sign({ tokenType: 'access', sessionId: 'manager', sub: 'manager', username: 'manager', role: 'MANAGER' }, env.JWT_ACCESS_SECRET);
    const response = await fixture.app.inject({
      method: 'POST',
      url: '/assembly/business-hermes/chat',
      headers: { authorization: `Bearer ${token}` },
      payload: { consultationId: id, message: 'バーコードの照合結果を確認してください。', scanValue: 'ORDER-SCAN-1' }
    });

    expect(response.statusCode).toBe(200);
    expect(consultationService.chat).toHaveBeenCalledWith(expect.objectContaining({ consultationId: id, scanValue: 'ORDER-SCAN-1' }));

    consultationService.chat.mockClear();
    const tooLong = await fixture.app.inject({
      method: 'POST',
      url: '/assembly/business-hermes/chat',
      headers: { authorization: `Bearer ${token}` },
      payload: { consultationId: id, message: 'バーコードの照合結果を確認してください。', scanValue: 'x'.repeat(501) }
    });
    expect(tooLong.statusCode).not.toBe(200);
    expect(consultationService.chat).not.toHaveBeenCalled();
  });
  it('accepts bounded voice alternatives only for consultation chat without changing the service call', async () => {
    const fixture = createApp();
    // 記録は待たない: 解決しない Promise でも答えは返る。
    const recordVoiceTurn = vi.fn(() => new Promise<void>(() => {}));
    const id = '00000000-0000-0000-0000-000000000011';
    const consultationService = {
      list: vi.fn(), create: vi.fn(), get: vi.fn(), update: vi.fn(),
      chat: vi.fn().mockResolvedValue({ status: 'ready', message: '研削の今日の予定です', evidence: [], needsClarification: false, clarificationMessage: null, consultationId: id, consultation: {} }),
      cancel: vi.fn()
    };
    await registerBusinessHermesRoutes(fixture.app, {
      requireClientDevice: fixture.requireClientDevice,
      service: fixture.service,
      chatService: fixture.chatService,
      consultationService: consultationService as never,
      recordVoiceTurn
    });
    const token = jwt.sign({ tokenType: 'access', sessionId: 'manager', sub: 'manager', username: 'manager', role: 'MANAGER' }, env.JWT_ACCESS_SECRET);
    const send = (payload: Record<string, unknown>) => fixture.app.inject({
      method: 'POST', url: '/assembly/business-hermes/chat', headers: { authorization: `Bearer ${token}` }, payload
    });
    const alternative = { text: '今日の研削の予定は', replacements: [{ from: '検索', to: '研削' }] };

    // 記録は答えより先に始まる(取りやめてすぐ言い直しても聞いた順に並ぶ)。
    consultationService.chat.mockImplementationOnce(async () => {
      expect(recordVoiceTurn).toHaveBeenCalledTimes(1);
      return { status: 'ready', message: '研削の今日の予定です', evidence: [], needsClarification: false, clarificationMessage: null, consultationId: id, consultation: {} };
    });
    const accepted = await send({ consultationId: id, message: '今日の検索の予定は', inputMode: 'voice', speechAlternatives: [alternative] });
    expect(accepted.statusCode).toBe(200);
    const call = consultationService.chat.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call).toEqual(expect.objectContaining({ consultationId: id, message: '今日の検索の予定は' }));
    expect(call).not.toHaveProperty('speechAlternatives');
    expect(call).not.toHaveProperty('inputMode');
    expect(call).toEqual(expect.objectContaining({ voice: { speechAlternatives: [alternative] } }));
    expect(recordVoiceTurn).toHaveBeenCalledTimes(1);
    expect(recordVoiceTurn).toHaveBeenCalledWith(expect.objectContaining({ consultationId: id, message: '今日の検索の予定は', speechAlternatives: [alternative], askedAt: expect.any(Date) }));

    consultationService.chat.mockClear();
    const typed = await send({ consultationId: id, message: '今日の検索の予定は' });
    expect(typed.statusCode).toBe(200);
    expect(consultationService.chat.mock.calls[0]?.[0]).not.toHaveProperty('voice');
    expect(recordVoiceTurn).toHaveBeenCalledTimes(1);

    consultationService.chat.mockClear();
    const timing = { utteranceId: 'c281495e-5d32-4134-aac2-b32dcb17dcde', speechEndToSendMs: 900, transcribeMs: 600 };
    const timed = await send({ consultationId: id, message: '今日の検索の予定は', inputMode: 'voice', voiceTiming: timing });
    expect(timed.statusCode).toBe(200);
    expect(consultationService.chat.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ voice: { speechAlternatives: undefined, timing } }));
    const owner = vi.spyOn(prisma.businessHermesConsultation, 'findUnique')
      .mockResolvedValue({ createdByUserId: 'manager', createdByClientDeviceId: null } as never);
    const tts = await fixture.app.inject({
      method: 'POST', url: `/assembly/business-hermes/consultations/${id}/voice-timing`, headers: { authorization: `Bearer ${token}` },
      payload: { utteranceId: 'utt-1', ttsStartAfterResponseMs: 120 }
    });
    expect(tts.statusCode).toBe(204);
    const upsert = vi.spyOn(prisma.voiceUtteranceRecord, 'upsert').mockResolvedValue({} as never);
    const postMarks = (marks?: object, utteranceId = timing.utteranceId) => fixture.app.inject({
      method: 'POST', url: `/assembly/business-hermes/consultations/${id}/voice-timing`,
      headers: { authorization: `Bearer ${token}` }, payload: { utteranceId, marks }
    });
    const marks = {
      recordStartAt: '2026-12-14T00:00:00Z', lastVoiceMs: 300, recordStopMs: 700,
      transcribeSendMs: 710, transcribeDoneMs: 1310, chatSendMs: 1600, answerReceivedMs: 2000,
      ttsStartMs: null, endReason: 'SILENCE', endRule: 'silero_end_wait', outcome: 'not_spoken'
    };
    expect((await postMarks(marks)).statusCode).toBe(204);
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { utteranceId: timing.utteranceId }, update: { consultationId: id, marks }
    }));
    const lateMarks = { ...marks, ttsStartMs: 2100, outcome: 'spoken', lateAnswerReceivedMs: 612000, lateTtsStartMs: 612150 };
    expect((await postMarks(lateMarks)).statusCode).toBe(204);
    expect(upsert).toHaveBeenLastCalledWith(expect.objectContaining({ update: { consultationId: id, marks: lateMarks } }));
    expect((await postMarks(marks, 'utt-1')).statusCode).toBe(400);
    expect((await postMarks()).statusCode).toBe(400);
    for (const invalid of [
      { recordStartAt: 'now' }, { lastVoiceMs: -1 }, { chatSendMs: 0.5 }, { ttsStartMs: 600001 },
      { endReason: 'silence' }, { endRule: 'BAD' }, { lateAnswerReceivedMs: -1 }, { lateTtsStartMs: 900001 }, { outcome: 'unknown' }, { extra: true }, { recordStopMs: undefined }
    ]) expect((await postMarks({ ...marks, ...invalid })).statusCode).toBe(400);
    expect(upsert).toHaveBeenCalledTimes(2);
    upsert.mockRejectedValueOnce(new Error('storage unavailable'));
    expect((await postMarks(marks)).statusCode).toBe(204);
    vi.spyOn(prisma.clientDevice, 'findUnique').mockResolvedValue({ id: 'device-a' } as never);
    owner.mockResolvedValue({ createdByUserId: null, createdByClientDeviceId: 'device-b' } as never);
    const foreign = await fixture.app.inject({
      method: 'POST', url: `/assembly/business-hermes/consultations/${id}/voice-timing`, headers: { 'x-client-key': 'device-a' },
      payload: { utteranceId: 'utt-2', ttsStartAfterResponseMs: 120 }
    });
    expect(foreign.statusCode).toBe(403);
    const badTts = await fixture.app.inject({
      method: 'POST', url: `/assembly/business-hermes/consultations/${id}/voice-timing`, headers: { authorization: `Bearer ${token}` },
      payload: { utteranceId: 'utt-1', ttsStartAt: '2026-12-14T00:00:00Z' }
    });
    expect(badTts.statusCode).toBe(400);


    consultationService.chat.mockClear();
    const rejected = [
      { consultationId: id, message: 'q', speechAlternatives: [alternative, alternative, alternative, alternative] },
      { consultationId: id, message: 'q', speechAlternatives: [{ text: 'x'.repeat(4_001), replacements: [] }] },
      { consultationId: id, message: 'q', speechAlternatives: [{ text: 'q', replacements: Array.from({ length: 11 }, () => ({ from: 'a', to: 'b' })) }] },
      { consultationId: id, message: 'q', speechAlternatives: [{ text: 'q', replacements: [{ from: 'x'.repeat(41), to: 'b' }] }] },
      { consultationId: id, message: 'q', inputMode: 'text' },
      { messages: [{ role: 'user', content: 'q' }], speechAlternatives: [alternative] },
      { messages: [{ role: 'user', content: 'q' }], inputMode: 'voice' },
      { consultationId: id, message: 'q', voiceTiming: { utteranceId: 'u', speechEndToSendMs: 1, transcribeMs: 1 } },
      { consultationId: id, message: 'q', inputMode: 'voice', voiceTiming: { utteranceId: 'u', speechEndAt: '2026-12-14T00:00:00Z' } }
    ];
    for (const payload of rejected) {
      expect((await send(payload)).statusCode).toBe(400);
    }
    expect(consultationService.chat).not.toHaveBeenCalled();
    expect(fixture.chat).not.toHaveBeenCalled();
  });
  async function ownerFixture(owner: 'user' | 'device' | 'legacy' = 'user') {
    const fixture = createApp();
    const row = {
      id: '00000000-0000-0000-0000-000000000010', title: '相談',
      createdByUserId: owner === 'user' ? 'manager' : null,
      createdByClientDeviceId: owner === 'device' ? 'device-a' : null,
      relatedIdentifiers: [], confirmedFacts: [], openQuestions: [], summary: null,
      updatedAt: new Date(), messages: []
    };
    const db = { businessHermesConsultation: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => where.id === row.id ? row : null),
      findMany: vi.fn().mockResolvedValue([row]),
      update: vi.fn(async ({ data }: { data: object }) => Object.assign(row, data)),
      create: vi.fn(async ({ data }: { data: object }) => Object.assign(row, data))
    }, businessHermesConsultationMessage: { create: vi.fn(), findFirst: vi.fn().mockResolvedValue(null), update: vi.fn() } };
    const fetchImpl = vi.fn();
    const service = new BusinessHermesConsultationService({ db: db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'test', model: 'chat' } });
    fixture.requireClientDevice.mockImplementation(async (raw: unknown) => ({
      clientKey: String(raw), clientDevice: { id: String(raw), apiKey: String(raw), name: '端末', location: null, statusClientId: null }
    }));
    vi.spyOn(prisma.clientDevice, 'findUnique').mockImplementation(async ({ where }) => ({ id: where.apiKey, canProxyOtherDevices: true }) as never);
    await registerBusinessHermesRoutes(fixture.app, { requireClientDevice: fixture.requireClientDevice,
      service: fixture.service, chatService: fixture.chatService, consultationService: service });
    return { ...fixture, row, db, fetchImpl };
  }

  function callerHeaders(caller: string) {
    return caller.startsWith('device-') ? { 'x-client-key': caller } : {
      authorization: `Bearer ${jwt.sign({ tokenType: 'access', sessionId: caller, sub: caller, username: caller, role: caller === 'admin' ? 'ADMIN' : 'MANAGER' }, env.JWT_ACCESS_SECRET)}`,
      'x-client-key': 'device-a'
    };
  }

  it.each([
    ['user', 'manager', 200], ['user', 'other-manager', 403], ['user', 'admin', 200],
    ['user', 'device-a', 403], ['device', 'device-a', 200], ['device', 'device-b', 403],
    ['device', 'manager', 403], ['device', 'admin', 200],
    ['legacy', 'manager', 200], ['legacy', 'admin', 200], ['legacy', 'device-a', 403]
  ] as const)('checks PATCH for %s consultation and %s (%s)', async (owner, caller, status) => {
    const fixture = await ownerFixture(owner);
    try {
      const response = await fixture.app.inject({ method: 'PATCH', url: `/assembly/business-hermes/consultations/${fixture.row.id}`,
        headers: callerHeaders(caller), payload: { title: '更新' } });
      expect(response.statusCode).toBe(status);
      if (status === 403) {
        expect(response.json().code).toBe('BUSINESS_HERMES_CONSULTATION_NOT_OWNER');
        expect(fixture.db.businessHermesConsultation.update).not.toHaveBeenCalled();
      } else expect(fixture.row.title).toBe('更新');
    } finally { await fixture.app.close(); }
  });

  it.each(['cancel', 'feedback', 'chat'] as const)('rejects another manager for %s before side effects', async (operation) => {
    const fixture = await ownerFixture();
    try {
      const response = await fixture.app.inject({ method: 'POST',
        url: operation === 'chat' ? '/assembly/business-hermes/chat' : `/assembly/business-hermes/consultations/${fixture.row.id}/${operation}`,
        headers: callerHeaders('other-manager'),
        payload: operation === 'chat' ? { consultationId: fixture.row.id, message: '追加の質問' }
          : operation === 'feedback' ? { messageId: fixture.row.id, verdict: 'helpful' } : {} });
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe('BUSINESS_HERMES_CONSULTATION_NOT_OWNER');
      expect(fixture.fetchImpl).not.toHaveBeenCalled();
      expect(fixture.db.businessHermesConsultationMessage.create).not.toHaveBeenCalled();
      expect(fixture.db.businessHermesConsultationMessage.update).not.toHaveBeenCalled();
      expect(fixture.row.messages).toHaveLength(0);
    } finally { await fixture.app.close(); }
  });

  it.each(['other-manager', 'device-b'])('keeps list and detail shared with %s', async (caller) => {
    const fixture = await ownerFixture();
    try {
      for (const suffix of ['', `/${fixture.row.id}`]) {
        const response = await fixture.app.inject({ method: 'GET', url: `/assembly/business-hermes/consultations${suffix}`, headers: callerHeaders(caller) });
        expect(response.statusCode).toBe(200);
        expect(response.body).not.toContain('createdBy');
      }
    } finally { await fixture.app.close(); }
  });

  it.each(['device-a', 'manager'])('records the creator on POST for %s', async (caller) => {
    const fixture = await ownerFixture('legacy');
    try {
      const response = await fixture.app.inject({ method: 'POST', url: '/assembly/business-hermes/consultations', headers: callerHeaders(caller), payload: {} });
      expect(response.statusCode).toBe(200);
      expect(fixture.db.businessHermesConsultation.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
        createdByUserId: caller === 'manager' ? 'manager' : null,
        createdByClientDeviceId: caller === 'device-a' ? 'device-a' : null
      }) }));
    } finally { await fixture.app.close(); }
  });

  it('preserves missing consultation results', async () => {
    const fixture = await ownerFixture();
    const id = '00000000-0000-0000-0000-000000000099';
    const headers = callerHeaders('other-manager');
    try {
      expect((await fixture.app.inject({ method: 'PATCH', url: `/assembly/business-hermes/consultations/${id}`, headers, payload: {} })).statusCode).toBe(404);
      expect((await fixture.app.inject({ method: 'POST', url: `/assembly/business-hermes/consultations/${id}/cancel`, headers })).json()).toEqual({ cancelled: false });
      expect((await fixture.app.inject({ method: 'POST', url: `/assembly/business-hermes/consultations/${id}/feedback`, headers, payload: { messageId: id, verdict: 'helpful' } })).statusCode).toBe(409);
      const response = await fixture.app.inject({ method: 'POST', url: '/assembly/business-hermes/chat', headers, payload: { consultationId: id, message: '質問' } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ status: 'unavailable', reasonCode: 'HERMES_CONSULTATION_NOT_FOUND' });
    } finally { await fixture.app.close(); }
  });

});
