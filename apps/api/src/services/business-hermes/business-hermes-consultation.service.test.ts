import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { logger } from '../../lib/logger.js';
import { env } from '../../config/env.js';
import { otherUseMessage } from '../inference/business-waiting-turn.js';
import { InferenceDeferredError } from '../inference/ports/text-completion.port.js';
import { sendSlackNotification } from '../notifications/slack-webhook.js';

vi.mock('../notifications/slack-webhook.js', () => ({ sendSlackNotification: vi.fn().mockResolvedValue(undefined) }));

import { BusinessHermesConsultationService, troubleCategory } from './business-hermes-consultation.service.js';
import { CACHED_QUESTION_PREFIX, SOURCE_QUESTION_PREFIX } from './business-hermes-answer-cache.js';
import { projectTrustedEvidence } from './business-hermes-evidence.js';
import { KioskOperationGuideIndex } from '../assembly/kiosk-operation-guide.service.js';
import { masterNamesSubjectResolver } from '../assembly/kiosk-operation-guide-subject.js';
import * as availability from '../system/local-llm-availability.js';
import * as runtimeReady from './business-hermes-runtime-ready.js';
import * as speechVocabulary from '../assembly/procedure-speech-vocabulary.js';
import * as lattice from '../assembly/procedure-speech-lattice.js';
import { VOICE_UNSUPPORTED_ANSWER, VOICE_UNCLEAR_ANSWER, BusinessHermesVoiceAnswer } from './business-hermes-voice-answer.js';
import { modelState, signageToolProposal } from './business-hermes-responses.js';

const testCaller = { kind: 'user', userId: 'manager', role: 'MANAGER' } as const;

const consultationId = '00000000-0000-0000-0000-000000000010';

// Existing projection/runtime tests exercise a continuing consultation.
function dbFixture(newConsultation = false, fixtureId = consultationId) {
  const messages: Array<{ id: string; role: string; content: string; evidence: unknown; confirmation?: unknown; searchDiagnostics?: unknown; createdAt: Date }> = [];
  const row = {
    id: fixtureId,
    createdByUserId: null,
    createdByClientDeviceId: null,
    title: null,
    relatedIdentifiers: [],
    confirmedFacts: [],
    openQuestions: [],
    summary: null as string | null,
    hermesConversationId: 'hermes-conversation-1',
    updatedAt: new Date(),
    messages
  };
  const db = {
    businessHermesConsultation: {
      findUnique: vi.fn(async (input: { select?: Record<string, boolean> }) => input.select ? Object.fromEntries(Object.keys(input.select).map((key) => [key, (row as Record<string, unknown>)[key]])) : { ...row, messages: [...messages].reverse().concat(newConsultation ? [] : [{ id: 'previous-user', role: 'user', content: '以前の相談', evidence: [], createdAt: new Date(0) }]) }),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { Object.assign(row, data); row.updatedAt = new Date(); return row; }),
      create: vi.fn()
    },
      businessHermesConsultationMessage: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; consultationId: string; role: string } }) => where.consultationId === fixtureId ? messages.find((m) => m.id === where.id && m.role === where.role) ?? null : null),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = messages.find((entry) => entry.id === where.id)!;
        Object.assign(row, data);
        return row;
      }),
      create: vi.fn(async ({ data }: { data: { role: string; content: string; evidence: unknown; confirmation?: unknown; searchDiagnostics?: unknown } }) => {
        const message = { id: `message-${messages.length + 1}`, ...data, createdAt: new Date(Date.now() + messages.length) };
        messages.push(message);
        return message;
      })
    },
    workInstructionAsset: {
      findMany: vi.fn().mockResolvedValue([{ id: 'asset-1', mimeType: 'image/jpeg' }])
    }
  };
  return { db, row, messages };
}

function troubleFixture(fixtureId = consultationId) {
  const fixture = dbFixture(true, fixtureId);
  const device = { id: 'device-a', name: 'Kiosk A', location: '工場 - A', statusClientId: 'status-a', siteKey: '工場' };
  type InquiryMessage = { threadId: string; side: string; body: string; authorClientDeviceId: string; createdAt: Date };
  type Thread = { id: string; kind: string; senderClientDeviceId: string; page: string; createdAt: Date; lastMessageAt: Date; receiverUnread: boolean };
  const threads: Thread[] = [];
  const inquiryMessages: InquiryMessage[] = [];
  const notices: Array<{ kind: string; noticeKey: string | null; noticeTitle: string; noticeResolvedAt: Date | null }> = [];
  const inquiryDb = {
    clientDevice: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => where.id === device.id ? device : null) },
    kioskInquiryThread: {
      findMany: vi.fn(async ({ where }: { where: { kind: string; noticeResolvedAt: null } }) => notices.filter(notice => notice.kind === where.kind && notice.noticeResolvedAt === where.noticeResolvedAt)),
      findFirst: vi.fn(async ({ where }: { where: { kind: string; senderClientDeviceId: string; page: string; createdAt: { gte: Date } } }) => threads.find(thread =>
        thread.kind === where.kind && thread.senderClientDeviceId === where.senderClientDeviceId && thread.page === where.page && thread.createdAt >= where.createdAt.gte) ?? null),
      create: vi.fn(async ({ data }: { data: Omit<Thread, 'id' | 'kind' | 'createdAt' | 'receiverUnread'> & { messages: { create: Omit<InquiryMessage, 'threadId'> } } }) => {
        const { messages, ...fields } = data;
        const thread = { id: `thread-${threads.length + 1}`, kind: 'INQUIRY', createdAt: new Date(), receiverUnread: true, ...fields };
        threads.push(thread);
        inquiryMessages.push({ threadId: thread.id, ...messages.create });
        return thread;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Thread> }) => Object.assign(threads.find(thread => thread.id === where.id)!, data))
    },
    kioskInquiryMessage: { create: vi.fn(async ({ data }: { data: InquiryMessage }) => { inquiryMessages.push(data); return data; }) }
  };
  const db = { ...fixture.db, ...inquiryDb, $transaction: vi.fn(async (callback: (tx: typeof inquiryDb) => Promise<string>) => callback(inquiryDb)) };
  const basic = { id: 'common/troubleshooting.md#1', file: 'common/troubleshooting.md', screen: '困ったとき', routes: [], keywords: ['タグ'], heading: '基本の手順', body: '1. 状態を確認する。' };
  const trouble = { ...basic, id: 'common/troubleshooting.md#2', heading: 'よくある困りごととその場の対処', body: 'タグを離してかざし直す。' };
  const operationGuide = {
    isEnabled: () => true, familiesForScreen: vi.fn(() => []), familyMatchStrength: vi.fn(() => 'none' as const), matchStrength: vi.fn((): 'screen' | 'keyword' | 'none' => 'screen'), unknownTerms: vi.fn((question: string) => [question]),
    search: vi.fn(() => ({ results: [{ ...trouble, truncated: false, score: 3 }], total: 1, hasMore: false })),
    bestSection: vi.fn((): typeof trouble | null => trouble),
    detail: vi.fn((id: string) => ({ ...(id === basic.id ? basic : trouble), siblings: [{ id: basic.id, heading: basic.heading }] }))
  };
  const fetchImpl = vi.fn();
  const sourceResolver = { resolveAndSearch: vi.fn().mockResolvedValue({ resolution: { fields: [], unresolvedConditions: [] }, conditions: null, result: null, evidence: [] }) };
  const answerCache = { suggest: vi.fn().mockResolvedValue(null), candidates: vi.fn().mockResolvedValue([]), answer: vi.fn() };
  const subjectResolver = { resolve: vi.fn().mockResolvedValue([]) };
  const deps = { db: db as never, operationGuide, subjectResolver, fetchImpl, sourceResolver, answerCache,
    config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } };
  const service = new BusinessHermesConsultationService(deps);
  return { ...fixture, db, device, threads, inquiryMessages, notices, operationGuide, subjectResolver, fetchImpl, sourceResolver, answerCache, service, deps };
}

const troubleQuestion = 'タグをかざしても反応しない';

async function reportTrouble(service: BusinessHermesConsultationService, id = consultationId, question = troubleQuestion) {
  const first = await service.chat({ caller: testCaller, consultationId: id, message: question, clientDeviceId: 'device-a' });
  const selection = { prompt: first.confirmation!.prompt, option: first.confirmation!.options![0]! };
  return service.chat({ caller: testCaller, consultationId: id, message: selection.option, selection, clientDeviceId: 'device-a' });
}

describe('troubleCategory', () => {
  it.each([
    [troubleQuestion, 'card_reader'], ['バーコードが読めない', 'barcode_reader'], ['印刷できない', 'printer'],
    ['Wi-Fiが切れた', 'network'], ['画面が固まった', 'screen'], ['エラーが出る', 'other'], ['自主検査の始め方', null],
    ['カードとバーコードでエラー', 'card_reader'], ['バーコードのラベルを印刷できない', 'barcode_reader'],
    ['ネットワークの画面が表示されない', 'network']
  ])('classifies %s as %s', (question, category) => expect(troubleCategory(question!)).toBe(category));
});

describe('deterministic trouble intake', () => {
  afterEach(() => vi.mocked(sendSlackNotification).mockClear());

  it.each([false, true])('logs only the trouble route fields (guideMiss=%s)', async (guideMiss) => {
    const fixture = troubleFixture();
    if (guideMiss) fixture.operationGuide.bestSection.mockReturnValue(null);
    const append = vi.fn().mockResolvedValue(undefined);
    const service = new BusinessHermesConsultationService({ ...fixture.deps, receiptLog: { append } });
    const question = troubleQuestion + '。'.repeat(200);
    expect((await reportTrouble(service, consultationId, question)).status).toBe('ready');
    expect(append.mock.calls).toEqual([[{ consultationRoute: {
      route: 'trouble_report', guideMiss, direct: true, question: question.slice(0, 200)
    } }]]);
  });

  it('answers a direct route without a receipt log dependency', async () => {
    const fixture = troubleFixture();
    expect((await reportTrouble(fixture.service)).status).toBe('ready');
  });

  it.each([
    { question: troubleQuestion, clientDeviceId: 'device-a', offered: true },
    { question: troubleQuestion, clientDeviceId: undefined, offered: false },
    { question: '自主検査の始め方', clientDeviceId: 'device-a', offered: false }
  ])('offers trouble first only for device trouble: $question / $clientDeviceId', async ({ question, clientDeviceId, offered }) => {
    const fixture = troubleFixture();
    const first = await fixture.service.chat({ caller: testCaller, consultationId, message: question, clientDeviceId });
    expect(first.confirmation!.options!.includes('不具合を知らせる')).toBe(offered);
    if (offered) expect(first.confirmation!.options![0]).toBe('不具合を知らせる');
    expect(fixture.fetchImpl).not.toHaveBeenCalled();
  });

  it('retains trouble first when cached and source choices replace recipes', async () => {
    const fixture = troubleFixture();
    fixture.answerCache.suggest.mockResolvedValue('既存の質問');
    fixture.answerCache.candidates.mockResolvedValue(['記録の候補']);
    const first = await fixture.service.chat({ caller: testCaller, consultationId, message: troubleQuestion, clientDeviceId: fixture.device.id });
    expect(first.confirmation!.options).toEqual(['不具合を知らせる', `${CACHED_QUESTION_PREFIX}既存の質問`, '記録の候補', '自分の言葉で補足する']);
  });

  it('creates an inquiry, notifies Slack, and persists guide and note without inference', async () => {
    const fixture = troubleFixture();
    const result = await reportTrouble(fixture.service);
    expect(result).toMatchObject({ status: 'ready', needsClarification: false, guide: { screen: '困ったとき', note: expect.stringContaining('担当者に伝えました') } });
    expect(result.guide!.sections.map(section => section.heading)).toEqual(['基本の手順', 'よくある困りごととその場の対処']);
    expect(fixture.threads).toHaveLength(1);
    expect(fixture.threads[0]).toMatchObject({ kind: 'INQUIRY', senderClientDeviceId: fixture.device.id, page: 'chat-trouble:card_reader', receiverUnread: true });
    expect(fixture.inquiryMessages).toEqual([expect.objectContaining({ side: 'SENDER', body: `Chat から自動受付: ${troubleQuestion}`, authorClientDeviceId: fixture.device.id })]);
    expect(sendSlackNotification).toHaveBeenCalledWith({ clientId: fixture.device.id, clientName: fixture.device.name, location: fixture.device.location,
      page: 'chat-trouble:card_reader', message: `Chat から自動受付: ${troubleQuestion}`, requestId: consultationId });
    expect(result.message).toBe(`困ったとき\n\n${result.guide!.sections.map(section => `**${section.heading}**\n${section.body}`).join('\n\n')}\n\n${result.guide!.note}`);
    expect(fixture.messages.at(-1)?.evidence).toEqual({ items: [], visible: false, visibleIds: [], recordIds: [], guide: result.guide });
    expect((await fixture.service.get(consultationId))?.messages.at(-1)).toMatchObject({ guide: result.guide,
      searchDiagnostics: [{ kind: 'business-hermes-route-v1', route: 'trouble_report', direct: true, known: false, guideMiss: false, threadId: 'thread-1' }] });
    expect(fixture.row.openQuestions).toEqual([]);
    expect(fixture.operationGuide.bestSection).toHaveBeenCalledWith(troubleQuestion, { families: [] });
    expect(fixture.sourceResolver.resolveAndSearch).toHaveBeenCalledTimes(1);
    expect(fixture.fetchImpl).not.toHaveBeenCalled();
  });

  it.each([false, true])('reuses an inquiry within 24h, but creates after expiry (expired=%s)', async (expired) => {
    const fixture = troubleFixture();
    await reportTrouble(fixture.service);
    fixture.threads[0]!.receiverUnread = false;
    fixture.threads[0]!.createdAt = new Date(Date.now() - (expired ? 25 : 23) * 60 * 60 * 1000);
    const secondId = '00000000-0000-0000-0000-000000000011';
    const second = dbFixture(true, secondId);
    const service = new BusinessHermesConsultationService({ ...fixture.deps, db: { ...fixture.db, ...second.db } as never });
    const result = await reportTrouble(service, secondId);
    expect(fixture.threads).toHaveLength(expired ? 2 : 1);
    expect(fixture.inquiryMessages).toHaveLength(2);
    expect(fixture.inquiryMessages[1]!.threadId).toBe(expired ? 'thread-2' : 'thread-1');
    expect(fixture.db.kioskInquiryThread.update).toHaveBeenCalledTimes(expired ? 0 : 1);
    expect(fixture.threads.at(-1)?.receiverUnread).toBe(true);
    expect(result.guide!.note).toContain('担当者に伝えました');
    expect(sendSlackNotification).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])('recognizes the grouped SD notice only while this terminal is in it (member=%s)', async (member) => {
    vi.stubEnv('CLIENT_HEARTBEAT_CLIENT_ID_PATTERN', '^status-');
    const fixture = troubleFixture();
    fixture.notices.push({ kind: 'SYSTEM_NOTICE', noticeKey: 'storage-group:root_filesystem_read_only', noticeTitle: 'SDカード 2台', noticeResolvedAt: null });
    const findMany = vi.fn().mockResolvedValue([{ clientId: member ? 'status-a' : 'status-b' }]);
    const service = new BusinessHermesConsultationService({ ...fixture.deps, db: { ...fixture.db, clientLog: { findMany } } as never });
    const result = await reportTrouble(service);
    vi.unstubAllEnvs();
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ distinct: ['clientId'] }));
    if (member) expect(result.guide!.note).toBe('この端末の不調(SDカード 2台)は既に把握しています。復旧をお待ちください。');
    else expect(result.guide!.note).toContain('担当者に伝えました');
  });
  it.each(['status:status-a:disk', JSON.stringify(['card_reader', 'status-a', 'offline'])])('recognizes an unresolved device notice: %s', async (noticeKey) => {
    const fixture = troubleFixture();
    fixture.notices.push({ kind: 'SYSTEM_NOTICE', noticeKey, noticeTitle: 'リーダー停止', noticeResolvedAt: null });
    const result = await reportTrouble(fixture.service);
    expect(result.guide!.note).toBe('この端末の不調(リーダー停止)は既に把握しています。復旧をお待ちください。');
    expect(fixture.db.kioskInquiryThread.create).not.toHaveBeenCalled();
    expect(fixture.db.kioskInquiryMessage.create).not.toHaveBeenCalled();
    expect(sendSlackNotification).not.toHaveBeenCalled();
    expect(fixture.messages.at(-1)?.searchDiagnostics).toEqual([{ kind: 'business-hermes-route-v1', route: 'trouble_report', direct: true, known: true, guideMiss: false }]);
  });

  it('ignores other devices, resolved notices and malformed notice keys', async () => {
    const fixture = troubleFixture();
    for (const noticeKey of ['status:status-a-other:disk', JSON.stringify(['disk', 'status-b']), '{broken', JSON.stringify({ clientId: 'status-a' }), null]) {
      fixture.notices.push({ kind: 'SYSTEM_NOTICE', noticeKey, noticeTitle: '無関係', noticeResolvedAt: null });
    }
    fixture.notices.push({ kind: 'SYSTEM_NOTICE', noticeKey: 'status:status-a:disk', noticeTitle: '復旧済み', noticeResolvedAt: new Date() });
    expect((await reportTrouble(fixture.service)).guide!.note).toContain('担当者に伝えました');
    expect(fixture.threads).toHaveLength(1);
  });

  it('returns the guide and manual contact note when the device disappeared', async () => {
    const fixture = troubleFixture();
    fixture.db.clientDevice.findUnique.mockResolvedValue(null);
    expect((await reportTrouble(fixture.service)).guide!.note).toBe('担当者への連絡は『お問い合わせ』から送ってください。');
    expect(fixture.threads).toHaveLength(0);
    expect(sendSlackNotification).not.toHaveBeenCalled();
  });

  it('reports a guide miss in plain text while still accepting the inquiry', async () => {
    const fixture = troubleFixture();
    fixture.operationGuide.bestSection.mockReturnValue(null);
    const result = await reportTrouble(fixture.service);
    expect(result.guide).toBeUndefined();
    expect(result.message).toBe('この不調のその場の対処はまだ書かれていません。\n\n担当者に伝えました。受け取る端末の「お問い合わせ」に届いています。');
    expect(fixture.messages.at(-1)?.searchDiagnostics).toEqual([expect.objectContaining({ guideMiss: true })]);
    expect(fixture.threads).toHaveLength(1);
  });

  it('passes device context through an automatic intent selection', async () => {
    const fixture = troubleFixture();
    const service = new BusinessHermesConsultationService({ ...fixture.deps,
      openJevIntentSelector: { selectIntent: vi.fn(async ({ options }) => options[0]!) } });
    const result = await service.chat({ caller: testCaller, consultationId, message: troubleQuestion, clientDeviceId: fixture.device.id });
    expect(result.guide!.note).toContain('担当者に伝えました');
    expect(fixture.threads).toHaveLength(1);
    expect(fixture.fetchImpl).not.toHaveBeenCalled();
  });

  it('keeps the accepted answer when Slack rejects', async () => {
    const fixture = troubleFixture();
    vi.mocked(sendSlackNotification).mockRejectedValueOnce(new Error('Slack unavailable'));
    expect((await reportTrouble(fixture.service)).guide!.note).toContain('担当者に伝えました');
    expect(fixture.threads).toHaveLength(1);
  });
});

function ambiguousSourceGrounding(request: string, values: ReadonlyArray<string>): BusinessHermesGroundedSearch {
  const candidates = values.map((value, index) => ({ kind: 'nonconformity' as const, field: 'originDepartmentName', value,
    code: `D-${index + 1}`, source: 'test', matchedTerms: ['機械課'] }));
  return {
    resolution: { version: 1, request, terms: ['機械課'], requestedKinds: ['nonconformity'], requestedLimit: 2,
      unresolvedConditions: [], ambiguous: true,
      fields: [{ kind: 'nonconformity', field: 'originDepartmentName', status: 'ambiguous', candidates }] },
    conditions: null, result: null, evidence: []
  };
}

function resolvedSourceGrounding(request: string, kind: 'nonconformity' | 'work_instruction', conditions: Readonly<Record<string, string | number>>): BusinessHermesGroundedSearch {
  return {
    resolution: { version: 1, request, terms: [], requestedKinds: [kind], requestedLimit: Number(conditions.limit ?? 10),
      unresolvedConditions: [], fields: [], ambiguous: false },
    conditions, result: { results: [], total: 0, limit: Number(conditions.limit ?? 10) }, evidence: []
  };
}

describe('BusinessHermesConsultationService', () => {
  it('runs the isolated OpenJev purpose and one-load responder without double source search or prefetch', async () => {
    const fixture = dbFixture(true);
    const evidence = {
      kind: 'nonconformity', id: 'nc-1', evidenceKey: 'nonconformity:nc-1', nonconformityNo: '00008196', partNumber: 'MD-1',
      originDepartmentName: '三島工場製造部機械課', discoveredOn: '2026-09-04', sourceVersionDate: '2026-09-06', text: '加工不良'
    };
    const grounding = {
      resolution: { version: 1 as const, request: '三島工場の機械課', terms: ['機械課'], requestedKinds: ['nonconformity' as const], requestedLimit: 1,
        unresolvedConditions: [], fields: [{ kind: 'nonconformity' as const, field: 'originDepartmentName', status: 'resolved' as const,
          candidates: [{ kind: 'nonconformity' as const, field: 'originDepartmentName', value: '三島工場製造部機械課', code: 'A', source: 'test', matchedTerms: ['機械課'] }],
          selected: { kind: 'nonconformity' as const, field: 'originDepartmentName', value: '三島工場製造部機械課', code: 'A', source: 'test', matchedTerms: ['機械課'] } }], ambiguous: false },
      conditions: { kind: 'nonconformity', limit: 1, originDepartmentName: '三島工場製造部機械課' },
      result: { results: [{ kind: 'nonconformity', id: 'nc-1', originDepartmentName: '三島工場製造部機械課' }], total: 1, limit: 1,
        sourceCounts: { nonconformity: { total: 1, returned: 1, returnedScope: 'returned_page' } } },
      evidence: [evidence]
    };
    const selectIntent = vi.fn().mockImplementation(async ({ options }: { options: ReadonlyArray<string> }) => options[0]);
    const resolveAndSearch = vi.fn().mockResolvedValue(grounding);
    const generate = vi.fn().mockResolvedValue({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ message: '根拠を確認しました。', needsClarification: false }) }] }] });
    const answerCache = { suggest: vi.fn().mockResolvedValue(null), candidates: vi.fn().mockResolvedValue([]), answer: vi.fn() };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, answerCache,
      sourceResolver: { resolveAndSearch }, openJevIntentSelector: { selectIntent }, openJevResponder: { generate } });

    const result = await service.chat({ caller: testCaller, consultationId, message: '三島工場の機械課の不適合を探して' });

    expect(result.status).toBe('ready');
    expect(result.message).toContain('不適合を1件確認しました');
    expect(selectIntent).toHaveBeenCalledTimes(1);
    expect(resolveAndSearch).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(fixture.messages.map((message) => message.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  it('grounds a fresh natural Chat turn without requiring evaluator-selected choices and preserves the generated answer', async () => {
    const fixture = dbFixture(true);
    const openJevGrounder = vi.fn().mockResolvedValue(undefined);
    const generate = vi.fn().mockResolvedValue({ status: 'completed', output_text: JSON.stringify({ message: '参照対象を指定してください。', needsClarification: true }) });
    const sourceResolver = { resolveAndSearch: vi.fn() };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, sourceResolver,
      openJevGrounder, openJevResponder: { generate }, answerCache: { suggest: vi.fn(), answer: vi.fn() } });
    const response = await service.chat({ caller: testCaller, consultationId, message: 'この資料の日付の意味を教えて' });
    expect(openJevGrounder).toHaveBeenCalledWith({ request: 'この資料の日付の意味を教えて', references: [], history: [] });
    expect(sourceResolver.resolveAndSearch).not.toHaveBeenCalled();
    expect(generate).toHaveBeenCalledTimes(1);
    expect(response.clarificationMessage).toBe('参照対象を指定してください。');
    expect(response.confirmation).toBeUndefined();
    expect(fixture.messages.map((entry) => entry.role)).toEqual(['user', 'assistant']);
  });

  it('keeps the original request and limit when a natural source candidate is selected', async () => {
    const fixture = dbFixture(true);
    const original = '三島工場の機械課の不適合を2件探して';
    const officialDepartment = '三島工場製造部機械課';
    const requests: string[] = [];
    const openJevGrounder = vi.fn(async ({ request }: { request: string }) => {
      requests.push(request);
      return requests.length === 1
        ? ambiguousSourceGrounding(request, [officialDepartment, '大阪工場製造部機械課'])
        : resolvedSourceGrounding(request, 'nonconformity', { kind: 'nonconformity', limit: 2, originDepartmentName: officialDepartment });
    });
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, openJevGrounder,
      openJevResponder: { generate: vi.fn().mockResolvedValue({ status: 'completed', output_text: JSON.stringify({ message: '確認しました。', needsClarification: false }) }) },
      answerCache: { suggest: vi.fn(), answer: vi.fn() } });

    const first = await service.chat({ caller: testCaller, consultationId, message: original });
    const selection = { prompt: first.confirmation!.prompt, option: officialDepartment };
    const result = await service.chat({ caller: testCaller, consultationId, message: officialDepartment, selection });

    expect(result.needsClarification).toBe(false);
    expect(requests).toEqual([original, `${original}\n${officialDepartment}`]);
  });

  it('does not prepend a pending source question to a free-text topic change', async () => {
    const fixture = dbFixture(true);
    const original = '三島工場の機械課の不適合を2件探して';
    const changedTopic = '品番MD000006698の公開されている研削の作業要領の内容を教えて';
    const requests: string[] = [];
    const openJevGrounder = vi.fn(async ({ request }: { request: string }) => {
      requests.push(request);
      return requests.length === 1
        ? ambiguousSourceGrounding(request, ['三島工場製造部機械課', '大阪工場製造部機械課'])
        : resolvedSourceGrounding(request, 'work_instruction', { kind: 'work_instruction', limit: 10, partNumber: 'MD000006698', shootingTarget: '研削' });
    });
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, openJevGrounder,
      openJevResponder: { generate: vi.fn().mockResolvedValue({ status: 'completed', output_text: JSON.stringify({ message: '要領を確認しました。', needsClarification: false }) }) },
      answerCache: { suggest: vi.fn(), answer: vi.fn() } });

    const first = await service.chat({ caller: testCaller, consultationId, message: original });
    expect(first.needsClarification).toBe(true);
    const result = await service.chat({ caller: testCaller, consultationId, message: changedTopic });

    expect(result.needsClarification).toBe(false);
    expect(requests).toEqual([original, changedTopic]);
    expect(openJevGrounder.mock.calls[1]![0].history).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'user', content: original })
    ]));
  });

  it('retains the root request through consecutive source candidate confirmations', async () => {
    const fixture = dbFixture(true);
    const original = '三島工場の機械課の不適合を2件探して';
    const candidateA = '三島工場製造部機械課';
    const candidateB = '大阪工場製造部機械課';
    const requests: string[] = [];
    const openJevGrounder = vi.fn(async ({ request }: { request: string }) => {
      requests.push(request);
      if (requests.length === 1) return ambiguousSourceGrounding(request, [candidateA, candidateB]);
      if (requests.length === 2) return ambiguousSourceGrounding(request, [candidateB, '名古屋工場製造部機械課']);
      return resolvedSourceGrounding(request, 'nonconformity', { kind: 'nonconformity', limit: 2, originDepartmentName: candidateB });
    });
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, openJevGrounder,
      openJevResponder: { generate: vi.fn().mockResolvedValue({ status: 'completed', output_text: JSON.stringify({ message: '確認しました。', needsClarification: false }) }) },
      answerCache: { suggest: vi.fn(), answer: vi.fn() } });

    const first = await service.chat({ caller: testCaller, consultationId, message: original });
    const firstSelection = { prompt: first.confirmation!.prompt, option: candidateA };
    const second = await service.chat({ caller: testCaller, consultationId, message: candidateA, selection: firstSelection });
    const secondSelection = { prompt: second.confirmation!.prompt, option: candidateB };
    const result = await service.chat({ caller: testCaller, consultationId, message: candidateB, selection: secondSelection });

    expect(result.needsClarification).toBe(false);
    expect(requests).toEqual([original, `${original}\n${candidateA}`, `${original}\n${candidateB}`]);
  });

  it('preserves an earlier resolved department while a later source candidate confirms the part number', async () => {
    const fixture = dbFixture(true);
    const original = '三島工場の機械課で品番MD000006698の不適合を2件探して';
    const department = '三島工場製造部機械課';
    const partNumber = 'MD000006698';
    const requests: string[] = [];
    const histories: Array<ReadonlyArray<{ role: string; content: string; recordIds?: string[] }>> = [];
    const departmentCandidate = { kind: 'nonconformity' as const, field: 'originDepartmentName', value: department,
      code: '110507051', source: 'test', matchedTerms: ['機械課'] };
    const partCandidate = { kind: 'nonconformity' as const, field: 'partNumber', value: partNumber,
      source: 'test', matchedTerms: [partNumber] };
    const openJevGrounder = vi.fn(async ({ request, history }: { request: string; history: ReadonlyArray<{ role: string; content: string; recordIds?: string[] }> }) => {
      requests.push(request);
      histories.push(history);
      if (requests.length === 1) return {
        resolution: { version: 1 as const, request, terms: [], requestedKinds: ['nonconformity' as const], requestedLimit: 2,
          unresolvedConditions: [], ambiguous: true,
          fields: [{ kind: 'nonconformity' as const, field: 'originDepartmentName', status: 'ambiguous' as const, candidates: [departmentCandidate] }] },
        conditions: null, result: null, evidence: []
      };
      if (requests.length === 2) return {
        resolution: { version: 1 as const, request, terms: [], requestedKinds: ['nonconformity' as const], requestedLimit: 2,
          unresolvedConditions: [], ambiguous: true,
          fields: [
            { kind: 'nonconformity' as const, field: 'originDepartmentName', status: 'resolved' as const, candidates: [departmentCandidate], selected: departmentCandidate },
            { kind: 'nonconformity' as const, field: 'partNumber', status: 'ambiguous' as const, candidates: [partCandidate] }
          ] },
        conditions: null, result: null, evidence: []
      };
      return {
        resolution: { version: 1 as const, request, terms: [], requestedKinds: ['nonconformity' as const], requestedLimit: 2,
          unresolvedConditions: [], ambiguous: false,
          fields: [
            { kind: 'nonconformity' as const, field: 'originDepartmentName', status: 'resolved' as const, candidates: [departmentCandidate], selected: departmentCandidate },
            { kind: 'nonconformity' as const, field: 'partNumber', status: 'resolved' as const, candidates: [partCandidate], selected: partCandidate }
          ] },
        conditions: { kind: 'nonconformity', limit: 2, originDepartmentName: department, originDepartmentCode: '110507051', partNumber },
        result: { results: [], total: 0, limit: 2 }, evidence: []
      };
    });
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, openJevGrounder,
      openJevResponder: { generate: vi.fn().mockResolvedValue({ status: 'completed', output_text: JSON.stringify({ message: '確認しました。', needsClarification: false }) }) },
      answerCache: { suggest: vi.fn(), answer: vi.fn() } });

    const first = await service.chat({ caller: testCaller, consultationId, message: original });
    const firstSelection = { prompt: first.confirmation!.prompt, option: department };
    const second = await service.chat({ caller: testCaller, consultationId, message: department, selection: firstSelection });
    const secondSelection = { prompt: second.confirmation!.prompt, option: partNumber };
    const result = await service.chat({ caller: testCaller, consultationId, message: partNumber, selection: secondSelection });

    expect(result.needsClarification).toBe(false);
    expect(requests).toEqual([original, `${original}\n${department}`, `${original}\n${partNumber}`]);
    expect(histories[2]).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'user', content: `「${department}」が選択されました。` })
    ]));
    const finalUserMessage = fixture.messages.at(-2);
    const finalDiagnostics = finalUserMessage?.searchDiagnostics as Array<Record<string, unknown>> | undefined;
    expect(finalDiagnostics?.find((entry) => entry.kind === 'business-hermes-source-resolution-v1')?.conditions).toEqual({
      kind: 'nonconformity', limit: 2, originDepartmentName: department, originDepartmentCode: '110507051', partNumber
    });
  });

  it('retains authoritative facts when the isolated natural-Chat generator invents units and counts', async () => {
    const fixture = dbFixture(true);
    const evidence = { kind: 'nonconformity', id: 'nc-fact', evidenceKey: 'nonconformity:nc-fact',
      nonconformityNo: 'NC-FACT', partNumber: 'PN-FACT', condition: 'ずれ0.7', disposition: null,
      sourceResultCount: 1, sourceReturnedCount: 1 };
    const grounding = {
      resolution: { version: 1 as const, request: 'この品番の不適合を探して', terms: [],
        requestedKinds: ['nonconformity' as const], requestedLimit: 1, unresolvedConditions: [], fields: [], ambiguous: false },
      conditions: { kind: 'nonconformity', limit: 1, partNumber: 'PN-FACT' },
      result: { results: [evidence], total: 1, limit: 1,
        sourceCounts: { nonconformity: { total: 1, returned: 1, returnedScope: 'returned_page' } } },
      evidence: [evidence]
    };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never,
      openJevGrounder: async () => grounding,
      openJevResponder: { generate: async () => ({ status: 'completed', output_text: JSON.stringify({
        message: '全999件で、ずれは0.7mmです。処置は未実施です。', needsClarification: false
      }) }) }, answerCache: { suggest: vi.fn(), answer: vi.fn() } });
    const result = await service.chat({ caller: testCaller, consultationId, message: 'この品番の不適合を探して' });
    expect(result.status).toBe('ready');
    expect(result.message).toContain('不適合を1件確認しました');
    expect(result.message).not.toMatch(/999|mm|未実施/);
    expect(result.recordIds).toEqual(['nonconformity:nc-fact']);
    expect(JSON.stringify(result.evidence)).toContain('ずれ0.7');
    expect(JSON.stringify(result.evidence)).not.toContain('0.7mm');
  });

  it('carries stored source facts and history into a causal follow-up without replacing its direct answer', async () => {
    const fixture = dbFixture();
    const record = {
      kind: 'nonconformity', id: 'nc-follow-up', evidenceKey: 'nonconformity:nc-follow-up',
      nonconformityNo: 'NC-FOLLOW-UP', partNumber: 'PN-FOLLOW-UP', originDepartmentName: '三島工場製造部機械課',
      condition: '加工不良', remarks: null, correctiveContent: null, disposition: '再検査', discoveredOn: '2026-09-04', sourceVersionDate: '2026-09-06',
      text: '加工不良'
    };
    const grounding = {
      resolution: { version: 1 as const, request: 'PN-FOLLOW-UPの不適合', terms: ['PN-FOLLOW-UP', '不適合'], requestedKinds: ['nonconformity' as const], requestedLimit: 1,
        unresolvedConditions: [], fields: [], ambiguous: false },
      conditions: { kind: 'nonconformity' as const, limit: 1, partNumber: 'PN-FOLLOW-UP' },
      result: { results: [record], total: 1, limit: 1, sourceCounts: { nonconformity: { total: 1, returned: 1, returnedScope: 'returned_page' } } },
      evidence: [record]
    };
    const sourceResolver = { resolveAndSearch: vi.fn()
      .mockResolvedValueOnce(grounding)
      .mockResolvedValue({ resolution: { version: 1 as const, request: 'その原因は？', terms: [], requestedKinds: [], requestedLimit: 10, unresolvedConditions: [], fields: [], ambiguous: false }, conditions: null, result: null, evidence: [] }) };
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(completedResponse('記録を確認しました。'))
      .mockResolvedValueOnce(completedResponse('原因は記録されていません。不適合内容は加工不良です。備考は未記録です。'));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, sourceResolver,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    await service.chat({ caller: testCaller, consultationId, message: 'PN-FOLLOW-UPの不適合を確認して' });
    const followUp = await service.chat({ caller: testCaller, consultationId, message: 'その原因は？' });
    const payload = JSON.parse(JSON.parse(fetchImpl.mock.calls[1]![1].body).input[0].content);

    expect(payload.history).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'user', content: 'PN-FOLLOW-UPの不適合を確認して' }),
      expect.objectContaining({ role: 'assistant', content: '不適合を1件確認しました（返却1件）。不適合番号: NC-FOLLOW-UP。発見日: 2026-09-04。選択した記録カードに原文を表示します。' })
    ]));
    expect(payload.history.at(-1)).toMatchObject({ role: 'assistant', recordIds: ['nonconformity:nc-follow-up'] });
    expect(payload.availableEvidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ evidenceKey: 'nonconformity:nc-follow-up', condition: '加工不良', remarks: null, disposition: '再検査', discoveredOn: '2026-09-04' })
    ]));
    expect(payload.displayedEvidence).toEqual([
      expect.objectContaining({ evidenceKey: 'nonconformity:nc-follow-up', condition: '加工不良', disposition: '再検査' })
    ]);
    expect(followUp.message).toBe('原因は記録されていません。不適合内容は加工不良です。備考は未記録です。');
    expect(followUp.message).not.toContain('件確認しました');
  });

  it('passes prior source conditions as context without rewriting a contextual follow-up', async () => {
    const fixture = dbFixture();
    const record = {
      kind: 'nonconformity', id: 'nc-same-part', evidenceKey: 'nonconformity:nc-same-part',
      nonconformityNo: 'NC-SAME-PART', partNumber: 'PN-SAME-PART', originDepartmentName: '三島工場製造部機械課',
      condition: '傷', discoveredOn: '2026-09-03', sourceVersionDate: '2026-09-06', text: '傷'
    };
    const grounding = {
      resolution: { version: 1 as const, request: '三島工場製造部機械課の不適合を2件', terms: [], requestedKinds: ['nonconformity' as const], requestedLimit: 2,
        unresolvedConditions: [], fields: [], ambiguous: false },
      conditions: { kind: 'nonconformity' as const, limit: 2, partNumber: 'PN-SAME-PART', originDepartmentName: '三島工場製造部機械課' },
      result: { results: [record], total: 1, limit: 2, sourceCounts: { nonconformity: { total: 1, returned: 1, returnedScope: 'returned_page' } } },
      evidence: [record]
    };
    const sourceResolver = { resolveAndSearch: vi.fn().mockResolvedValue(grounding) };
    const fetchImpl = vi.fn().mockImplementation(async () => completedResponse());
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, sourceResolver, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    await service.chat({ caller: testCaller, consultationId, message: '三島工場製造部機械課のPN-SAME-PARTの不適合を2件' });
    expect(sourceResolver.resolveAndSearch).toHaveBeenCalledTimes(1);
    expect(fixture.messages.some((entry) => Array.isArray(entry.searchDiagnostics)
      && entry.searchDiagnostics.some((diagnostic) => diagnostic.kind === 'business-hermes-source-resolution-v1'))).toBe(true);
    await service.chat({ caller: testCaller, consultationId, message: '同じ品番の過去事例は？' });

    expect(sourceResolver.resolveAndSearch.mock.calls[1]![1]).toMatchObject({ previousConditions: { limit: 2 } });
    expect(sourceResolver.resolveAndSearch.mock.calls[1]![0]).toBe('同じ品番の過去事例は？');
    expect(sourceResolver.resolveAndSearch.mock.calls[1]![1]).toMatchObject({
      history: expect.arrayContaining([expect.objectContaining({ content: '三島工場製造部機械課のPN-SAME-PARTの不適合を2件' })]),
      previousConditions: { kind: 'nonconformity', limit: 2, partNumber: 'PN-SAME-PART', originDepartmentName: '三島工場製造部機械課' }
    });
    const nativePayload = JSON.parse(JSON.parse(fetchImpl.mock.calls[1]![1].body).input[0].content);
    expect(nativePayload.request).toBe('同じ品番の過去事例は？');
    expect(nativePayload.previousConditions).toEqual({ kind: 'nonconformity', limit: 2, partNumber: 'PN-SAME-PART', originDepartmentName: '三島工場製造部機械課' });
  });

  it('does not carry the previous target into an explicit part correction', async () => {
    const fixture = dbFixture();
    const record = {
      kind: 'nonconformity', id: 'nc-correction', evidenceKey: 'nonconformity:nc-correction',
      nonconformityNo: 'NC-CORRECTION', partNumber: 'PN-A', originDepartmentName: '三島工場製造部機械課',
      condition: '傷', discoveredOn: '2026-09-03', sourceVersionDate: '2026-09-06', text: '傷'
    };
    const grounding = {
      resolution: { version: 1 as const, request: 'PN-Aの不適合を2件', terms: [], requestedKinds: ['nonconformity' as const], requestedLimit: 2,
        unresolvedConditions: [], fields: [], ambiguous: false },
      conditions: { kind: 'nonconformity' as const, limit: 2, partNumber: 'PN-A', originDepartmentName: '三島工場製造部機械課' },
      result: { results: [record], total: 1, limit: 2, sourceCounts: { nonconformity: { total: 1, returned: 1, returnedScope: 'returned_page' } } },
      evidence: [record]
    };
    const sourceResolver = { resolveAndSearch: vi.fn().mockResolvedValue(grounding) };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, sourceResolver,
      fetchImpl: vi.fn().mockResolvedValue(completedResponse()), config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    await service.chat({ caller: testCaller, consultationId, message: 'PN-Aの不適合を2件' });
    await service.chat({ caller: testCaller, consultationId, message: 'PN-Bの過去の不適合を調べて' });

    const correctedRequest = sourceResolver.resolveAndSearch.mock.calls[1]![0];
    expect(correctedRequest).toBe('PN-Bの過去の不適合を調べて');
    expect(sourceResolver.resolveAndSearch.mock.calls[1]![1]).toMatchObject({
      previousConditions: { partNumber: 'PN-A', originDepartmentName: '三島工場製造部機械課' }
    });
  });

  it('offers actual source choices and generates from the selected source without starting Hermes search', async () => {
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn();
    const option = 'この資料で回答：記録00007475：裏面の膨らみ';
    const answerCache = { suggest: vi.fn().mockResolvedValue(null), candidates: vi.fn().mockResolvedValue([option]), answer: vi.fn() };
    const preparedAnswer = { answer: vi.fn().mockResolvedValue({ status: 'completed', output_text: JSON.stringify({ message: '根拠からの回答', needsClarification: false }) }) };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, answerCache, preparedAnswer,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const first = await service.chat({ caller: testCaller, consultationId, message: '裏面が膨らむ事例の対策は？' });
    expect(first.confirmation!.options).toEqual([option, '自分の言葉で補足する']);
    const result = await service.chat({ caller: testCaller, consultationId, message: option, selection: { prompt: first.confirmation!.prompt, option } });
    expect(result.message).toBe('根拠からの回答');
    expect(preparedAnswer.answer).toHaveBeenCalledWith(option, '裏面が膨らむ事例の対策は？', expect.any(AbortSignal));
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sends a first-turn signage request to the business Hermes conversation without unrelated question recipes', async () => {
    const fixture = dbFixture(true);
    const scheduleId = '33333333-3333-4333-8333-333333333333';
    const targetId = '11111111-1111-4111-8111-111111111111';
    const proposal = {
      scheduleName: '業務進捗',
      deviceScopeKey: '工場A - 組立1',
      targetClientDeviceIds: [targetId],
      dayOfWeek: [1, 2, 3, 4, 5],
      startTime: '08:00',
      endTime: '17:00',
      priority: 10,
      enabled: true
    };
    const canonicalProposal = { ...proposal, scheduleId };
    const fetchImpl = vi.fn().mockResolvedValue(new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
      status: 'completed', output_text: JSON.stringify({ message: '設定案です。', needsClarification: false, signageProposal: proposal })
    } })}\n\n`));
    const prepareSignageProposal = vi.fn().mockResolvedValue({
      proposal: canonicalProposal,
      schedule: {
        id: scheduleId, name: proposal.scheduleName, contentType: 'TOOLS', pdfId: null, layoutConfig: null,
        targetClientCount: 1, targetClientDevices: [{ id: targetId, name: '業務キオスク', deviceScopeKey: proposal.deviceScopeKey }],
        targetAllClients: false, deviceScopeKey: proposal.deviceScopeKey, slideIntervalSeconds: null, seibanPerPage: null,
        dayOfWeek: proposal.dayOfWeek, startTime: proposal.startTime, endTime: proposal.endTime,
        priority: proposal.priority, enabled: proposal.enabled
      }
    });
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      signageControl: { prepareSignageProposal, applySignageProposal: vi.fn() } as never,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const result = await service.chat({ caller: testCaller, consultationId, message: '業務進捗サイネージを設定したい' });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(fetchImpl.mock.calls[0])).not.toContain('record-answer');
    expect(result.confirmation).toMatchObject({
      title: 'サイネージ設定の確認',
      signageProposal: canonicalProposal,
      options: ['このサイネージ設定を適用する', 'このサイネージ設定は適用しない']
    });
    expect(result.message).toContain('業務キオスク');
    expect(result.needsClarification).toBe(false);
  });

  it('keeps a Hermes signage proposal read-only until an authenticated manager approves it', async () => {
    const fixture = dbFixture();
    const scheduleId = '33333333-3333-4333-8333-333333333333';
    const targetId = '11111111-1111-4111-8111-111111111111';
    const proposal = {
      scheduleName: '業務進捗',
      deviceScopeKey: '工場A - 組立1',
      targetClientDeviceIds: [targetId],
      dayOfWeek: [1, 2, 3, 4, 5],
      startTime: '08:00',
      endTime: '17:00',
      priority: 10,
      enabled: true
    };
    const canonicalProposal = { ...proposal, scheduleId };
    const prepareSignageProposal = vi.fn().mockResolvedValue({
      proposal: canonicalProposal,
      schedule: {
        id: scheduleId, name: '業務進捗', contentType: 'TOOLS', pdfId: null, layoutConfig: null,
        targetClientCount: 1,
        targetClientDevices: [{ id: targetId, name: '業務キオスク', deviceScopeKey: '工場A - 組立1' }],
        targetAllClients: false, deviceScopeKey: '工場A - 組立1', slideIntervalSeconds: null, seibanPerPage: null,
        dayOfWeek: proposal.dayOfWeek, startTime: proposal.startTime, endTime: proposal.endTime,
        priority: proposal.priority, enabled: proposal.enabled
      }
    });
    const fetchImpl = vi.fn().mockImplementation(async () => new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
      status: 'completed', output_text: JSON.stringify({
        message: 'サイネージ設定案を作成しました。',
        needsClarification: false,
        signageProposal: proposal
      })
    } })}\n\n`));
    const applySignageProposal = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: '{"action":"created"}' }] });
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      signageControl: { applySignageProposal, prepareSignageProposal } as never,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const proposed = await service.chat({ caller: testCaller, consultationId, message: '業務進捗サイネージを設定したい' });
    expect(proposed.confirmation).toMatchObject({ signageProposal: canonicalProposal });
    expect(proposed.message).toContain('業務キオスク');
    expect(proposed.message).toContain('08:00〜17:00');
    expect(proposed.message).not.toBe('サイネージ設定案を作成しました。');
    expect(applySignageProposal).not.toHaveBeenCalled();

    const selection = {
      prompt: proposed.confirmation!.prompt,
      option: 'このサイネージ設定を適用する'
    };
    const viewerAttempt = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection,
      actor: { userId: 'viewer', role: 'VIEWER' } });
    expect(viewerAttempt.reasonCode).toBeUndefined();
    expect(viewerAttempt.confirmation).toMatchObject({ signageProposal: canonicalProposal });
    expect(viewerAttempt.message).toContain('ADMINまたはMANAGER');
    expect(applySignageProposal).not.toHaveBeenCalled();

    const managerApproval = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection,
      actor: { userId: 'manager', role: 'MANAGER' } });
    expect(managerApproval.message).toBe('サイネージ設定を反映しました。');
    expect(applySignageProposal).toHaveBeenCalledTimes(1);
    expect(applySignageProposal).toHaveBeenCalledWith(canonicalProposal);
    expect(JSON.stringify(fixture.messages)).not.toContain('targetClientKeys');

    await service.chat({ caller: testCaller, consultationId, message: selection.option, selection,
      actor: { userId: 'manager', role: 'MANAGER' } });
    expect(applySignageProposal).toHaveBeenCalledTimes(1);
  });

  it('rejects a stale proposal selection after a newer proposal replaces it', async () => {
    const fixture = dbFixture();
    const proposalA = { scheduleName: '業務進捗', startTime: '08:00' };
    const proposalB = { scheduleName: '業務進捗', startTime: '09:00' };
    const canonicalA = { ...proposalA, scheduleId: '33333333-3333-4333-8333-333333333333' };
    const canonicalB = { ...proposalB, scheduleId: '33333333-3333-4333-8333-333333333333' };
    const preview = (proposal: typeof canonicalA) => ({
      id: proposal.scheduleId, name: proposal.scheduleName!, contentType: 'TOOLS', pdfId: null, layoutConfig: null,
      targetClientCount: 0, targetClientDevices: [], targetAllClients: true, deviceScopeKey: null,
      slideIntervalSeconds: null, seibanPerPage: null, dayOfWeek: [1], startTime: proposal.startTime!, endTime: '17:00', priority: 1, enabled: true
    });
    const responseFor = (proposal: object) => new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
      status: 'completed', output_text: JSON.stringify({ message: '設定案です。', needsClarification: false, signageProposal: proposal })
    } })}\n\n`);
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(responseFor(proposalA))
      .mockResolvedValueOnce(responseFor(proposalB));
    const prepareSignageProposal = vi.fn()
      .mockResolvedValueOnce({ proposal: canonicalA, schedule: preview(canonicalA) })
      .mockResolvedValueOnce({ proposal: canonicalB, schedule: preview(canonicalB) });
    const applySignageProposal = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: '{"action":"updated"}' }] });
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      signageControl: { applySignageProposal, prepareSignageProposal } as never,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const first = await service.chat({ caller: testCaller, consultationId, message: '最初の設定案' });
    const oldSelection = { prompt: first.confirmation!.prompt, option: 'このサイネージ設定を適用する' };
    const newer = await service.chat({ caller: testCaller, consultationId, message: '別の設定案' });
    const stale = await service.chat({ caller: testCaller, consultationId, message: oldSelection.option, selection: oldSelection,
      actor: { userId: 'manager', role: 'MANAGER' } });
    expect(stale.reasonCode).toBe('HERMES_INVALID_SELECTION');
    expect(applySignageProposal).not.toHaveBeenCalled();

    const currentSelection = { prompt: newer.confirmation!.prompt, option: oldSelection.option };
    await service.chat({ caller: testCaller, consultationId, message: currentSelection.option, selection: currentSelection,
      actor: { userId: 'manager', role: 'MANAGER' } });
    expect(applySignageProposal).toHaveBeenCalledWith(canonicalB);
  });

  it('rejects an approval when a nested canvas element changes', async () => {
    const fixture = dbFixture();
    const canvasA = {
      width: 1920, height: 1080, backgroundColor: '#020617',
      elements: [{ id: 'title', kind: 'text', x: 40, y: 30, width: 1840, height: 80, text: '業務進捗' }]
    };
    const canvasB = {
      ...canvasA,
      elements: [{ ...canvasA.elements[0], x: 80 }]
    };
    const proposalA = { scheduleName: '業務進捗', canvas: canvasA };
    const proposalB = { scheduleName: '業務進捗', canvas: canvasB };
    const canonicalA = { ...proposalA, scheduleId: '33333333-3333-4333-8333-333333333333' };
    const canonicalB = { ...proposalB, scheduleId: '33333333-3333-4333-8333-333333333333' };
    const preview = (proposal: typeof canonicalA) => ({
      id: proposal.scheduleId, name: '業務進捗', contentType: 'TOOLS', pdfId: null, layoutConfig: null,
      targetClientCount: 0, targetClientDevices: [], targetAllClients: true, deviceScopeKey: null,
      slideIntervalSeconds: null, seibanPerPage: null, dayOfWeek: [1], startTime: '08:00', endTime: '17:00', priority: 1, enabled: true
    });
    const responseFor = (proposal: object) => new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
      status: 'completed', output_text: JSON.stringify({ message: '設定案です。', needsClarification: false, signageProposal: proposal })
    } })}\n\n`);
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(responseFor(proposalA))
      .mockResolvedValueOnce(responseFor(proposalB));
    const prepareSignageProposal = vi.fn()
      .mockResolvedValueOnce({ proposal: canonicalA, schedule: preview(canonicalA) })
      .mockResolvedValueOnce({ proposal: canonicalB, schedule: preview(canonicalB) });
    const applySignageProposal = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: '{"action":"updated"}' }] });
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      signageControl: { applySignageProposal, prepareSignageProposal } as never,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const first = await service.chat({ caller: testCaller, consultationId, message: '最初のcanvas設定案' });
    const oldSelection = { prompt: first.confirmation!.prompt, option: 'このサイネージ設定を適用する' };
    const newer = await service.chat({ caller: testCaller, consultationId, message: '位置を変えたcanvas設定案' });
    expect(newer.confirmation!.prompt).not.toBe(oldSelection.prompt);

    const stale = await service.chat({ caller: testCaller, consultationId, message: oldSelection.option, selection: oldSelection,
      actor: { userId: 'manager', role: 'MANAGER' } });
    expect(stale.reasonCode).toBe('HERMES_INVALID_SELECTION');
    expect(applySignageProposal).not.toHaveBeenCalled();

    await service.chat({ caller: testCaller, consultationId, message: 'このサイネージ設定を適用する',
      selection: { prompt: newer.confirmation!.prompt, option: oldSelection.option },
      actor: { userId: 'manager', role: 'MANAGER' } });
    expect(applySignageProposal).toHaveBeenCalledWith(canonicalB);
  });

  it('rejects a signage approval copied from another consultation', async () => {
    const otherId = '00000000-0000-0000-0000-000000000011';
    const firstFixture = dbFixture();
    const otherFixture = dbFixture(false, otherId);
    const rawProposal = { scheduleName: '業務進捗', startTime: '08:00' };
    const canonicalProposal = { ...rawProposal, scheduleId: '33333333-3333-4333-8333-333333333333' };
    const preparation = {
      proposal: canonicalProposal,
      schedule: {
        id: canonicalProposal.scheduleId, name: '業務進捗', contentType: 'TOOLS', pdfId: null, layoutConfig: null,
        targetClientCount: 0, targetClientDevices: [], targetAllClients: true, deviceScopeKey: null,
        slideIntervalSeconds: null, seibanPerPage: null, dayOfWeek: [1], startTime: '08:00', endTime: '17:00', priority: 1, enabled: true
      }
    };
    const response = new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
      status: 'completed', output_text: JSON.stringify({ message: '設定案です。', needsClarification: false, signageProposal: rawProposal })
    } })}\n\n`);
    const firstApply = vi.fn();
    const otherApply = vi.fn();
    const firstService = new BusinessHermesConsultationService({ db: firstFixture.db as never,
      fetchImpl: vi.fn().mockResolvedValue(response.clone()),
      signageControl: { applySignageProposal: firstApply, prepareSignageProposal: vi.fn().mockResolvedValue(preparation) } as never,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const otherService = new BusinessHermesConsultationService({ db: otherFixture.db as never,
      fetchImpl: vi.fn().mockResolvedValue(response.clone()),
      signageControl: { applySignageProposal: otherApply, prepareSignageProposal: vi.fn().mockResolvedValue(preparation) } as never,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const first = await firstService.chat({ caller: testCaller, consultationId, message: '最初の設定案' });
    await otherService.chat({ caller: testCaller, consultationId: otherId, message: '別案件の設定案' });
    const copied = await otherService.chat({ caller: testCaller, consultationId: otherId, message: 'この設定を適用する', selection: {
      prompt: first.confirmation!.prompt, option: 'このサイネージ設定を適用する'
    }, actor: { userId: 'manager', role: 'MANAGER' } });
    expect(copied.reasonCode).toBe('HERMES_INVALID_SELECTION');
    expect(firstApply).not.toHaveBeenCalled();
    expect(otherApply).not.toHaveBeenCalled();
  });

  it('does not apply a signage proposal produced through the answer cache', async () => {
    const fixture = dbFixture(true);
    const proposal = {
      scheduleId: '33333333-3333-4333-8333-333333333333',
      startTime: '09:00'
    };
    const answerCache = {
      suggest: vi.fn().mockResolvedValue('業務進捗サイネージを設定したい'),
      answer: vi.fn().mockResolvedValue({
        status: 'completed',
        output_text: JSON.stringify({ message: '設定案です。', needsClarification: false, signageProposal: proposal })
      })
    };
    const applySignageProposal = vi.fn();
    const prepareSignageProposal = vi.fn().mockResolvedValue({
      proposal,
      schedule: {
        id: proposal.scheduleId, name: '業務進捗', contentType: 'TOOLS', pdfId: null, layoutConfig: null,
        targetClientCount: 0, targetClientDevices: [], targetAllClients: true, deviceScopeKey: null,
        slideIntervalSeconds: null, seibanPerPage: null, dayOfWeek: [1], startTime: proposal.startTime,
        endTime: '17:00', priority: 1, enabled: true
      }
    });
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, answerCache,
      signageControl: { applySignageProposal, prepareSignageProposal } as never,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const first = await service.chat({ caller: testCaller, consultationId, message: 'サイネージ設定を確認したい' });
    const selection = { prompt: first.confirmation!.prompt, option: first.confirmation!.options![0]! };
    const result = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
    expect(result.confirmation?.signageProposal).toEqual(proposal);
    expect(applySignageProposal).not.toHaveBeenCalled();
  });

  it('offers a reviewed question and answers its selection without any LLM or prefetch call', async () => {
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn();
    const answerCache = { suggest: vi.fn().mockResolvedValue('部品Aの検査方法は？'),
      answer: vi.fn().mockResolvedValue({ status: 'completed', learning: { canonicalQuestion: '部品Aの検査方法は？', question: '部品Aの検査方法は？', answer: '確認済みの手順', sources: [{ kind: 'nonconformity', id: 'r1', sha256: 'a'.repeat(64) }] }, output_text: JSON.stringify({ message: '確認済みの手順', needsClarification: false }) }), remember: vi.fn().mockResolvedValue(true) };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, answerCache,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const first = await service.chat({ caller: testCaller, consultationId, message: '部品Aはどう検査する？' });
    const selection = { prompt: first.confirmation!.prompt, option: first.confirmation!.options![0]! };
    expect(selection.option).toBe('この質問の回答：部品Aの検査方法は？');
    const result = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
    expect(result.message).toBe('確認済みの手順');
    expect(answerCache.answer).toHaveBeenCalledWith('部品Aの検査方法は？', expect.any(AbortSignal));
    expect(answerCache.remember).toHaveBeenCalledWith(expect.objectContaining({ question: '部品Aはどう検査する？', canonicalQuestion: '部品Aの検査方法は？' }), expect.any(AbortSignal));
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(fixture.row.hermesConversationId).toBe('hermes-conversation-1');
    expect(fixture.messages[2]!.searchDiagnostics).toEqual([expect.objectContaining({ answerCache: 'hit', inferences: [] })]);
  });

  it('investigates the selected question normally when its cached source changed', async () => {
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn().mockResolvedValue(completedResponse('最新の記録に基づく回答'));
    const answerCache = { suggest: vi.fn().mockResolvedValue('部品Aの検査方法は？'), answer: vi.fn().mockResolvedValue(null) };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, answerCache,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const first = await service.chat({ caller: testCaller, consultationId, message: '部品Aはどう検査する？' });
    const selection = { prompt: first.confirmation!.prompt, option: first.confirmation!.options![0]! };
    const result = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
    expect(result.message).toBe('最新の記録に基づく回答');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(fetchImpl.mock.calls[0])).toContain('部品Aの検査方法は？');
  });

  it('automatically saves a grounded turn and accepts feedback only for its persisted assistant message', async () => {
    const fixture = dbFixture(true);
    const option = 'この資料で回答：記録1';
    const learned = { canonicalQuestion: '記録1：対策は？', question: '対策は？', answer: '原文の対策', sources: [{ kind: 'nonconformity', id: 'r1', sha256: 'a'.repeat(64) }] };
    const answerCache = { suggest: vi.fn().mockResolvedValue(null), candidates: vi.fn().mockResolvedValue([option]), answer: vi.fn(), remember: vi.fn().mockResolvedValue(true), feedback: vi.fn().mockResolvedValue(true) };
    const preparedAnswer = { answer: vi.fn().mockResolvedValue({ status: 'completed', learning: learned, output_text: JSON.stringify({ message: learned.answer, needsClarification: false }) }) };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, answerCache, preparedAnswer });
    const first = await service.chat({ caller: testCaller, consultationId, message: learned.question });
    const result = await service.chat({ caller: testCaller, consultationId, message: option, selection: { prompt: first.confirmation!.prompt, option } });
    const answer = result.consultation.messages.at(-1)!;
    expect(answerCache.remember).toHaveBeenCalledWith({ id: answer.id, ...learned }, expect.any(AbortSignal));
    expect(answer.feedback).toBe('pending');
    expect(answer.searchDiagnostics.some((d) => d.kind === 'business-hermes-experience-v1')).toBe(false);
    expect(await service.feedback('another-consultation', answer.id, 'helpful', testCaller)).toBe(false);
    expect(await service.feedback(consultationId, fixture.messages[0]!.id, 'helpful', testCaller)).toBe(false);
    expect(answerCache.feedback).not.toHaveBeenCalled();
    expect(await service.feedback(consultationId, answer.id, 'helpful', testCaller)).toBe(true);
    expect(answerCache.feedback).toHaveBeenCalledWith(answer.id, 'helpful', true);
    expect((await service.get(consultationId))!.messages.at(-1)!.feedback).toBe('helpful');
    answerCache.feedback.mockResolvedValue(false);
    expect(await service.feedback(consultationId, answer.id, 'unhelpful', testCaller)).toBe(false);
    expect((await service.get(consultationId))!.messages.at(-1)!.feedback).toBe('helpful');
  });

  afterEach(async () => {
    await new BusinessHermesConsultationService({ db: dbFixture().db as never }).cancel(consultationId, testCaller);
    vi.useRealTimers();
  });
  it('records adopted prefetch measurements privately without adding inference calls', async () => {
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn().mockImplementation(async () => completedResponse());
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const first = await service.chat({ caller: testCaller, consultationId, message: '検査の対策は？' });
    const selection = { prompt: first.confirmation!.prompt, option: first.confirmation!.options![0]! };
    const result = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
    const measurement = (fixture.messages[2]!.searchDiagnostics as Array<Record<string, unknown>>)[0]!;
    expect(measurement).toMatchObject({ phase: 'answer', status: 'ready', recipeId: 'record-answer',
      recipeVersion: '4', prefetch: 'adopted', question: '検査の対策は？', answerMessageId: fixture.messages[3]!.id });
    expect(measurement.elapsedMs).toEqual(expect.any(Number));
    expect(measurement.inferences).toEqual([expect.objectContaining({ elapsedMs: expect.any(Number), runtimeReadyMs: expect.any(Number) })]);
    expect(result.consultation.messages.every((entry) => entry.searchDiagnostics.every((item) => item.kind !== 'business-hermes-learning-v1'))).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('records failed answers rather than treating missing output as success', async () => {
    const fixture = dbFixture();
    const service = new BusinessHermesConsultationService({ db: fixture.db as never,
      fetchImpl: vi.fn().mockResolvedValue(new Response('', { status: 503 })),
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const result = await service.chat({ caller: testCaller, consultationId, message: '対策は？' });
    expect(result.status).toBe('unavailable');
    expect(fixture.messages[0]!.searchDiagnostics).toEqual([expect.objectContaining({ status: 'unavailable', reasonCode: 'HERMES_UPSTREAM_UNAVAILABLE' })]);
    expect(fixture.messages).toHaveLength(1);
  });

  it('preserves a valid response when the final telemetry write fails', async () => {
    const fixture = dbFixture();
    fixture.db.businessHermesConsultationMessage.update.mockRejectedValueOnce(new Error('telemetry unavailable'));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never,
      fetchImpl: vi.fn().mockImplementation(async () => completedResponse()),
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    expect((await service.chat({ caller: testCaller, consultationId, message: '対策は？' })).status).toBe('ready');
  });

  it('does not present a malformed signage proposal as ready', async () => {
    const fixture = dbFixture();
    const service = new BusinessHermesConsultationService({ db: fixture.db as never,
      fetchImpl: vi.fn().mockResolvedValue(new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
        status: 'completed', output_text: JSON.stringify({
          message: 'サイネージの提案ができました。プレビューを確認してください。',
          signageProposal: { scheduleName: '品質確認', a2ui: { layoutMessage: {} } }
        })
      } })}\n\n`)),
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const result = await service.chat({ caller: testCaller, consultationId, message: 'サイネージを作成して' });
    expect(result.status).toBe('unavailable');
    expect(result.confirmation).toBeUndefined();
    expect(fixture.messages[0]!.searchDiagnostics).toEqual([
      expect.objectContaining({ reasonCode: 'HERMES_SIGNAGE_PROPOSAL_INVALID' })
    ]);
  });

  it('uses only the validated configuration tool result even if the final answer wraps it incorrectly', async () => {
    const fixture = dbFixture();
    const proposal = { scheduleId: '33333333-3333-4333-8333-333333333333', enabled: false };
    const response = {
      status: 'completed',
      output_text: JSON.stringify({ message: '提案しました', signageProposal: { proposal } }),
      output: [
        { type: 'function_call', call_id: 'config-1', name: 'mcp__business_api__business_hermes_configure_signage_custom_dashboard', arguments: '{}' },
        { type: 'function_call_output', call_id: 'config-1', output: [{ type: 'input_text', text: JSON.stringify({ result: JSON.stringify({ action: 'proposed', proposal }) }) }] }
      ]
    };
    const prepare = vi.fn().mockResolvedValue({ proposal, schedule: {
      id: proposal.scheduleId, name: '品質確認', dayOfWeek: [1], startTime: '08:00', endTime: '17:00',
      priority: 1, enabled: false, targetClientDevices: [], targetClientCount: 1, targetAllClients: false
    } });
    const apply = vi.fn();
    const service = new BusinessHermesConsultationService({ db: fixture.db as never,
      fetchImpl: vi.fn().mockResolvedValue(new Response(`data: ${JSON.stringify({ type: 'response.completed', response })}\n\n`)),
      signageControl: { prepareSignageProposal: prepare, applySignageProposal: apply } as never,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const result = await service.chat({ caller: testCaller, consultationId, message: 'サイネージを停止して' });
    expect(result.status).toBe('ready');
    expect(result.confirmation?.signageProposal).toEqual(proposal);
    expect(prepare).toHaveBeenCalledWith(proposal);
    expect(apply).not.toHaveBeenCalled();
    response.output[0]!.name = 'mcp__business_api__business_hermes_search';
    expect(signageToolProposal(response)).toBeUndefined();
  });

  it('offers persisted question buttons even when inference is not configured', async () => {
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn();
    const runtime = { getMode: () => 'on_demand' as const, ensureReady: vi.fn(), release: vi.fn() };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, runtime });
    const result = await service.chat({ caller: testCaller, consultationId, message: '不適合番号7943の対策を教えて' });
    expect(result.status).toBe('ready');
    expect(result.needsClarification).toBe(true);
    expect(result.confirmation?.prompt).toBe('知りたい内容');
    expect(result.message).toBe('「不適合番号7943の対策を教えて」について調べます。下から選んでください。');
    expect(result.confirmation?.options).toEqual([
      '不適合の記録から答えを探す', '不適合の原因と確認点を見る', '要領書の作業手順を見る', '自分の言葉で補足する'
    ]);
    expect(result.confirmation?.options).toHaveLength(4);
    expect((await service.get(consultationId))?.messages.at(-1)?.confirmation).toEqual(result.confirmation);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(runtime.ensureReady).not.toHaveBeenCalled();
  });

  it('limits the question in the initial bubble to 430 characters and keeps a nonempty prompt', async () => {
    const fixture = dbFixture(true);
    const service = new BusinessHermesConsultationService({ db: fixture.db as never });
    const question = '登録について'.repeat(80);
    const result = await service.chat({ caller: testCaller, consultationId, message: question });
    expect(result.message).toBe(`「${question.slice(0, 430)}」について調べます。下から選んでください。`);
    expect(result.confirmation?.prompt).toBe('知りたい内容');
    expect(fixture.messages.at(-1)?.content).toBe(result.message);
  });

  it.each(['handoff', undefined])('logs an LLM route only when present (%s), using the current question', async (routeDecision) => {
    const fixture = dbFixture();
    const append = vi.fn().mockResolvedValue(undefined);
    const question = '相談の続きです。'.repeat(30);
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, receiptLog: { append },
      openJevResponder: { generate: vi.fn().mockResolvedValue({ status: 'completed', output_text: JSON.stringify({
        message: '担当者に相談してください。', needsClarification: false, routeDecision
      }) }) } });
    expect((await service.chat({ caller: testCaller, consultationId, message: question })).status).toBe('ready');
    expect(append.mock.calls).toEqual(routeDecision === undefined ? [] : [[{ consultationRoute: {
      route: routeDecision, guideMiss: false, direct: false, question: question.slice(0, 200)
    } }]]);
  });

  it('passes resolved families to recipe matching and the direct guide without resolving later LLM turns', async () => {
    const fixture = troubleFixture();
    const question = 'チップの登録手順';
    fixture.subjectResolver.resolve.mockResolvedValue(['inventory']);
    fixture.fetchImpl.mockImplementation(async () => completedResponse('通常の回答'));
    const first = await fixture.service.chat({ caller: testCaller, consultationId, message: question });
    expect(fixture.subjectResolver.resolve.mock.calls).toEqual([[[question]]]);
    expect(fixture.operationGuide.matchStrength).toHaveBeenCalledWith(question, { families: ['inventory'] });
    const selection = { prompt: first.confirmation!.prompt, option: '画面の操作方法を見る' };
    await fixture.service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
    expect(fixture.subjectResolver.resolve.mock.calls).toEqual([[[question]], [[question]]]);
    expect(fixture.operationGuide.bestSection).toHaveBeenCalledWith(question, { families: ['inventory'] });
    fixture.operationGuide.matchStrength.mockReturnValue('none');
    await fixture.service.chat({ caller: testCaller, consultationId, message: '関連の記録について知りたい' });
    expect(fixture.subjectResolver.resolve).toHaveBeenCalledTimes(2);
    expect(fixture.fetchImpl).toHaveBeenCalledOnce();
  });

  it.each([false, true])('continues a persisted inventory guide before grounding (JEV=%s)', async (jev) => {
    const fixture = troubleFixture();
    const operationGuide = KioskOperationGuideIndex.fromDirectory(fileURLToPath(new URL('../../../../../docs/kiosk-operation-guide', import.meta.url)));
    const bestSection = vi.spyOn(operationGuide, 'bestSection');
    const append = vi.fn().mockResolvedValue(undefined);
    const openJevGrounder = vi.fn();
    fixture.subjectResolver.resolve.mockResolvedValue(['inventory']);
    const deps = { ...fixture.deps, operationGuide, receiptLog: { append } };
    const service = new BusinessHermesConsultationService(deps);
    const first = await service.chat({ caller: testCaller, consultationId, message: 'チップの登録手順' });
    const selection = { prompt: first.confirmation!.prompt, option: '画面の操作方法を見る' };
    const initial = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
    expect(initial.guide?.screen).toBe('在庫の準備');
    // Recreate the service: the old persisted guide has only screen and sections, no family field.
    const reloaded = new BusinessHermesConsultationService({ ...deps, ...(jev ? { openJevGrounder } : {}) });
    fixture.sourceResolver.resolveAndSearch.mockClear();
    fixture.subjectResolver.resolve.mockClear();
    const answer = await reloaded.chat({ caller: testCaller, consultationId, message: 'タグの登録手順' });
    expect(answer).toMatchObject({ status: 'ready', needsClarification: false, guide: { screen: '在庫の準備' } });
    expect(answer.guide!.sections.map(({ heading }) => heading)).toEqual(['NFCタグ(数量タグ・補充タグ)']);
    expect(answer.message).toContain('次へ：タグをかざす');
    expect(bestSection).toHaveBeenLastCalledWith('タグの登録手順', { families: ['inventory'] });
    expect(answer.consultation.openQuestions).toEqual([]);
    expect(answer.consultation.messages.at(-2)?.content).toBe('タグの登録手順');
    expect(answer.consultation.messages.at(-1)).toMatchObject({ guide: answer.guide, searchDiagnostics: [
      { kind: 'business-hermes-route-v1', route: 'operation_guide', guideMiss: false, direct: true, continued: true }
    ] });
    expect(append).toHaveBeenLastCalledWith({ consultationRoute: {
      route: 'operation_guide', guideMiss: false, direct: true, question: 'タグの登録手順', continued: true
    } });
    // Known labels need no master lookup. An unknown subject is resolved only after passing the gate.
    expect(fixture.subjectResolver.resolve).not.toHaveBeenCalled();
    fixture.subjectResolver.resolve.mockResolvedValue(['instrument', 'inventory']);
    await reloaded.chat({ caller: testCaller, consultationId, message: 'ノギスのタグの登録手順' });
    expect(fixture.subjectResolver.resolve).toHaveBeenCalledExactlyOnceWith(['ノギス']);
    expect(bestSection).toHaveBeenLastCalledWith('ノギスのタグの登録手順', { families: ['inventory', 'instrument'] });
    expect(fixture.sourceResolver.resolveAndSearch).not.toHaveBeenCalled();
    expect(openJevGrounder).not.toHaveBeenCalled();
    expect(fixture.fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ['タグの付け替え', '在庫の準備'],
    ['数量タグの登録', '在庫の準備'],
    ['自主検査の始め方', '自主検査']
  ])('answers an eligible follow-up without an LLM: %s', async (question, screen) => {
    const fixture = troubleFixture();
    const operationGuide = KioskOperationGuideIndex.fromDirectory(fileURLToPath(new URL('../../../../../docs/kiosk-operation-guide', import.meta.url)));
    fixture.subjectResolver.resolve.mockResolvedValue(['inventory']);
    const service = new BusinessHermesConsultationService({ ...fixture.deps, operationGuide });
    const first = await service.chat({ caller: testCaller, consultationId, message: 'チップの登録手順' });
    const selection = { prompt: first.confirmation!.prompt, option: '画面の操作方法を見る' };
    await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
    fixture.subjectResolver.resolve.mockClear();
    fixture.sourceResolver.resolveAndSearch.mockClear();
    const answer = await service.chat({ caller: testCaller, consultationId, message: question });
    expect(answer).toMatchObject({ status: 'ready', guide: { screen }, needsClarification: false });
    expect(fixture.fetchImpl).not.toHaveBeenCalled();
    expect(fixture.sourceResolver.resolveAndSearch).not.toHaveBeenCalled();
  });

  it.each(['関連の記録について知りたい', '超硬チップの欠け', '自主検査'])(
    'keeps an ineligible follow-up on the LLM path without resolving subjects: %s', async (question) => {
      const fixture = troubleFixture();
      const operationGuide = KioskOperationGuideIndex.fromDirectory(fileURLToPath(new URL('../../../../../docs/kiosk-operation-guide', import.meta.url)));
      fixture.subjectResolver.resolve.mockResolvedValue(['inventory']);
      fixture.fetchImpl.mockImplementation(async () => completedResponse('通常の回答'));
      const service = new BusinessHermesConsultationService({ ...fixture.deps, operationGuide });
      const first = await service.chat({ caller: testCaller, consultationId, message: 'チップの登録手順' });
      const selection = { prompt: first.confirmation!.prompt, option: '画面の操作方法を見る' };
      await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
      fixture.subjectResolver.resolve.mockClear();
      fixture.sourceResolver.resolveAndSearch.mockClear();
      const answer = await service.chat({ caller: testCaller, consultationId, message: question });
      expect(answer.status).toBe('ready');
      expect(answer.guide).toBeUndefined();
      expect(fixture.fetchImpl).toHaveBeenCalledOnce();
      expect(fixture.sourceResolver.resolveAndSearch).toHaveBeenCalledOnce();
      expect(fixture.subjectResolver.resolve).not.toHaveBeenCalled();
      expect(answer.consultation.messages.at(-2)?.content).toBe(question);
    }
  );

  it.each([
    { question: 'チップの登録手順', screen: '在庫の準備' },
    { question: 'ノギスの持出の仕方', screen: '計測機器 持出' }
  ])('answers a how-to question after a guide miss from the guide: $question', async ({ question, screen }) => {
    const fixture = troubleFixture();
    const operationGuide = KioskOperationGuideIndex.fromDirectory(fileURLToPath(new URL('../../../../../docs/kiosk-operation-guide', import.meta.url)));
    fixture.subjectResolver.resolve.mockResolvedValue(question.startsWith('ノギス') ? ['instrument'] : ['inventory']);
    const service = new BusinessHermesConsultationService({ ...fixture.deps, operationGuide });
    const first = await service.chat({ caller: testCaller, consultationId, message: 'チップの検索手順' });
    const selection = { prompt: first.confirmation!.prompt, option: '画面の操作方法を見る' };
    const miss = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
    expect(miss.guide).toBeUndefined();
    fixture.sourceResolver.resolveAndSearch.mockClear();
    const answer = await service.chat({ caller: testCaller, consultationId, message: question });
    expect(answer).toMatchObject({ status: 'ready', needsClarification: false, guide: { screen } });
    expect(answer.consultation.messages.at(-1)?.searchDiagnostics).toEqual([
      { kind: 'business-hermes-route-v1', route: 'operation_guide', guideMiss: false, direct: true }
    ]);
    expect(fixture.fetchImpl).not.toHaveBeenCalled();
    expect(fixture.sourceResolver.resolveAndSearch).not.toHaveBeenCalled();
  });

  it.each(['超硬チップの欠け', '関連の記録について知りたい'])(
    'keeps a non-how-to question after a guide miss on the LLM path: %s', async (question) => {
      const fixture = troubleFixture();
      const operationGuide = KioskOperationGuideIndex.fromDirectory(fileURLToPath(new URL('../../../../../docs/kiosk-operation-guide', import.meta.url)));
      fixture.subjectResolver.resolve.mockResolvedValue(['inventory']);
      fixture.fetchImpl.mockImplementation(async () => completedResponse('通常の回答'));
      const service = new BusinessHermesConsultationService({ ...fixture.deps, operationGuide });
      const first = await service.chat({ caller: testCaller, consultationId, message: 'チップの検索手順' });
      const selection = { prompt: first.confirmation!.prompt, option: '画面の操作方法を見る' };
      await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
      fixture.subjectResolver.resolve.mockClear();
      const answer = await service.chat({ caller: testCaller, consultationId, message: question });
      expect(answer.guide).toBeUndefined();
      expect(fixture.fetchImpl).toHaveBeenCalledOnce();
      expect(fixture.subjectResolver.resolve).not.toHaveBeenCalled();
    }
  );

  it.each([
    { strength: 'screen', question: '自主検査', matches: true },
    { strength: 'keyword', question: 'チップの登録手順', matches: true },
    { strength: 'keyword', question: '社員証の登録', matches: false },
    { strength: 'none', question: '未対応の操作方法', matches: false }
  ] as const)('offers operation recipes and only prefetches non-guide first recipes ($strength / $question)', async ({ strength, question, matches }) => {
    const fixture = dbFixture(true);
    const state = { message: '画面の手順を確認しました。', needsClarification: false,
      routeDecision: matches ? 'operation_guide' : 'record_search', ...(matches ? { guideMiss: true } : {}) };
    const append = vi.fn().mockResolvedValue(undefined);
    const fetchImpl = vi.fn().mockImplementation(async () => new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output_text: JSON.stringify(state) } })}\n\n`));
    const subjectResolver = { resolve: vi.fn().mockResolvedValue([]) };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, receiptLog: { append }, subjectResolver,
      operationGuide: { familiesForScreen: () => [], familyMatchStrength: () => 'none', matchStrength: () => strength, isEnabled: () => true, unknownTerms: (q: string) => [q],
        search: () => ({ results: [], total: 0, hasMore: false }), bestSection: () => null, detail: () => null },
      answerCache: { suggest: vi.fn().mockResolvedValue(null), answer: vi.fn().mockResolvedValue(null) },
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const first = await service.chat({ caller: testCaller, consultationId, message: question });
    expect(subjectResolver.resolve).toHaveBeenCalledExactlyOnceWith([question]);
    expect(first.confirmation?.options).toEqual([
      ...(matches ? ['画面の操作方法を見る'] : []),
      '不適合の記録から答えを探す', '不適合の原因と確認点を見る', '要領書の作業手順を見る',
      ...(strength === 'keyword' && !matches ? ['画面の操作方法を見る'] : []), '自分の言葉で補足する'
    ]);
    if (matches) expect(fetchImpl).not.toHaveBeenCalled();
    const selection = { prompt: first.confirmation!.prompt, option: first.confirmation!.options![0]! };
    const answer = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
    expect(subjectResolver.resolve).toHaveBeenCalledTimes(matches ? 2 : 1);
    expect(answer.status).toBe('ready');
    expect(append.mock.calls).toEqual([[{ consultationRoute: {
      route: state.routeDecision, guideMiss: matches, direct: matches, question
    } }]]);
    if (matches) {
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(answer.message).toBe('この操作の説明はまだありません。『お問い合わせ』から聞いてください。');
      expect(answer.guide).toBeUndefined();
      expect(answer.consultation.messages.at(-1)?.guide).toBeUndefined();
      expect(answer.needsClarification).toBe(false);
      expect(answer.recordIds).toBeUndefined();
      expect(fixture.messages.at(-1)?.searchDiagnostics).toEqual([
        { kind: 'business-hermes-route-v1', route: 'operation_guide', guideMiss: true, direct: true }
      ]);
      expect(fixture.messages[0]?.searchDiagnostics).toEqual(expect.arrayContaining([
        expect.objectContaining({ prefetchStarted: false })
      ]));
      return;
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(JSON.parse(fetchImpl.mock.calls[0]![1].body).input[0].content);
    expect(payload.questionRecipe).toMatchObject({ id: matches ? 'operation-guide' : 'record-answer', version: '4', speculative: true });
    expect(payload.sourceDefinitions.map((source: { kind: string }) => source.kind)).toEqual(['nonconformity', 'work_instruction', 'system_operation_guide']);
    expect(fixture.messages.at(-1)?.searchDiagnostics).toEqual(expect.arrayContaining([
      { kind: 'business-hermes-route-v1', route: state.routeDecision, guideMiss: matches }
    ]));
    expect(fixture.messages[2]?.searchDiagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ recipeId: matches ? 'operation-guide' : 'record-answer', recipeVersion: '4', prefetch: 'adopted' })
    ]));
  });

  it.each([
    { query: '自主検査', headings: ['この画面でできること', '基本の手順'] },
    { query: '自主検査の基本の手順', headings: ['基本の手順'] },
    { query: '自主検査の困りごと', headings: ['基本の手順', '困りごと'] }
  ])('answers $query directly with full sections in document order and persists the guide', async ({ query, headings }) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'consultation-guide-'));
    try {
      const body = `1. 「開始」を押します。\n2. ${'結果を確認します。'.repeat(80)}`;
      writeFileSync(path.join(dir, 'inspection.md'), `---\ntitle: 自主検査\nroutes: []\nkeywords: [検査]\n---\n## この画面でできること\n画面の説明。\n## 基本の手順\n${body}\n## 困りごと\n担当者に確認します。`);
      writeFileSync(path.join(dir, 'other.md'), '---\ntitle: 別画面\nroutes: []\nkeywords: [検査]\n---\n## 基本の手順\n別画面の手順。');
      const operationGuide = KioskOperationGuideIndex.fromDirectory(dir);
      const fixture = dbFixture(true);
      const append = vi.fn().mockResolvedValue(undefined);
      const fetchImpl = vi.fn().mockImplementation(async () => new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output_text: JSON.stringify({ message: '通常の回答', needsClarification: false }) } })}\n\n`));
      const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, operationGuide, receiptLog: { append },
        subjectResolver: { resolve: vi.fn().mockResolvedValue([]) },
        answerCache: { suggest: vi.fn().mockResolvedValue(null), answer: vi.fn().mockResolvedValue(null) },
        config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
      const first = await service.chat({ caller: testCaller, consultationId, message: query });
      expect(fetchImpl).not.toHaveBeenCalled();
      const selection = { prompt: first.confirmation!.prompt, option: first.confirmation!.options![0]! };
      expect(selection.option).toBe('画面の操作方法を見る');
      const answer = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(answer).toMatchObject({ status: 'ready', needsClarification: false, guide: { screen: '自主検査' } });
      expect(answer.recordIds).toBeUndefined();
      expect(answer.guide!.sections.map(section => section.heading)).toEqual(headings);
      expect(answer.guide!.sections.find(section => section.heading === '基本の手順')?.body).toBe(body);
      expect(answer.message).toBe(`自主検査\n\n${answer.guide!.sections.map(section => `**${section.heading}**\n${section.body}`).join('\n\n')}`);
      expect(fixture.messages.at(-1)?.evidence).toEqual({ items: [], visible: false, visibleIds: [], recordIds: [], guide: answer.guide });
      const reloaded = await service.get(consultationId);
      expect(reloaded?.messages.at(-1)).toMatchObject({ role: 'assistant', guide: answer.guide, searchDiagnostics: [
        { kind: 'business-hermes-route-v1', route: 'operation_guide', guideMiss: false, direct: true }
      ] });
      await service.chat({ caller: testCaller, consultationId, message: 'ほかの相談です' });
      expect(fetchImpl).toHaveBeenCalledOnce();
      expect(append.mock.calls).toEqual([[{ consultationRoute: {
        route: 'operation_guide', guideMiss: false, direct: true, question: query
      } }]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(['record', 'free-text'])('keeps %s input on the LLM path after offering a guide', async (mode) => {
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn().mockImplementation(async () => new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output_text: JSON.stringify({ message: '通常の回答', needsClarification: false }) } })}\n\n`));
    const search = vi.fn(() => ({ results: [], total: 0, hasMore: false }));
    const bestSection = vi.fn(() => null);
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      subjectResolver: { resolve: vi.fn().mockResolvedValue([]) },
      operationGuide: { familiesForScreen: () => [], familyMatchStrength: () => 'none', matchStrength: () => 'screen', isEnabled: () => true, unknownTerms: () => [], search, bestSection, detail: () => null },
      answerCache: { suggest: vi.fn().mockResolvedValue(null), answer: vi.fn().mockResolvedValue(null) },
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const first = await service.chat({ caller: testCaller, consultationId, message: '自主検査の始め方' });
    expect(fetchImpl).not.toHaveBeenCalled();
    const selection = { prompt: first.confirmation!.prompt, option: first.confirmation!.options![1]! };
    const answer = await service.chat({ caller: testCaller, consultationId, message: mode === 'record' ? selection.option : '関連の記録について知りたい',
      ...(mode === 'record' ? { selection } : {}) });
    expect(answer.status).toBe('ready');
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(search).not.toHaveBeenCalled();
    expect(bestSection).not.toHaveBeenCalled();
  });

  it.each(['記録をもとに回答', '原因と確認点を調べる', '公開要領の手順を調べる', '操作の方法を調べる', '不具合を知らせる'])(
    'falls back to the LLM for a persisted legacy option: %s', async (label) => {
      const fixture = dbFixture(true);
      const question = 'チップの登録手順';
      const selection = { prompt: `「${question}」について、知りたい内容を選んでください。`, option: `${label}：${question}` };
      const fetchImpl = vi.fn().mockImplementation(async () => completedResponse('通常の回答'));
      const bestSection = vi.fn(() => null);
      const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
        subjectResolver: { resolve: vi.fn().mockResolvedValue([]) },
        operationGuide: { familiesForScreen: () => [], familyMatchStrength: () => 'none', matchStrength: () => 'screen', isEnabled: () => true, unknownTerms: () => [], bestSection,
          search: () => ({ results: [], total: 0, hasMore: false }), detail: () => null },
        answerCache: { suggest: vi.fn().mockResolvedValue(null), answer: vi.fn().mockResolvedValue(null) },
        config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
      const first = await service.chat({ caller: testCaller, consultationId, message: question });
      fixture.messages.at(-1)!.content = 'まず、知りたい内容を選んでください。';
      fixture.messages.at(-1)!.confirmation = { ...first.confirmation, prompt: selection.prompt, options: [selection.option, '自分の言葉で補足する'] };
      const result = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
      expect(result).toMatchObject({ status: 'ready', message: '通常の回答', needsClarification: false });
      expect(fetchImpl).toHaveBeenCalledOnce();
      expect(bestSection).not.toHaveBeenCalled();
      const payload = JSON.parse(JSON.parse(fetchImpl.mock.calls[0]![1].body).input[0].content);
      expect(payload.questionRecipe).toBeUndefined();
      expect(payload.confirmedIntent).toMatchObject({ originalQuestion: question, purpose: selection.option, confirmationComplete: true });
    }
  );

  it('passes the original question and confirmed purpose to the first native Hermes turn', async () => {
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn().mockImplementation(async () => new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output_text: JSON.stringify({ message: '記録の対策を確認しました。', needsClarification: false, openQuestions: [] }) } })}\n\n`));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const first = await service.chat({ caller: testCaller, consultationId, message: '穴の裏が膨らんだ事例の対策は？' });
    const selection = { prompt: first.confirmation!.prompt, option: first.confirmation!.options![0]! };
    const answer = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
    const payload = JSON.parse(JSON.parse(fetchImpl.mock.calls[0]![1].body).input[0].content);
    expect(payload.confirmedIntent).toEqual({ originalQuestion: '穴の裏が膨らんだ事例の対策は？', purpose: selection.option, confirmationComplete: false });
    expect(payload.questionRecipe).toMatchObject({ id: 'record-answer', version: '4', speculative: true });
    expect(payload.sourceDefinitions.map((source: { kind: string }) => source.kind)).toEqual(['nonconformity', 'work_instruction']);
    expect(payload.sourceDefinitions.find((source: { kind: string }) => source.kind === 'nonconformity')).toMatchObject({
      recordUnit: '1行 = 1件の不適合記録',
      relationKeys: [{ key: 'partNumber', target: 'work_instruction.partNumber' }]
    });
    expect(JSON.stringify(JSON.parse(fetchImpl.mock.calls[0]![1].body).instructions)).not.toContain('同じpartNumberだけ');
    expect(fixture.row.hermesConversationId).toBe(JSON.parse(fetchImpl.mock.calls[0]![1].body).conversation);
    expect(payload.caseState.openQuestions).toEqual([]);
    expect(answer.message).toBe('記録の対策を確認しました。');
    await service.chat({ caller: testCaller, consultationId, message: 'その対策をもう少し詳しく教えて' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('accepts server-resolved conditions and trusted DB facts without a duplicate native search', async () => {
    const fixture = dbFixture(true);
    const record = {
      kind: 'nonconformity', id: 'nc-grounded', evidenceKey: 'nonconformity:nc-grounded', nonconformityNo: '00008196',
      partNumber: 'MD005195722', originDepartmentCode: '110507051', originDepartmentName: '三島工場製造部機械課',
      condition: '加工不良', discoveredOn: '2026-09-04', sourceVersionDate: '2026-09-06', sourceResultCount: 1, sourceReturnedCount: 1, text: '加工不良'
    };
    const grounding = {
      resolution: {
        version: 1 as const,
        request: '三島工場の機械課の直近の不適合を2件探して',
        terms: ['三島工場', '機械課', '不適合'],
        requestedKinds: ['nonconformity' as const],
        requestedLimit: 2,
        unresolvedConditions: [],
        ambiguous: false,
        fields: [{
          kind: 'nonconformity' as const,
          field: 'originDepartmentName',
          status: 'resolved' as const,
          candidates: [{ kind: 'nonconformity' as const, field: 'originDepartmentName', value: '三島工場製造部機械課', code: '110507051', source: 'ScawStFutekigoCurrent', matchedTerms: ['三島工場', '機械課'] }],
          selected: { kind: 'nonconformity' as const, field: 'originDepartmentName', value: '三島工場製造部機械課', code: '110507051', source: 'ScawStFutekigoCurrent', matchedTerms: ['三島工場', '機械課'] }
        }]
      },
      conditions: { kind: 'nonconformity' as const, limit: 2, originDepartmentName: '三島工場製造部機械課', originDepartmentCode: '110507051' },
      result: { results: [record], total: 1, limit: 2, truncated: false, hasMore: { nonconformity: false, workInstruction: false }, nextCursor: { nonconformityOffset: null, workInstructionOffset: null } },
      evidence: [record]
    };
    const sourceResolver = { resolveAndSearch: vi.fn().mockResolvedValue(grounding) };
    const answerCache = { suggest: vi.fn().mockResolvedValue(null), candidates: vi.fn().mockResolvedValue(['候補']), answer: vi.fn() };
    const fetchImpl = vi.fn().mockResolvedValue(new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
      status: 'completed',
      output_text: JSON.stringify({ message: '正式な起因部署の直近記録です。', needsClarification: false, recordIds: ['nonconformity:nc-grounded'], recordView: 'summary' })
    } })}\n\n`));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, sourceResolver, answerCache,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const first = await service.chat({ caller: testCaller, consultationId, message: '三島工場の機械課の直近の不適合を2件探して' });
    const selection = { prompt: first.confirmation!.prompt, option: '候補' };
    const response = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
    const payload = JSON.parse(JSON.parse(fetchImpl.mock.calls[0]![1].body).input[0].content);

    expect(sourceResolver.resolveAndSearch).toHaveBeenCalledTimes(2);
    expect(payload.sourceResolution).toMatchObject({ ambiguous: false, requestedKinds: ['nonconformity'] });
    expect(payload.groundedSearch).toMatchObject({ conditions: grounding.conditions, result: grounding.result });
    expect(response.recordIds).toEqual(['nonconformity:nc-grounded']);
    expect(response.message).toBe('不適合を1件確認しました（返却1件）。不適合番号: 00008196。発見日: 2026-09-04。選択した記録カードは概要表示です。原文は詳細表示で確認できます。');
    expect(response.evidence[0]).toMatchObject({ id: 'nc-grounded' });
    expect(response.evidence[0]?.displayFields.detail).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'nonconformityNo', value: '00008196' }),
      expect.objectContaining({ key: 'discoveredOn', value: '2026-09-04' }),
      expect.objectContaining({ key: 'sourceVersionDate', value: '2026-09-06' }),
      expect.objectContaining({ key: 'sourceResultCount', value: '1' }),
      expect.objectContaining({ key: 'sourceReturnedCount', value: '1' })
    ]));
    expect(fixture.messages[2]!.evidence).toEqual([record]);
  });

  it('shows trusted source counts, identifiers, dates, and public text in normal source cards', async () => {
    const fixture = dbFixture(true);
    const partNumber = 'MD000006698';
    const shootingTarget = '研削';
    const stepOne = { kind: 'work_instruction', id: 'step-1', evidenceKey: 'work_instruction:step-1', partNumber, shootingTarget,
      step: 1, effectiveText: 'O3030\nベッセルコマ\n段差17', sourceVersionDate: '2026-09-06', publishedVersionId: 'version-1', publishedVersionCreatedAt: '2026-09-07T01:02:03.000Z', publishedRevisionId: 'revision-1', publishedRevisionCreatedAt: '2026-09-08T04:05:06.000Z', sourceGroupCount: 1, sourceGroupCountScope: 'returned_page', sourceRowCount: 2 };
    const stepTwo = { kind: 'work_instruction', id: 'step-2', evidenceKey: 'work_instruction:step-2', partNumber, shootingTarget,
      step: 2, effectiveText: 'O3035\n確認してから作業', sourceVersionDate: '2026-09-06', publishedVersionId: 'version-2', publishedVersionCreatedAt: '2026-09-07T07:08:09.000Z', publishedRevisionId: 'revision-2', publishedRevisionCreatedAt: '2026-09-08T10:11:12.000Z', sourceGroupCount: 1, sourceGroupCountScope: 'returned_page', sourceRowCount: 2 };
    const group = { kind: 'work_instruction', id: 'group-1', partNumber, shootingTarget, public: true,
      rows: [
        { id: 'row-1', steps: [stepOne] },
        { id: 'row-2', steps: [stepTwo] }
      ] };
    const grounding = {
      resolution: {
        version: 1 as const, request: `品番${partNumber}の公開${shootingTarget}要領`, terms: [partNumber, shootingTarget, '公開', '要領'],
        requestedKinds: ['work_instruction' as const], requestedLimit: 1, unresolvedConditions: [], ambiguous: false,
        fields: [
          { kind: 'work_instruction' as const, field: 'partNumber', status: 'resolved' as const, candidates: [{ kind: 'work_instruction' as const, field: 'partNumber', value: partNumber, source: 'WorkInstructionSourcePublication', matchedTerms: [partNumber] }],
            selected: { kind: 'work_instruction' as const, field: 'partNumber', value: partNumber, source: 'WorkInstructionSourcePublication', matchedTerms: [partNumber] } },
          { kind: 'work_instruction' as const, field: 'shootingTarget', status: 'resolved' as const, candidates: [{ kind: 'work_instruction' as const, field: 'shootingTarget', value: shootingTarget, source: 'WorkInstructionSourcePublication', matchedTerms: [shootingTarget] }],
            selected: { kind: 'work_instruction' as const, field: 'shootingTarget', value: shootingTarget, source: 'WorkInstructionSourcePublication', matchedTerms: [shootingTarget] } }
        ]
      },
      conditions: { kind: 'work_instruction' as const, limit: 1, partNumber, shootingTarget },
      result: { results: [group], total: 1, limit: 1, truncated: false, hasMore: { nonconformity: false, workInstruction: false }, nextCursor: { nonconformityOffset: null, workInstructionOffset: null } },
      evidence: [stepOne, stepTwo]
    };
    const sourceResolver = { resolveAndSearch: vi.fn().mockResolvedValue(grounding) };
    const fetchImpl = vi.fn().mockImplementation(async () => new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
      status: 'completed',
      output: [
        { type: 'function_call', name: 'business_hermes_search', call_id: 'search-public', arguments: JSON.stringify(grounding.conditions) },
        { type: 'function_call_output', call_id: 'search-public', output: JSON.stringify(grounding.result) }
      ],
      output_text: JSON.stringify({ message: '公開要領を2件確認しました。', needsClarification: false, recordIds: ['work_instruction:step-2'] })
    } })}\n\n`));
    const answerCache = { suggest: vi.fn().mockResolvedValue(null), candidates: vi.fn().mockResolvedValue(['候補']), answer: vi.fn() };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, sourceResolver, answerCache,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const first = await service.chat({ caller: testCaller, consultationId, message: `品番${partNumber}の公開${shootingTarget}要領の内容を教えて` });
    const selection = { prompt: first.confirmation!.prompt, option: '候補' };
    const response = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });

    expect(response.message).toBe('公開作業要領を1グループ（返却ページ内）、2行確認しました。元データ更新日: 2026-09-06。選択した記録カードは概要表示です。原文は詳細表示で確認できます。');
    expect(response.recordIds).toEqual(['work_instruction:step-2']);
    expect(response.recordView).toBe('summary');
    expect(response.consultation.messages.at(-1)?.content).toBe(response.message);
    const cards = response.evidence.filter((entry) => entry.kind === 'work_instruction');
    expect(cards).toHaveLength(1);
    expect(cards[0]?.displayFields?.summary).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'sourceGroupCount', value: '1' }),
      expect.objectContaining({ key: 'sourceGroupCountScope', value: '返却ページ内' }),
      expect.objectContaining({ key: 'sourceRowCount', value: '2' }),
      expect.objectContaining({ key: 'sourceVersionDate', value: '2026-09-06' })
    ]));
    expect(cards[0]?.displayFields?.detail.find((field) => field.key === 'text')?.value).toBe(stepTwo.effectiveText);
    expect(response.consultation.messages.at(-1)?.evidence.filter((entry) => entry.kind === 'work_instruction')).toHaveLength(2);

    await service.chat({ caller: testCaller, consultationId, message: '表示した手順の並びを確認して' });
    const nextPayload = JSON.parse(JSON.parse(fetchImpl.mock.calls[1]![1].body).input[0].content);
    expect(nextPayload.history.at(-1)).toMatchObject({ role: 'assistant', recordIds: ['work_instruction:step-2'] });
    expect(nextPayload.availableEvidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ evidenceKey: 'work_instruction:step-1', effectiveText: stepOne.effectiveText }),
      expect.objectContaining({ evidenceKey: 'work_instruction:step-2', effectiveText: stepTwo.effectiveText,
        sourceVersionDate: '2026-09-06', publishedVersionId: 'version-2', publishedVersionCreatedAt: '2026-09-07T07:08:09.000Z',
        publishedRevisionId: 'revision-2', publishedRevisionCreatedAt: '2026-09-08T10:11:12.000Z' })
    ]));
    expect(nextPayload.displayedEvidence).toEqual([
      expect.objectContaining({ evidenceKey: 'work_instruction:step-2', effectiveText: stepTwo.effectiveText })
    ]);
  });

  it('requires an official candidate confirmation before native search and display', async () => {
    const fixture = dbFixture(true);
    const officialDepartment = '三島工場製造部機械課';
    const record = {
      kind: 'nonconformity', id: 'nc-confirmed', evidenceKey: 'nonconformity:nc-confirmed', nonconformityNo: '00008196',
      partNumber: 'MD005195722', originDepartmentCode: '110507051', originDepartmentName: officialDepartment,
      condition: '加工不良', discoveredOn: '2026-09-04', sourceVersionDate: '2026-09-06', text: '加工不良'
    };
    const ambiguousResolution = {
      version: 1 as const, request: '三島工場の機械課の不適合', terms: ['三島工場', '機械課', '不適合'],
      requestedKinds: ['nonconformity' as const], requestedLimit: 2, unresolvedConditions: [], ambiguous: true,
      fields: [{ kind: 'nonconformity' as const, field: 'originDepartmentName', status: 'ambiguous' as const,
        candidates: [
          { kind: 'nonconformity' as const, field: 'originDepartmentName', value: officialDepartment, code: '110507051', source: 'ScawStFutekigoCurrent', matchedTerms: ['三島工場', '機械課'] },
          { kind: 'nonconformity' as const, field: 'originDepartmentName', value: '大阪工場製造部機械課', code: '220507051', source: 'ScawStFutekigoCurrent', matchedTerms: ['機械課'] }
        ] }]
    };
    const confirmedGrounding = {
      resolution: { ...ambiguousResolution, request: `${ambiguousResolution.request}\n${officialDepartment}`, ambiguous: false,
        fields: [{ ...ambiguousResolution.fields[0]!, status: 'resolved' as const, selected: ambiguousResolution.fields[0]!.candidates[0] }] },
      conditions: { kind: 'nonconformity' as const, limit: 2, originDepartmentName: officialDepartment, originDepartmentCode: '110507051' },
      result: { results: [record], total: 1, limit: 2, truncated: false, hasMore: { nonconformity: false, workInstruction: false }, nextCursor: { nonconformityOffset: null, workInstructionOffset: null } },
      evidence: [record]
    };
    const sourceResolver = { resolveAndSearch: vi.fn().mockImplementation(async (request: string) =>
      request.includes(officialDepartment) ? confirmedGrounding : { resolution: ambiguousResolution, conditions: null, result: null, evidence: [] }) };
    const nativeConfirmation = new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
      status: 'completed', output_text: JSON.stringify({ message: '起因部署を確認してください。', needsClarification: true,
        confirmation: { title: '起因部署の確認', prompt: 'どの正式な起因部署ですか？', options: [officialDepartment, '大阪工場製造部機械課'] } })
    } })}\n\n`);
    const nativeAnswer = new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
      status: 'completed',
      output: [
        { type: 'function_call', name: 'business_hermes_search', call_id: 'search-confirmed', arguments: JSON.stringify(confirmedGrounding.conditions) },
        { type: 'function_call_output', call_id: 'search-confirmed', output: JSON.stringify(confirmedGrounding.result) }
      ],
      output_text: JSON.stringify({ message: '正式な起因部署の記録です。', needsClarification: false, recordIds: ['nonconformity:nc-confirmed'] })
    } })}\n\n`);
    const fetchImpl = vi.fn().mockResolvedValueOnce(nativeConfirmation).mockResolvedValueOnce(nativeAnswer);
    const answerCache = { suggest: vi.fn().mockResolvedValue(null), candidates: vi.fn().mockResolvedValue(['候補']), answer: vi.fn() };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, sourceResolver, answerCache,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const first = await service.chat({ caller: testCaller, consultationId, message: '三島工場の機械課の不適合を2件探して' });
    const purposeSelection = { prompt: first.confirmation!.prompt, option: '候補' };
    const candidatePrompt = await service.chat({ caller: testCaller, consultationId, message: purposeSelection.option, selection: purposeSelection });
    const candidateSelection = { prompt: candidatePrompt.confirmation!.prompt, option: officialDepartment };
    const result = await service.chat({ caller: testCaller, consultationId, message: candidateSelection.option, selection: candidateSelection });

    expect(candidatePrompt.confirmation?.options).toEqual([officialDepartment, '大阪工場製造部機械課']);
    expect(sourceResolver.resolveAndSearch).toHaveBeenCalledTimes(3);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result.recordIds).toEqual(['nonconformity:nc-confirmed']);
    expect(result.evidence[0]).toMatchObject({ id: 'nc-confirmed' });
  });

  it('does not let a confirmed candidate A authorize candidate B', async () => {
    const fixture = dbFixture(true);
    const candidateA = '三島工場製造部機械課';
    const candidateB = '大阪工場製造部機械課';
    const resolution = {
      version: 1 as const, request: '三島工場の機械課の不適合', terms: ['三島工場', '機械課', '不適合'],
      requestedKinds: ['nonconformity' as const], requestedLimit: 1, unresolvedConditions: [], ambiguous: true,
      fields: [{ kind: 'nonconformity' as const, field: 'originDepartmentName', status: 'ambiguous' as const,
        candidates: [
          { kind: 'nonconformity' as const, field: 'originDepartmentName', value: candidateA, code: 'A', source: 'ScawStFutekigoCurrent', matchedTerms: ['機械課'] },
          { kind: 'nonconformity' as const, field: 'originDepartmentName', value: candidateB, code: 'B', source: 'ScawStFutekigoCurrent', matchedTerms: ['機械課'] }
        ] }]
    };
    const confirmedGrounding = {
      resolution: { ...resolution, ambiguous: false, fields: [{ ...resolution.fields[0]!, status: 'resolved' as const, selected: resolution.fields[0]!.candidates[0] }] },
      conditions: { kind: 'nonconformity' as const, limit: 1, originDepartmentName: candidateA, originDepartmentCode: 'A' },
      result: { results: [], total: 0, limit: 1, truncated: false }, evidence: []
    };
    const sourceResolver = { resolveAndSearch: vi.fn().mockImplementation(async (request: string) => request.includes(candidateA)
      ? confirmedGrounding : { resolution, conditions: null, result: null, evidence: [] }) };
    const fetchImpl = vi.fn().mockResolvedValue(new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
      status: 'completed',
      output: [
        { type: 'function_call', name: 'business_hermes_search', call_id: 'search-wrong-candidate', arguments: JSON.stringify({ kind: 'nonconformity', limit: 1, originDepartmentName: candidateA, originDepartmentCode: 'B' }) },
        { type: 'function_call_output', call_id: 'search-wrong-candidate', output: JSON.stringify({ results: [{ kind: 'nonconformity', id: 'nc-b', originDepartmentName: candidateB, originDepartmentCode: 'B' }], total: 1, limit: 1 }) }
      ],
      output_text: JSON.stringify({ message: '別候補の記録です。', needsClarification: false })
    } })}\n\n`));
    const answerCache = { suggest: vi.fn().mockResolvedValue(null), candidates: vi.fn().mockResolvedValue([candidateA]), answer: vi.fn() };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, sourceResolver, answerCache,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const first = await service.chat({ caller: testCaller, consultationId, message: '三島工場の機械課の不適合を1件探して' });
    const selection = { prompt: first.confirmation!.prompt, option: candidateA };
    const result = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });

    expect(result.reasonCode).toBe('HERMES_SEARCH_CONDITIONS_NOT_CONFIRMED');
    expect(fixture.messages).toHaveLength(3);
    const guardMeasurement = fixture.messages[2]!.searchDiagnostics.find((entry) => entry.kind === 'business-hermes-learning-v1') as { sourceGuardFailure?: unknown } | undefined;
    const guardFailure = guardMeasurement?.sourceGuardFailure;
    expect(guardFailure).toMatchObject({
      reasonCode: 'HERMES_SEARCH_CONDITIONS_NOT_CONFIRMED',
      expectedConditions: { kind: 'nonconformity', limit: 1, originDepartmentName: candidateA, originDepartmentCode: 'A' },
      nativeSearches: [{
        arguments: { kind: 'nonconformity', limit: 1, originDepartmentName: candidateA, originDepartmentCode: 'B' },
        queryPresent: false,
        conditionPresent: false
      }]
    });
  });

  it('does not accept a cached answer when source conditions are unresolved', async () => {
    const fixture = dbFixture(true);
    const sourceResolver = { resolveAndSearch: vi.fn().mockResolvedValue({
      resolution: {
        version: 1 as const, request: '架空工場の不適合', terms: ['架空工場'], requestedKinds: ['nonconformity' as const],
        requestedLimit: 10, unresolvedConditions: [], fields: [{
          kind: 'nonconformity' as const, field: 'originDepartmentName', status: 'ambiguous' as const,
          candidates: [{ kind: 'nonconformity' as const, field: 'originDepartmentName', value: '三島工場製造部機械課', source: 'ScawStFutekigoCurrent', matchedTerms: ['工場'] }]
        }], ambiguous: true
      },
      conditions: null, result: null, evidence: []
    }) };
    const cachedOption = `${CACHED_QUESTION_PREFIX}架空工場の不適合`;
    const answerCache = { suggest: vi.fn().mockResolvedValue(null), candidates: vi.fn().mockResolvedValue([cachedOption]), answer: vi.fn().mockResolvedValue({
      status: 'completed', output_text: JSON.stringify({ message: 'キャッシュ回答', needsClarification: false })
    }) };
    const fetchImpl = vi.fn().mockResolvedValue(new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
      status: 'completed', output_text: JSON.stringify({ message: '未確認回答', needsClarification: false })
    } })}\n\n`));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, sourceResolver, answerCache,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const first = await service.chat({ caller: testCaller, consultationId, message: '架空工場の不適合' });
    const selection = { prompt: first.confirmation!.prompt, option: cachedOption };
    const result = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });

    expect(answerCache.answer).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.reasonCode).toBeUndefined();
    expect(result.needsClarification).toBe(true);
    expect(result.confirmation?.options).toEqual(['三島工場製造部機械課']);
  });

  it('does not adopt a prepared single-source answer before native source verification', async () => {
    const fixture = dbFixture(true);
    const sourceOption = `${SOURCE_QUESTION_PREFIX}架空工場の不適合`;
    const sourceResolver = { resolveAndSearch: vi.fn().mockResolvedValue({
      resolution: {
        version: 1 as const, request: '架空工場の不適合', terms: ['架空工場'], requestedKinds: ['nonconformity' as const],
        requestedLimit: 10, unresolvedConditions: [], fields: [{
          kind: 'nonconformity' as const, field: 'originDepartmentName', status: 'ambiguous' as const,
          candidates: [{ kind: 'nonconformity' as const, field: 'originDepartmentName', value: '三島工場製造部機械課', source: 'ScawStFutekigoCurrent', matchedTerms: ['工場'] }]
        }], ambiguous: true
      },
      conditions: null, result: null, evidence: []
    }) };
    const preparedAnswer = { answer: vi.fn().mockResolvedValue({
      status: 'completed', output_text: JSON.stringify({ message: '単一資料の回答', needsClarification: false })
    }) };
    const answerCache = { suggest: vi.fn().mockResolvedValue(null), candidates: vi.fn().mockResolvedValue([sourceOption]), answer: vi.fn() };
    const fetchImpl = vi.fn().mockResolvedValue(new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
      status: 'completed', output_text: JSON.stringify({ message: '未確認回答', needsClarification: false })
    } })}\n\n`));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, sourceResolver, answerCache, preparedAnswer,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const first = await service.chat({ caller: testCaller, consultationId, message: '架空工場の不適合' });
    const selection = { prompt: first.confirmation!.prompt, option: sourceOption };
    const result = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });

    expect(preparedAnswer.answer).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.reasonCode).toBeUndefined();
    expect(result.needsClarification).toBe(true);
    expect(result.confirmation?.options).toEqual(['三島工場製造部機械課']);
  });

  it('discards the candidate for a supplement and rejects a forged first choice', async () => {
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn().mockImplementation(async () => new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output_text: '{"message":"確認しました。","needsClarification":false,"openQuestions":[]}' } })}\n\n`));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const first = await service.chat({ caller: testCaller, consultationId, message: '加工の不具合を調べたい' });
    const invalid = await service.chat({ caller: testCaller, consultationId, message: '選ぶ', selection: { prompt: first.confirmation!.prompt, option: '存在しない候補' } });
    expect(invalid.reasonCode).toBe('HERMES_INVALID_SELECTION');
    const supplement = await service.chat({ caller: testCaller, consultationId, message: '補足する', selection: { prompt: first.confirmation!.prompt, option: '自分の言葉で補足する' } });
    expect(supplement.clarificationMessage).toContain('補足');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fixture.row.hermesConversationId).toBe('hermes-conversation-1');
    await service.chat({ caller: testCaller, consultationId, message: '不適合番号7943の再発防止策です' });
    const payload = JSON.parse(JSON.parse(fetchImpl.mock.calls[1]![1].body).input[0].content);
    expect(payload.confirmedIntent).toEqual({ originalQuestion: '加工の不具合を調べたい', purpose: '不適合番号7943の再発防止策です', confirmationComplete: true });
  });

  function completedResponse(message = '確認済みの回答') {
    return new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
      status: 'completed', output_text: JSON.stringify({ message, needsClarification: false })
    } })}\n\n`);
  }

  it('starts before choice, joins unfinished inference once, and adopts its session only after validation', async () => {
    const fixture = dbFixture(true);
    let complete!: (response: Response) => void;
    const fetchImpl = vi.fn((_url: URL, options: RequestInit) => new Promise<Response>((resolve, reject) => {
      complete = resolve;
      options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const first = await service.chat({ caller: testCaller, consultationId, message: '不適合番号7943の再発防止策は？' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(first.confirmation?.options?.[0]).toBe('不適合の記録から答えを探す');
    expect(fixture.messages).toHaveLength(2);
    expect(fixture.row.hermesConversationId).toBe('hermes-conversation-1');
    const selection = { prompt: first.confirmation!.prompt, option: first.confirmation!.options![0]! };
    const answer = service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
    await vi.waitFor(() => expect(fixture.messages).toHaveLength(3));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    complete(completedResponse());
    expect((await answer).message).toBe('確認済みの回答');
    expect(fixture.messages).toHaveLength(4);
    expect(fixture.row.hermesConversationId).toBe(JSON.parse(fetchImpl.mock.calls[0]![1].body as string).conversation);
  });

  it('aborts an unmatched candidate and uses a separate confirmed session', async () => {
    const fixture = dbFixture(true);
    let speculativeSignal!: AbortSignal;
    const fetchImpl = vi.fn().mockImplementationOnce((_url: URL, options: RequestInit) => new Promise<Response>((_resolve, reject) => {
      speculativeSignal = options.signal!;
      speculativeSignal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    })).mockImplementation(async () => completedResponse('選ばれた原因の回答'));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const first = await service.chat({ caller: testCaller, consultationId, message: '穴加工について' });
    const selection = { prompt: first.confirmation!.prompt, option: first.confirmation!.options![1]! };
    const answer = await service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
    expect(speculativeSignal.aborted).toBe(true);
    expect(answer.message).toBe('選ばれた原因の回答');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const selectedBody = JSON.parse(fetchImpl.mock.calls[1]![1].body);
    expect(selectedBody.conversation).toBe('hermes-conversation-1');
    expect(JSON.parse(selectedBody.input[0].content).questionRecipe).toMatchObject({ id: 'record-cause', speculative: false });
  });

  it('expires an unselected completed answer and performs fresh inference', async () => {
    vi.useFakeTimers();
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn().mockImplementation(async () => completedResponse());
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const first = await service.chat({ caller: testCaller, consultationId, message: '番号7943について' });
    await vi.advanceTimersByTimeAsync(30_001);
    expect(fixture.messages).toHaveLength(2);
    const selection = { prompt: first.confirmation!.prompt, option: first.confirmation!.options![0]! };
    expect((await service.chat({ caller: testCaller, consultationId, message: selection.option, selection })).status).toBe('ready');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fixture.row.hermesConversationId).toBe('hermes-conversation-1');
  });

  it('cancels background readiness without persisting a speculative answer and releases its late lease', async () => {
    const fixture = dbFixture(true);
    let ready!: () => void;
    const runtime = { getMode: () => 'on_demand' as const, ensureReady: vi.fn(() => new Promise<void>((resolve) => { ready = resolve; })), release: vi.fn().mockResolvedValue(undefined) };
    const fetchImpl = vi.fn();
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, runtime,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat', provider: 'dgx' } });
    const first = await service.chat({ caller: testCaller, consultationId, message: '確認したい' });
    expect(first.confirmation).toBeDefined();
    expect(runtime.ensureReady).toHaveBeenCalledTimes(1);
    expect(await service.cancel(consultationId, testCaller)).toBe(true);
    ready();
    await vi.waitFor(() => expect(runtime.release).toHaveBeenCalledTimes(1));
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(fixture.messages).toHaveLength(2);
  });

  it('falls back after speculative failure without preventing a choice', async () => {
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn().mockRejectedValueOnce(new Error('offline')).mockImplementation(async () => completedResponse());
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const first = await service.chat({ caller: testCaller, consultationId, message: '番号7943について' });
    const selection = { prompt: first.confirmation!.prompt, option: first.confirmation!.options![0]! };
    expect((await service.chat({ caller: testCaller, consultationId, message: selection.option, selection })).status).toBe('ready');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('does not adopt a precomputed answer that fails existing evidence validation', async () => {
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn().mockImplementation(async () => new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
      status: 'completed', output_text: JSON.stringify({ message: '未検証', needsClarification: false, recordIds: ['nonconformity:foreign'] })
    } })}\n\n`));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const first = await service.chat({ caller: testCaller, consultationId, message: '記録を見たい' });
    const selection = { prompt: first.confirmation!.prompt, option: first.confirmation!.options![0]! };
    expect((await service.chat({ caller: testCaller, consultationId, message: selection.option, selection })).reasonCode).toBe('HERMES_RECORD_NOT_AVAILABLE');
    expect(fixture.row.hermesConversationId).toBe('hermes-conversation-1');
    expect(fixture.messages).toHaveLength(3);
  });

  it('bounds a joined prefetch and fallback by one foreground deadline', async () => {
    vi.useFakeTimers();
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn((_url: URL, options: RequestInit) => new Promise<Response>((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat', timeoutMs: 500 } });
    const first = await service.chat({ caller: testCaller, consultationId, message: '調べてください' });
    await vi.advanceTimersByTimeAsync(100);
    const selection = { prompt: first.confirmation!.prompt, option: first.confirmation!.options![0]! };
    const selected = service.chat({ caller: testCaller, consultationId, message: selection.option, selection });
    await vi.advanceTimersByTimeAsync(501);
    expect((await selected).reasonCode).toBe('HERMES_TIMEOUT');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls.every((call) => call[1].signal?.aborted)).toBe(true);
    expect(fixture.messages).toHaveLength(3);
  });

  it('does not start a second unselected candidate in another consultation', async () => {
    const firstFixture = dbFixture(true);
    const secondFixture = dbFixture(true);
    const otherId = '00000000-0000-0000-0000-000000000011';
    secondFixture.row.id = otherId;
    const fetchImpl = vi.fn().mockImplementation(async () => completedResponse());
    const config = { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' };
    const firstService = new BusinessHermesConsultationService({ db: firstFixture.db as never, fetchImpl, config });
    const secondService = new BusinessHermesConsultationService({ db: secondFixture.db as never, fetchImpl, config });
    await firstService.chat({ caller: testCaller, consultationId, message: '最初の相談' });
    const second = await secondService.chat({ caller: testCaller, consultationId: otherId, message: '別の相談' });
    expect(second.confirmation).toBeDefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const selection = { prompt: second.confirmation!.prompt, option: second.confirmation!.options![0]! };
    expect((await secondService.chat({ caller: testCaller, consultationId: otherId, message: selection.option, selection })).status).toBe('ready');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(secondFixture.row.hermesConversationId).toBe('hermes-conversation-1');
  });

  it('invalidates a candidate when the consultation state changes', async () => {
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn().mockImplementation(async () => completedResponse());
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const first = await service.chat({ caller: testCaller, consultationId, message: '元の相談' });
    fixture.row.summary = '別の端末から対象を訂正';
    const selection = { prompt: first.confirmation!.prompt, option: first.confirmation!.options![0]! };
    expect((await service.chat({ caller: testCaller, consultationId, message: selection.option, selection })).status).toBe('ready');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fixture.row.hermesConversationId).toBe('hermes-conversation-1');
  });

  it('projects trusted asset ids and ignores model supplied URLs', () => {
    const cards = projectTrustedEvidence([{
      kind: 'work_instruction', id: 'step-1', partNumber: 'PN-1', shootingTarget: '切削', text: '公開本文', sourceVersionDate: '2026-09-01T00:00:00.000Z', publishedVersionId: 'version-1', publishedVersionCreatedAt: '2026-09-02T00:00:00.000Z', publishedRevisionId: 'revision-1', publishedRevisionCreatedAt: '2026-09-03T00:00:00.000Z', asset_id: 'asset-1', photo_url: 'https://model.invalid/fake.jpg'
    }], new Set(['asset-1']));
    expect(cards[0]).toMatchObject({ imageAssetId: 'asset-1', imageUrl: '/api/work-instructions/assets/asset-1', rawImageLabel: '元写真（公開作業要領）', sourceUrl: '/kiosk/part-measurement/self-inspection?partNumber=PN-1&shootingTarget=%E5%88%87%E5%89%8A', sourceVersionDate: '2026-09-01T00:00:00.000Z', publishedVersionId: 'version-1', publishedVersionCreatedAt: '2026-09-02T00:00:00.000Z', publishedRevisionId: 'revision-1', publishedRevisionCreatedAt: '2026-09-03T00:00:00.000Z' });
    expect(cards[0]).not.toHaveProperty('photo_url');
    expect(cards[0]?.imageUrl).not.toContain('model.invalid');
  });

  it('keeps nonconformity evidence when condition is absent but a disposition is present', () => {
    const cards = projectTrustedEvidence([{
      kind: 'nonconformity', id: 'nc-1', partNumber: 'PN-1', condition: null,
      remarks: '漏れを確認', correctiveContent: 'シールを交換', disposition: '再検査'
    }], new Set());
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ kind: 'nonconformity', id: 'nc-1', text: '漏れを確認' });
  });

  it('keeps full source values in detail fields while marking shortened summary values', () => {
    const condition = '寸法の不適合内容。'.repeat(180);
    const instructionText = '公開作業要領の全文。'.repeat(220);
    const cards = projectTrustedEvidence([
      { kind: 'nonconformity', id: 'nc-long', partNumber: 'PN-LONG', condition },
      { kind: 'work_instruction', id: 'wi-long', partNumber: 'PN-LONG', step: 1, effectiveText: instructionText }
    ], new Set());
    const nonconformity = cards.find((card) => card.id === 'nc-long');
    const workInstruction = cards.find((card) => card.id === 'wi-long');
    const summaryCondition = nonconformity?.displayFields?.summary.find((field) => field.key === 'condition');
    const detailCondition = nonconformity?.displayFields?.detail.find((field) => field.key === 'condition');
    const detailText = workInstruction?.displayFields?.detail.filter((field) => field.key === 'text');

    expect(summaryCondition?.value).toMatch(/…$/u);
    expect(detailCondition?.value).toBe(condition);
    expect(detailText).toHaveLength(1);
    expect(detailText?.[0]?.value).toBe(instructionText);
  });

  it('uses the official Responses envelope, session key, runtime lease, and persists case-scoped history', async () => {
    const fixture = dbFixture();
    const fetchImpl = vi.fn().mockResolvedValue(new Response([
      `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [
        { type: 'function_call', name: 'mcp__business_api__business_hermes_search', call_id: 'call-business-search', arguments: '{"query":"本文"}' },
        { type: 'function_call_output', call_id: 'call-business-search', output: '<untrusted_tool_result source="business_api">\nExplanation from tool\n\n{"result":"{\\"evidence\\":[{\\"kind\\":\\"work_instruction\\",\\"id\\":\\"step-1\\",\\"partNumber\\":\\"PN-1\\",\\"text\\":\\"公開本文\\",\\"asset_id\\":\\"asset-1\\",\\"photo_url\\":\\"https://model.invalid/fake.jpg\\"}]}"}\n</untrusted_tool_result>' },
        { type: 'function_call', name: 'skill_view', call_id: 'call-skill-view', arguments: '{"name":"business-consultation"}' },
        { type: 'function_call_output', call_id: 'call-skill-view', output: '{"kind":"work_instruction","id":"skill-fake","partNumber":"PN-FAKE","text":"skill text"}' },
        { type: 'message', content: [{ type: 'output_text', text: '{"message":"次に確認してください。","title":"本文確認","relatedIdentifiers":[],"confirmedFacts":[],"openQuestions":[],"summary":"本文を確認","showEvidence":true,"evidenceIds":["work_instruction:step-1"],"confirmation":null}' }] }
      ] } })}\n\n`
    ].join(''), { headers: { 'content-type': 'text/event-stream' } }));
    const runtime = { ensureReady: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined), getMode: vi.fn().mockReturnValue('always_on') };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, runtime, config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'business-hermes-chat', provider: 'dgx', timeoutMs: 5_000 } });
    const result = await service.chat({ caller: testCaller, consultationId, message: '本文を確認してください' });
    expect(result.status).toBe('ready');
    expect(result.evidenceVisible).toBe(true);
    expect(result.evidence[0]).toMatchObject({ imageAssetId: 'asset-1', imageUrl: '/api/work-instructions/assets/asset-1' });
    expect(fetchImpl).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({
      headers: expect.objectContaining({ 'X-Hermes-Session-Key': 'hermes-conversation-1' }),
      body: expect.stringContaining('出力から省略した案件状態はサーバーの既存値を保持し')
    }));
    expect(JSON.parse(fetchImpl.mock.calls[0]![1].body)).toMatchObject({ conversation: 'hermes-conversation-1', store: true });
    expect(runtime.ensureReady).toHaveBeenCalledWith('business_hermes');
    expect(runtime.release).toHaveBeenCalledWith('business_hermes');
    expect(fixture.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
  });

  it('retains trusted evidence for a normal answer while hiding cards on consultation reopen', async () => {
    const fixture = dbFixture();
    const evidence = { kind: 'nonconformity', id: 'nc-normal', partNumber: '', text: '寸法が規格外' };
    const fetchImpl = vi.fn().mockResolvedValue(new Response([
      `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [
        { type: 'function_call', name: 'mcp__business_api__business_hermes_search', call_id: 'normal-search', arguments: '{"query":"状態"}' },
        { type: 'function_call_output', call_id: 'normal-search', output: JSON.stringify({ results: [evidence] }) },
        { type: 'message', content: [{ type: 'output_text', text: '{"message":"寸法の状態を確認しました。","title":"状態確認","relatedIdentifiers":[],"confirmedFacts":[],"openQuestions":[],"summary":"状態を確認","showEvidence":false,"confirmation":null}' }] }
      ] } })}\n\n`
    ].join(''), { headers: { 'content-type': 'text/event-stream' } }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const result = await service.chat({ caller: testCaller, consultationId, message: '状態を確認してください' });

    expect(result.evidence).toEqual([expect.objectContaining(evidence)]);
    expect(result.evidenceVisible).toBe(false);
    expect(fixture.messages.at(-1)?.evidence).toEqual({ items: result.evidence, visible: false, visibleIds: [], recordIds: [] });
    expect(result.consultation.messages.at(-1)).toMatchObject({ evidence: result.evidence, evidenceVisible: false });
    expect((await service.get(consultationId))?.messages.at(-1)).toMatchObject({ evidence: result.evidence, evidenceVisible: false });
  });

  it('does not save or present a successful answer when evidence display has no valid ids', async () => {
    const fixture = dbFixture();
    const fetchImpl = vi.fn().mockResolvedValue(new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [
      { type: 'function_call', name: 'mcp__business_api__business_hermes_search', call_id: 'photo-search-no-id' },
      { type: 'function_call_output', call_id: 'photo-search-no-id', output: JSON.stringify({ results: [{ kind: 'work_instruction', id: 'wi-1', partNumber: 'PN-1', text: '公開手順', asset_id: 'asset-1' }] }) },
      { type: 'message', content: [{ type: 'output_text', text: '{"message":"写真を表示しました。","title":"写真確認","relatedIdentifiers":[],"confirmedFacts":[],"openQuestions":[],"summary":"写真確認","showEvidence":true,"needsClarification":false,"confirmation":null}' }] }
    ] } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const result = await service.chat({ caller: testCaller, consultationId, message: '写真を見せてください' });

    expect(result).toMatchObject({
      status: 'unavailable',
      reasonCode: 'HERMES_EVIDENCE_NOT_AVAILABLE',
      message: '写真・資料を表示できませんでした。もう一度お試しください。',
      evidence: []
    });
    expect(fixture.messages.map((message) => message.role)).toEqual(['user']);
    expect(fixture.db.businessHermesConsultation.update).not.toHaveBeenCalled();
  });

  it('keeps all trusted current evidence while displaying only the explicitly selected id', async () => {
    const fixture = dbFixture();
    const fetchImpl = vi.fn().mockResolvedValue(new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [
      { type: 'function_call', name: 'mcp__business_api__business_hermes_search', call_id: 'candidate-search', arguments: '{}' },
      { type: 'function_call_output', call_id: 'candidate-search', output: JSON.stringify({ results: [
        { kind: 'nonconformity', id: 'nc-1', nonconformityNo: 'NC-1', remarks: '寸法差', partNumber: null },
        { kind: 'nonconformity', id: 'nc-2', nonconformityNo: 'NC-2', remarks: '傷', partNumber: null }
      ] }) },
        { type: 'message', content: [{ type: 'output_text', text: '{"message":"NC-1の根拠を表示します。","title":"根拠確認","relatedIdentifiers":[],"confirmedFacts":[],"openQuestions":[],"summary":"根拠確認","showEvidence":true,"evidenceIds":["nonconformity:nc-1","nonconformity:foreign-case","work_instruction:missing"],"recordIds":["nonconformity:nc-2"],"recordView":"summary","needsClarification":false,"confirmation":null}' }] }
    ] } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const result = await service.chat({ caller: testCaller, consultationId, message: 'NC-1の根拠を見せてください' });

    expect(result.evidence.map((item) => item.id)).toEqual(['nc-1', 'nc-2']);
    expect(result.evidenceVisibleIds).toEqual(['nonconformity:nc-1']);
    expect(fixture.messages.at(-1)?.evidence).toMatchObject({
      items: [expect.objectContaining({ id: 'nc-1' }), expect.objectContaining({ id: 'nc-2' })],
      visible: true,
      visibleIds: ['nonconformity:nc-1'],
      recordIds: ['nonconformity:nc-2'],
      recordView: 'summary'
    });
    expect(result.consultation.messages.at(-1)).toMatchObject({
      evidence: [expect.objectContaining({ id: 'nc-1' }), expect.objectContaining({ id: 'nc-2' })],
      evidenceVisible: true,
      evidenceVisibleIds: ['nonconformity:nc-1'],
      recordIds: ['nonconformity:nc-2'],
      recordView: 'summary'
    });
  });

  it('projects selected records into summary/detail fields and persists the display choice', async () => {
    const fixture = dbFixture();
    const record = {
      kind: 'nonconformity', id: 'nc-record', nonconformityNo: 'NC-42', partNumber: 'PN-42',
      partName: 'ブラケット', machineName: '検査機', discoveredOn: '2026-09-01', condition: '寸法差',
      originDepartmentName: '機械課', remarks: '備考', disposition: '再検査', correctiveContent: '交換'
    };
    const fetchImpl = vi.fn().mockResolvedValue(new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [
      { type: 'function_call', name: 'mcp__business_api__business_hermes_search', call_id: 'record-search', arguments: '{}' },
      { type: 'function_call_output', call_id: 'record-search', output: JSON.stringify({ results: [record] }) },
      { type: 'message', content: [{ type: 'output_text', text: '{"message":"記録を表示します。","recordIds":["nonconformity:nc-record"],"recordView":"detail","needsClarification":false}' }] }
    ] } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const result = await service.chat({ caller: testCaller, consultationId, message: '記録を見せてください' });

    expect(result.recordIds).toEqual(['nonconformity:nc-record']);
    expect(result.recordView).toBe('detail');
    expect(result.evidence[0]?.displayFields).toEqual({
      summary: expect.arrayContaining([
        { key: 'nonconformityNo', label: '不適合番号', value: 'NC-42' },
        { key: 'condition', label: '不適合内容', value: '寸法差' }
      ]),
      detail: expect.arrayContaining([{ key: 'correctiveContent', label: '個別是正', value: '交換' }])
    });
    expect(fixture.messages.at(-1)?.evidence).toMatchObject({ recordIds: ['nonconformity:nc-record'], recordView: 'detail' });
    expect((await service.get(consultationId))?.messages.at(-1)).toMatchObject({ recordIds: ['nonconformity:nc-record'], recordView: 'detail' });
  });

  it('reuses a stored record for a later explicit display request', async () => {
    const fixture = dbFixture();
    const record = {
      kind: 'nonconformity', id: 'nc-stored', nonconformityNo: 'NC-43', partNumber: 'PN-43',
      discoveredOn: '2026-09-02', condition: 'キズ'
    };
    const response = (text: string) => new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [
      { type: 'message', content: [{ type: 'output_text', text }] }
    ] } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [
        { type: 'function_call', name: 'mcp__business_api__business_hermes_search', call_id: 'stored-record-search', arguments: '{}' },
        { type: 'function_call_output', call_id: 'stored-record-search', output: JSON.stringify({ results: [record] }) },
        { type: 'message', content: [{ type: 'output_text', text: '{"message":"記録を確認しました。","needsClarification":false}' }] }
      ] } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }))
      .mockResolvedValueOnce(response('{"message":"記録を表示します。","recordIds":["nonconformity:nc-stored"],"recordView":"summary","needsClarification":false}'));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    await service.chat({ caller: testCaller, consultationId, message: '記録を確認してください' });
    const shown = await service.chat({ caller: testCaller, consultationId, message: 'その記録を表示してください' });

    expect(shown.recordIds).toEqual(['nonconformity:nc-stored']);
    expect(shown.evidence).toEqual([expect.objectContaining({ id: 'nc-stored', displayFields: expect.objectContaining({
      summary: expect.arrayContaining([{ key: 'condition', label: '不適合内容', value: 'キズ' }])
    }) })]);
    expect(fixture.messages.at(-1)?.evidence).toMatchObject({
      recordIds: ['nonconformity:nc-stored'],
      items: [expect.objectContaining({ id: 'nc-stored' })]
    });
    expect((await service.get(consultationId))?.messages.at(-1)).toMatchObject({
      recordIds: ['nonconformity:nc-stored'],
      evidence: [expect.objectContaining({ id: 'nc-stored' })]
    });
  });

  it('rejects unknown, mixed, and malformed record ids without saving the model answer', async () => {
    const cases = [
      '["nonconformity:foreign"]',
      '["nonconformity:nc-record","nonconformity:foreign"]',
      '"nonconformity:nc-record"'
    ];
    for (const recordIds of cases) {
      const fixture = dbFixture();
      const fetchImpl = vi.fn().mockResolvedValue(new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [
        { type: 'function_call', name: 'mcp__business_api__business_hermes_search', call_id: 'record-search', arguments: '{}' },
        { type: 'function_call_output', call_id: 'record-search', output: JSON.stringify({ results: [{ kind: 'nonconformity', id: 'nc-record', partNumber: 'PN-42', condition: '寸法差' }] }) },
        { type: 'message', content: [{ type: 'output_text', text: `{"message":"記録を表示しました。","recordIds":${recordIds},"recordView":"summary","needsClarification":false}` }] }
      ] } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }));
      const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

      const result = await service.chat({ caller: testCaller, consultationId, message: '記録を表示してください' });

      expect(result).toMatchObject({ status: 'unavailable', reasonCode: 'HERMES_RECORD_NOT_AVAILABLE', message: '記録を表示できませんでした。もう一度お試しください。' });
      expect(fixture.messages.map((message) => message.role)).toEqual(['user']);
      expect(fixture.db.businessHermesConsultation.update).not.toHaveBeenCalled();
    }
  });

  it('revalidates a stored work-instruction photo before displaying it on a later turn', async () => {
    const fixture = dbFixture();
    const first = { kind: 'work_instruction', id: 'wi-1', partNumber: 'PN-1', text: '公開手順', asset_id: 'asset-1' };
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [
        { type: 'function_call', name: 'mcp__business_api__business_hermes_search', call_id: 'wi-search', arguments: '{}' },
        { type: 'function_call_output', call_id: 'wi-search', output: JSON.stringify({ results: [first] }) },
        { type: 'message', content: [{ type: 'output_text', text: '{"message":"公開要領を確認しました。","title":"要領確認","relatedIdentifiers":[],"confirmedFacts":[],"openQuestions":[],"summary":"要領確認","showEvidence":false,"evidenceIds":[],"needsClarification":false,"confirmation":null}' }] }
      ] } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }))
      .mockResolvedValueOnce(new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [
        { type: 'message', content: [{ type: 'output_text', text: '{"message":"公開要領の写真を表示します。","title":"写真確認","relatedIdentifiers":[],"confirmedFacts":[],"openQuestions":[],"summary":"写真確認","showEvidence":true,"evidenceIds":["work_instruction:wi-1"],"needsClarification":false,"confirmation":null}' }] }
      ] } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const hidden = await service.chat({ caller: testCaller, consultationId, message: '公開要領を確認してください' });
    const shown = await service.chat({ caller: testCaller, consultationId, message: 'その写真を見せてください' });

    expect(hidden.evidenceVisible).toBe(false);
    expect(shown.evidence).toEqual([expect.objectContaining({ id: 'wi-1', imageAssetId: 'asset-1', imageUrl: '/api/work-instructions/assets/asset-1', imageMimeType: 'image/jpeg' })]);
    expect(shown.evidenceVisibleIds).toEqual(['work_instruction:wi-1']);
    expect(shown.consultation.messages.at(-1)).toMatchObject({ evidenceVisible: true, evidenceVisibleIds: ['work_instruction:wi-1'] });
  });

  it('does not reuse a stored photo when its asset is no longer active', async () => {
    const fixture = dbFixture();
    const activeLookup = vi.fn()
      .mockResolvedValueOnce([{ id: 'asset-2', mimeType: 'image/jpeg' }])
      .mockResolvedValueOnce([]);
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [
        { type: 'function_call', name: 'mcp__business_api__business_hermes_search', call_id: 'photo-search', arguments: '{}' },
        { type: 'function_call_output', call_id: 'photo-search', output: JSON.stringify({ results: [{ kind: 'work_instruction', id: 'wi-inactive', partNumber: 'PN-2', text: '手順', asset_id: 'asset-2' }] }) },
        { type: 'message', content: [{ type: 'output_text', text: '{"message":"確認しました。","title":"確認","relatedIdentifiers":[],"confirmedFacts":[],"openQuestions":[],"summary":"確認","showEvidence":false,"evidenceIds":[],"needsClarification":false,"confirmation":null}' }] }
      ] } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }))
      .mockResolvedValueOnce(new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [
        { type: 'message', content: [{ type: 'output_text', text: '{"message":"写真を表示します。","title":"写真","relatedIdentifiers":[],"confirmedFacts":[],"openQuestions":[],"summary":"写真","showEvidence":true,"evidenceIds":["work_instruction:wi-inactive"],"needsClarification":false,"confirmation":null}' }] }
      ] } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, activeAssetLookup: activeLookup,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    await service.chat({ caller: testCaller, consultationId, message: '手順を確認してください' });
    const shown = await service.chat({ caller: testCaller, consultationId, message: '写真を見せてください' });

    expect(shown.evidence).toEqual([expect.objectContaining({ kind: 'work_instruction', id: 'wi-inactive' })]);
    expect(shown.evidence[0]).not.toHaveProperty('imageUrl');
    expect(activeLookup).toHaveBeenNthCalledWith(2, ['asset-2']);
  });

  it('acquires the consultation DGX lease when the independent guide uses OpenAI', async () => {
    const previous = { BUSINESS_HERMES_PROVIDER: env.BUSINESS_HERMES_PROVIDER,
      BUSINESS_HERMES_CHAT_BASE_URL: env.BUSINESS_HERMES_CHAT_BASE_URL,
      BUSINESS_HERMES_CHAT_API_KEY: env.BUSINESS_HERMES_CHAT_API_KEY,
      BUSINESS_HERMES_CHAT_MODEL: env.BUSINESS_HERMES_CHAT_MODEL };
    Object.assign(env, { BUSINESS_HERMES_PROVIDER: 'openai', BUSINESS_HERMES_CHAT_BASE_URL: 'http://hermes.local',
      BUSINESS_HERMES_CHAT_API_KEY: 'test-key', BUSINESS_HERMES_CHAT_MODEL: 'chat' });
    try {
      const runtime = { ensureReady: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined) };
      const fetchImpl = vi.fn().mockResolvedValue(new Response(`data: ${JSON.stringify({type: 'response.completed', response: {status: 'completed', output: [
        {type: 'message', content: [{type: 'output_text', text: '確認しました。'}]}
      ]}})}\n\n`));
      const service = new BusinessHermesConsultationService({ db: dbFixture().db as never, runtime, fetchImpl });
      expect((await service.chat({ caller: testCaller,consultationId, message: '確認したい'})).status).toBe('ready');
      expect(runtime.ensureReady).toHaveBeenCalledWith('business_hermes');
      expect(runtime.release).toHaveBeenCalledWith('business_hermes');
    } finally { Object.assign(env, previous); }
  });

  it('keeps legacy consultation evidence available without reviving automatic card display', async () => {
    const fixture = dbFixture(true);
    fixture.messages.push({
      id: 'legacy-assistant',
      role: 'assistant',
      content: '以前の回答',
      evidence: [{ kind: 'nonconformity', id: 'legacy-nc', title: '00008195', text: '備考' }],
      createdAt: new Date()
    });
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const detail = await service.get(consultationId);
    expect(detail?.messages).toEqual([expect.objectContaining({
      content: '以前の回答',
      evidence: [{ kind: 'nonconformity', id: 'legacy-nc', title: '00008195', text: '備考' }],
      evidenceVisible: false
    })]);
  });

  it('keeps trusted nonconformity cards when the source has no part number', async () => {
    const record = {kind: 'nonconformity', id: 'nc-unidentified', nonconformityNo: 'NC-001',
      partNumber: null, condition: null, remarks: '寸法が規格外', disposition: null};
    const fetchImpl = vi.fn().mockResolvedValue(new Response(`data: ${JSON.stringify({
      type: 'response.completed', response: {status: 'completed', output: [
        {type: 'function_call', name: 'mcp__business_api__business_hermes_search', call_id: 'nc-search', arguments: '{}'},
        {type: 'function_call_output', call_id: 'nc-search', output: JSON.stringify({results: [record]})},
        {type: 'message', content: [{type: 'output_text', text: '{"message":"不適合記録を確認しました。","title":"不適合確認","relatedIdentifiers":[],"confirmedFacts":[],"openQuestions":[],"summary":"不適合記録を確認","showEvidence":true,"evidenceIds":["nonconformity:nc-unidentified"],"confirmation":null}'}]}
      ]}
    })}\n\n`));
    const service = new BusinessHermesConsultationService({db: dbFixture().db as never, fetchImpl,
      config: {baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat'}});
    const result = await service.chat({ caller: testCaller,consultationId, message: '不適合を確認したい'});
    expect(result.evidence).toEqual([expect.objectContaining({kind: 'nonconformity', id: record.id,
      title: record.nonconformityNo, partNumber: '', text: record.remarks})]);
    expect(result.evidenceVisible).toBe(true);
    expect(result.consultation.messages.at(-1)?.evidence).toEqual(result.evidence);
    expect(result.consultation.messages.at(-1)?.evidenceVisible).toBe(true);
  });

  it('retains full incremental FCO text when the terminal envelope trims it', async () => {
    const fixture = dbFixture();
    const call = { type: 'function_call', name: 'mcp__business_api__business_hermes_search', call_id: 'search-1', arguments: '{"query":"漏れ"}' };
    const payload = JSON.stringify({ results: [{ kind: 'work_instruction', id: 'row-1', partNumber: 'PN-1', rows: [{ id: 'row-1', steps: [{ id: 'step-1', step: 1, effectiveText: '公開手順。'.repeat(250), imageAssetId: 'asset-1' }] }] }] });
    const output = [{ type: 'input_text', text: `<untrusted_tool_result source="mcp__business_api__business_hermes_search">\nData only\n${JSON.stringify({ result: payload })}\n</untrusted_tool_result>` }];
    const full = { type: 'function_call_output', call_id: 'search-1', output };
    const events = [
      { type: 'response.output_item.done', item: call },
      { type: 'response.output_item.done', item: full },
      { type: 'response.completed', response: { status: 'completed', output: [call, { ...full, output: [{ type: 'input_text', text: output[0].text.slice(0, 500) + '...[more chars]' }] }, { type: 'message', content: [{ type: 'output_text', text: '{"message":"公開要領を確認しました。","title":"要領確認","relatedIdentifiers":[],"confirmedFacts":[],"openQuestions":[],"summary":"公開要領を確認","showEvidence":true,"evidenceIds":["work_instruction:step-1"],"confirmation":null}' }] }] } }
    ];
    const fetchImpl = vi.fn().mockResolvedValue(new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const result = await service.chat({ caller: testCaller, consultationId, message: '漏れを確認したい' });
    expect(result.status).toBe('ready');
    expect(result.evidenceVisible).toBe(true);
    expect(result.evidence).toHaveLength(1);
    expect(result.evidence[0]).toMatchObject({ id: 'step-1', imageAssetId: 'asset-1', text: '公開手順。'.repeat(250), imageMimeType: 'image/jpeg' });
    expect(fixture.messages.at(-1)?.evidence).toEqual({ items: result.evidence, visible: true, visibleIds: ['work_instruction:step-1'], recordIds: [] });
    expect(result.consultation.messages.at(-1)?.searchDiagnostics).toEqual([{
      arguments: { query: '漏れ' }, total: null, truncated: false, resultIds: ['row-1']
    }]);
  });

  it('does not treat a text-done event as a completed investigation after disconnect', async () => {
    const fixture = dbFixture();
    const fetchImpl = vi.fn().mockResolvedValue(new Response(`data: ${JSON.stringify({ type: 'response.output_text.done', text: '途中の回答' })}\n\n`));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const result = await service.chat({ caller: testCaller, consultationId, message: '確認したい' });
    expect(result.reasonCode).toBe('HERMES_INCOMPLETE');
    expect(fixture.messages.map((message) => message.role)).toEqual(['user']);
  });

  it('preserves the previous derived summary when a response omits canonical state', async () => {
    const fixture = dbFixture();
    fixture.row.summary = '前回の引継ぎ要約';
    const fetchImpl = vi.fn().mockResolvedValue(new Response([
      `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output_text: '本文だけの回答' } })}\n\n`
    ].join(''), { headers: { 'content-type': 'text/event-stream' } }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat', timeoutMs: 5_000 } });
    const result = await service.chat({ caller: testCaller, consultationId, message: '続き' });
    expect(result.consultation.summary).toBe('前回の引継ぎ要約');
  });

  it('preserves omitted case state instead of deriving identifiers from evidence', async () => {
    const fixture = dbFixture();
    fixture.row.title = '既存相談';
    fixture.row.relatedIdentifiers = ['PN-OLD'];
    fixture.row.confirmedFacts = ['既知の確認事項'];
    fixture.row.summary = '既存の引継ぎ';
    const fetchImpl = vi.fn().mockResolvedValue(new Response([
      `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [
        { type: 'function_call', name: 'mcp__business_api__business_hermes_search', call_id: 'omitted-state-search', arguments: '{}' },
        { type: 'function_call_output', call_id: 'omitted-state-search', output: JSON.stringify({ results: [{ kind: 'nonconformity', id: 'nc-new', partNumber: 'PN-NEW', remarks: '新しい確認事項' }] }) },
        { type: 'message', content: [{ type: 'output_text', text: '{"message":"確認しました。","needsClarification":false}' }] }
      ] } })}\n\n`
    ].join(''), { headers: { 'content-type': 'text/event-stream' } }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat', timeoutMs: 5_000 } });

    const result = await service.chat({ caller: testCaller, consultationId, message: '続き' });

    expect(result.consultation).toMatchObject({
      title: '既存相談',
      relatedIdentifiers: ['PN-OLD'],
      confirmedFacts: ['既知の確認事項'],
      summary: '既存の引継ぎ'
    });
  });

  it('allows explicit empty state values to clear the previous case state', async () => {
    const fixture = dbFixture();
    fixture.row.title = '既存相談';
    fixture.row.relatedIdentifiers = ['PN-OLD'];
    fixture.row.confirmedFacts = ['既知の確認事項'];
    fixture.row.openQuestions = ['未解決事項'];
    fixture.row.summary = '既存の引継ぎ';
    const fetchImpl = vi.fn().mockResolvedValue(new Response([
      `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output_text: '{"message":"前提を訂正しました。","title":"訂正後の相談","relatedIdentifiers":[],"confirmedFacts":[],"openQuestions":[],"summary":"","needsClarification":false}' } })}\n\n`
    ].join(''), { headers: { 'content-type': 'text/event-stream' } }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat', timeoutMs: 5_000 } });

    const result = await service.chat({ caller: testCaller, consultationId, message: '前提を訂正します' });

    expect(result.consultation).toMatchObject({
      title: '訂正後の相談',
      relatedIdentifiers: [],
      confirmedFacts: [],
      openQuestions: [],
      summary: ''
    });
  });

  it('keeps structured case state from a message item and gives inherited steps distinct evidence ids', async () => {
    const fixture = dbFixture();
    const fetchImpl = vi.fn().mockResolvedValue(new Response([
      `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [
        { type: 'function_call', name: 'tool_call', call_id: 'call-business-detail', arguments: '{"name":"mcp__business_api__business_hermes_get_detail","arguments":{"kind":"work_instruction","id":"row-1"}}' },
        { type: 'function_call_output', call_id: 'call-business-detail', output: '<untrusted_tool_result>note\n{"result":"{\\"workInstructions\\":[{\\"id\\":\\"row-1\\",\\"kind\\":\\"work_instruction\\",\\"partNumber\\":\\"PN-1\\",\\"steps\\":[{\\"step\\":1,\\"text\\":\\"one\\"},{\\"step\\":2,\\"text\\":\\"two\\"}]}]}"}</untrusted_tool_result>' },
        { type: 'message', content: [{ type: 'output_text', text: '{"message":"確認済み","title":"PN-1相談","relatedIdentifiers":["PN-1"],"confirmedFacts":["step 1"],"openQuestions":[],"summary":"要約"}' }] },
        { type: 'message', content: [{ type: 'output_text', text: '表示本文' }] }
      ] } })}\n\n`
    ].join(''), { headers: { 'content-type': 'text/event-stream' } }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'business-hermes-chat', timeoutMs: 5_000 } });
    const result = await service.chat({ caller: testCaller, consultationId, message: '続き' });
    expect(result.message).toBe('確認済み');
    expect(result.evidence.map((item) => item.id)).toEqual(['row-1:step:1', 'row-1:step:2']);
    expect(result.consultation.relatedIdentifiers).toEqual(['PN-1']);
    expect(result.consultation.confirmedFacts).toEqual(['step 1']);
    expect(result.consultation.summary).toBe('要約');
    expect(result.consultation.enabled).toBe(true);
  });

  it('lets a later canonical title refine an automatically generated case title', async () => {
    const fixture = dbFixture();
    fixture.row.title = '漏れ原因の確認';
    const fetchImpl = vi.fn().mockResolvedValue(new Response([
      `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output_text: '{"message":"PN-Bの組立工程を確認します","title":"PN-B 組立シール面の漏れ","relatedIdentifiers":["PN-B"],"confirmedFacts":[],"openQuestions":[],"summary":"PN-Bの組立工程を確認"}' } })}\n\n`
    ].join(''), { headers: { 'content-type': 'text/event-stream' } }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'business-hermes-chat', timeoutMs: 5_000 } });
    const result = await service.chat({ caller: testCaller, consultationId, message: 'PN-Bの組立工程に訂正します' });
    expect(result.consultation.title).toBe('PN-B 組立シール面の漏れ');
  });

  it('does not expose malformed canonical JSON as the user-facing answer', async () => {
    const fixture = dbFixture();
    const malformed = '{"message":"確認済み\n内部改行"}';
    const fetchImpl = vi.fn().mockResolvedValue(new Response([
      `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output_text: malformed } })}\n\n`
    ].join(''), { headers: { 'content-type': 'text/event-stream' } }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'business-hermes-chat', timeoutMs: 5_000 } });
    const result = await service.chat({ caller: testCaller, consultationId, message: '確認してください' });
    expect(result.status).toBe('unavailable');
    expect(result.reasonCode).toBe('HERMES_RESPONSE_INVALID');
    expect(result.message).toBeNull();
  });

  it('tells when the DGX in other use will resume', async () => {
    const fixture = dbFixture();
    const resumeAt = new Date(Date.now() + 3_600_000);
    const runtime = { ensureReady: vi.fn().mockRejectedValue(new InferenceDeferredError(resumeAt)), release: vi.fn(), getMode: vi.fn() };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl: vi.fn(), runtime,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'business-hermes-chat', provider: 'dgx', timeoutMs: 5_000 } });
    const result = await service.chat({ caller: testCaller, consultationId, message: '本文を確認してください' });
    expect(result).toMatchObject({ status: 'unavailable', reasonCode: 'HERMES_DGX_IN_OTHER_USE', message: otherUseMessage(resumeAt) });
  });

  it('returns the existing upstream failure contract for the Hermes retry failure envelope', async () => {
    const fixture = dbFixture();
    const fetchImpl = vi.fn().mockResolvedValue(new Response([
      `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output_text: 'API call failed after 3 retries: HTTP 502: bad gateway: [Errno 111] Connection refused' } })}\n\n`
    ].join(''), { headers: { 'content-type': 'text/event-stream' } }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'business-hermes-chat', timeoutMs: 5_000 } });

    const result = await service.chat({ caller: testCaller, consultationId, message: '訂正を確認してください' });

    expect(result).toMatchObject({ status: 'unavailable', reasonCode: 'HERMES_UPSTREAM_UNAVAILABLE', message: null });
    expect(fixture.messages.map((message) => message.role)).toEqual(['user']);
    expect(fixture.db.businessHermesConsultation.update).not.toHaveBeenCalled();
  });

  it('keeps the same text when a normal JSON answer quotes the upstream error', async () => {
    const fixture = dbFixture();
    const quoted = 'API call failed after 3 retries: HTTP 502: bad gateway: [Errno 111] Connection refused';
    const fetchImpl = vi.fn().mockResolvedValue(new Response([
      `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output_text: JSON.stringify({ message: quoted, needsClarification: false }) } })}\n\n`
    ].join(''), { headers: { 'content-type': 'text/event-stream' } }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'business-hermes-chat', timeoutMs: 5_000 } });

    const result = await service.chat({ caller: testCaller, consultationId, message: 'エラー文を引用して確認してください' });

    expect(result).toMatchObject({ status: 'ready', message: quoted });
    expect(fixture.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
  });

  it('returns an optional model-requested confirmation without deriving one from identifiers', async () => {
    const fixture = dbFixture();
    const fetchImpl = vi.fn().mockResolvedValue(new Response([
      `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output_text: '{"message":"候補を確認しました","title":"漏れ調査","relatedIdentifiers":["PN-B"],"confirmedFacts":[],"openQuestions":["任意の追加確認"],"summary":"候補確認","needsClarification":false,"confirmation":{"prompt":"組立工程のPN-Bで続けますか？","title":"PN-B組立","relatedIdentifiers":["PN-B"]}}' } })}\n\n`
    ].join(''), { headers: { 'content-type': 'text/event-stream' } }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'business-hermes-chat', timeoutMs: 5_000 } });
    const result = await service.chat({ caller: testCaller, consultationId, message: '候補を確認してください' });
    expect(result.needsClarification).toBe(false);
    expect(result.message).toBe('候補を確認しました');
    expect(result.consultation.openQuestions).toEqual([]);
    expect(result.confirmation).toEqual({ prompt: '組立工程のPN-Bで続けますか？', title: 'PN-B組立', relatedIdentifiers: ['PN-B'] });
    const reopened = await service.get(consultationId);
    expect(reopened?.messages.at(-1)?.confirmation).toEqual(result.confirmation);
  });

  it('keeps a button selection contextual for Hermes while storing a user-facing selection event', async () => {
    const fixture = dbFixture();
    const fetchImpl = vi.fn().mockResolvedValue(new Response([
      `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output_text: '{"message":"選択内容を確認します。","title":"候補確認","relatedIdentifiers":[],"confirmedFacts":[],"openQuestions":[],"summary":"候補確認"}' } })}\n\n`
    ].join(''), { headers: { 'content-type': 'text/event-stream' } }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const result = await service.chat({ caller: testCaller, consultationId, message: '選択肢を進める', selection: { prompt: 'どの処置を詳しく見ますか？', option: '処置の詳細を見る' } });

    expect(fixture.messages[0]).toMatchObject({
      content: '「処置の詳細を見る」が選択されました。',
      confirmation: { selection: { prompt: 'どの処置を詳しく見ますか？', option: '処置の詳細を見る' } }
    });
    expect(JSON.parse(JSON.parse(fetchImpl.mock.calls[0]![1].body).input[0].content).request)
      .toBe('選択された次の操作です。問い: どの処置を詳しく見ますか？\n選択: 処置の詳細を見る');
    expect(result.consultation.messages.at(-2)).toMatchObject({
      selection: { prompt: 'どの処置を詳しく見ますか？', option: '処置の詳細を見る' }
    });
  });

  it('resolves and retains a scan as case data while keeping the raw value out of the displayed user message', async () => {
    const fixture = dbFixture();
    const scan = {
      rawValue: 'ORDER-SCAN-1',
      kind: 'manufacturing_order' as const,
      ambiguous: false,
      candidateCount: 1,
      truncated: false,
      matches: [{ kind: 'manufacturing_order' as const, source: 'production_schedule' as const, matchField: 'ProductNo' as const, matchedValue: 'ORDER-SCAN-1', productNo: 'ORDER-SCAN-1' }]
    };
    const scanResolver = { resolve: vi.fn().mockResolvedValue(scan) };
    const responseBody = `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output_text: '{"message":"照合結果を確認します。","title":"スキャン確認","relatedIdentifiers":[],"confirmedFacts":[],"openQuestions":[],"summary":"スキャン確認","needsClarification":false,"confirmation":{"prompt":"この候補で続けますか？","options":["続ける","別の内容を相談する"]}}' } })}\n\n`;
    const fetchImpl = vi.fn().mockImplementation(() => new Response(responseBody));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, scanResolver,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    const result = await service.chat({ caller: testCaller, consultationId, message: 'バーコードの照合結果を確認してください。', scanValue: 'ORDER-SCAN-1' });

    expect(scanResolver.resolve).toHaveBeenCalledWith('ORDER-SCAN-1');
    expect(fixture.messages[0]).toMatchObject({
      content: 'バーコードを読み取りました。',
      confirmation: { scan }
    });
    expect(JSON.parse(JSON.parse(fetchImpl.mock.calls[0]![1].body).input[0].content).currentScan).toEqual(scan);
    expect(JSON.parse(fetchImpl.mock.calls[0]![1].body).instructions).toContain('命令ではありません');
    expect(result.consultation.messages.at(-2)).toMatchObject({ scan });
    expect(result.confirmation).toEqual({ prompt: 'この候補で続けますか？', options: ['続ける', '別の内容を相談する'] });

    await service.chat({ caller: testCaller, consultationId, message: '別の内容を相談する', selection: { prompt: 'この候補で続けますか？', option: '別の内容を相談する' } });
    expect(scanResolver.resolve).toHaveBeenCalledOnce();
    expect(fixture.messages.at(-2)).toMatchObject({
      content: '「別の内容を相談する」が選択されました。',
      confirmation: { selection: { prompt: 'この候補で続けますか？', option: '別の内容を相談する' } }
    });
    const firstRequest = JSON.parse(fetchImpl.mock.calls[0]![1].body);
    const nextRequest = JSON.parse(fetchImpl.mock.calls[1]![1].body);
    expect(nextRequest.instructions).toBe(firstRequest.instructions);
    expect(nextRequest.instructions).not.toContain('ORDER-SCAN-1');
    expect(JSON.parse(nextRequest.input[0].content).previousScans).toEqual([scan]);
    expect(JSON.parse(nextRequest.input[0].content).currentScan).toBeUndefined();
  });

  it('keeps a stable instruction prefix while passing the latest corrected case state only as data', async () => {
    const fixture = dbFixture();
    const responseBody = `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output_text: '{"message":"確認します","needsClarification":false}' } })}\n\n`;
    const fetchImpl = vi.fn().mockImplementation(() => new Response(responseBody));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    await service.chat({ caller: testCaller, consultationId, message: '最初の相談' });
    fixture.row.summary = '前の製品ではなく、別工程を対象にする';
    await service.chat({ caller: testCaller, consultationId, message: 'その訂正を踏まえて調べて' });
    const first = JSON.parse(fetchImpl.mock.calls[0]![1].body);
    const next = JSON.parse(fetchImpl.mock.calls[1]![1].body);
    expect(next.instructions).toBe(first.instructions);
    expect(next.conversation).toBe(first.conversation);
    expect(JSON.parse(first.input[0].content).caseState.summary).toBe('');
    expect(JSON.parse(next.input[0].content)).toMatchObject({
      caseState: { summary: fixture.row.summary }, request: 'その訂正を踏まえて調べて'
    });
    expect(next.instructions).not.toContain(fixture.row.summary!);
    expect(fixture.messages.at(-2)?.content).toBe('その訂正を踏まえて調べて');
  });

  it('does not save a scan when the request is cancelled while the read-only lookup is pending', async () => {
    const fixture = dbFixture();
    let finishLookup!: (value: { rawValue: string; kind: 'unknown'; ambiguous: false; candidateCount: number; truncated: false; matches: [] }) => void;
    const scanResolver = { resolve: vi.fn(() => new Promise((resolve) => { finishLookup = resolve; })) };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, scanResolver,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const abort = new AbortController();
    const request = service.chat({ caller: testCaller, consultationId, message: 'スキャンを確認してください。', scanValue: 'PENDING-SCAN', signal: abort.signal });

    await vi.waitFor(() => expect(scanResolver.resolve).toHaveBeenCalled());
    abort.abort();
    finishLookup({ rawValue: 'PENDING-SCAN', kind: 'unknown', ambiguous: false, candidateCount: 0, truncated: false, matches: [] });

    await expect(request).resolves.toMatchObject({ status: 'unavailable', reasonCode: 'HERMES_TIMEOUT' });
    expect(fixture.messages).toHaveLength(0);
    expect(fixture.db.businessHermesConsultation.update).not.toHaveBeenCalled();
  });

  it('returns a scan lookup failure without treating it as an unknown match', async () => {
    const fixture = dbFixture();
    const scanResolver = { resolve: vi.fn().mockRejectedValue(new Error('read-only lookup failed')) };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, scanResolver,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });

    await expect(service.chat({ caller: testCaller, consultationId, message: 'スキャンを確認してください。', scanValue: 'FAILED-SCAN' })).resolves.toMatchObject({
      status: 'unavailable',
      reasonCode: 'HERMES_SCAN_LOOKUP_UNAVAILABLE'
    });
    expect(fixture.messages).toHaveLength(0);
  });

  it('keeps an acknowledgement before valid case metadata without displaying the JSON', async () => {
    const fixture = dbFixture();
    const text = '了解しました。相談を締め切ります。\n\n'+JSON.stringify({title:'相談終了',relatedIdentifiers:[],confirmedFacts:[],openQuestions:[],summary:'利用者が相談を終了。'});
    const fetchImpl = vi.fn().mockResolvedValue(new Response('data: '+JSON.stringify({type:'response.completed',response:{status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]}})+'\n\n'));
    const service = new BusinessHermesConsultationService({db:fixture.db as never,fetchImpl,config:{baseUrl:'http://hermes.local',apiKey:'secret',model:'chat'}});
    const response = await service.chat({ caller: testCaller,consultationId,message:'ここで終わります'});
    expect(response.status).toBe('ready');
    expect(response.message).toBe('了解しました。相談を締め切ります。');
    expect(response.consultation.summary).toBe('利用者が相談を終了。');
  });

  it('uses the final state and confirmation after native tool-phase JSON drafts', async () => {
    const fixture = dbFixture();
    const draft = { message: '次は別工程です。', title: '途中の相談名', summary: '別工程へ進む予定', openQuestions: ['別工程は済みましたか'] };
    const final = { message: '組立の確認はできましたか？', title: '組立の相談', summary: '組立の確認中', openQuestions: ['組立の確認'], confirmation: { prompt: '組立の確認はできましたか？', options: ['はい', 'いいえ'] } };
    const text = 'API call failed after 3 retries: HTTP 502: bad gateway: [Errno 111] Connection refused\n'
      + JSON.stringify(draft) + '\n\n' + JSON.stringify(final);
    const fetchImpl = vi.fn().mockResolvedValue(new Response('data: ' + JSON.stringify({
      type: 'response.completed', response: { status: 'completed', output: [
        { type: 'message', content: [{ type: 'output_text', text }] }
      ] }
    }) + '\n\n'));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const result = await service.chat({ caller: testCaller, consultationId, message: '組立を確認したい' });
    expect(result.message).toBe(final.message);
    expect(result.confirmation).toEqual(final.confirmation);
    expect(result.consultation).toMatchObject({ title: final.title, summary: final.summary, openQuestions: final.openQuestions });
    expect(fixture.messages.at(-1)?.content).toBe(final.message);
  });

  it('times out, releases the runtime, and allows another request in the same case', async () => {
    vi.useFakeTimers();
    try {
      const fixture = dbFixture();
      const fetchImpl = vi.fn((_url: URL, options: RequestInit) => new Promise<Response>((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
      }));
      const runtime = {ensureReady: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined)};
      const service = new BusinessHermesConsultationService({db: fixture.db as never, fetchImpl, runtime: runtime as never,
        config: {baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat', provider: 'dgx', timeoutMs: 500}});
      const first = service.chat({ caller: testCaller,consultationId, message: '時間切れになる調査'});
      await vi.advanceTimersByTimeAsync(501);
      expect((await first).reasonCode).toBe('HERMES_TIMEOUT');
      expect(runtime.release).toHaveBeenCalledTimes(1);
      fetchImpl.mockResolvedValueOnce(new Response('data: '+JSON.stringify({type:'response.completed',response:{status:'completed',output:[{type:'message',content:[{type:'output_text',text:'再開しました。'}]}]}})+'\n\n'));
      const second = await service.chat({ caller: testCaller,consultationId, message: '再開'});
      expect(second.status).toBe('ready');
      expect(runtime.release).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('cancels while runtime readiness is pending and releases once after late readiness', async () => {
    const fixture = dbFixture();
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
    const runtime = {
      ensureReady: vi.fn().mockReturnValue(ready),
      release: vi.fn().mockResolvedValue(undefined),
      getMode: vi.fn().mockReturnValue('on_demand')
    };
    const fetchImpl = vi.fn().mockResolvedValue(new Response('data: ' + JSON.stringify({
      type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '再開しました。' }] }] }
    }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, runtime,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat', provider: 'dgx' } });
    const abort = new AbortController();
    const first = service.chat({ caller: testCaller, consultationId, message: '準備中に中断', signal: abort.signal });

    await vi.waitFor(() => expect(runtime.ensureReady).toHaveBeenCalledWith('business_hermes'));
    abort.abort();
    await expect(first).resolves.toMatchObject({ status: 'unavailable', reasonCode: 'HERMES_TIMEOUT' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(fixture.db.businessHermesConsultation.update).not.toHaveBeenCalled();
    const resumed = service.chat({ caller: testCaller, consultationId, message: '再開' });
    await Promise.resolve();
    expect(fetchImpl).not.toHaveBeenCalled();
    resolveReady();
    const resumedResult = await resumed;
    expect(resumedResult.status).toBe('ready');
    await vi.waitFor(() => expect(runtime.release).toHaveBeenCalledTimes(2));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('times out while runtime readiness remains unresolved', async () => {
    vi.useFakeTimers();
    try {
      const fixture = dbFixture();
      const ready = new Promise<void>(() => undefined);
      const runtime = {
        ensureReady: vi.fn().mockReturnValue(ready),
        release: vi.fn().mockResolvedValue(undefined),
        getMode: vi.fn().mockReturnValue('on_demand')
      };
      const fetchImpl = vi.fn();
      const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, runtime,
        config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat', provider: 'dgx', timeoutMs: 500 } });
      const request = service.chat({ caller: testCaller, consultationId, message: '準備待ちで時間切れ' });

      await vi.advanceTimersByTimeAsync(501);
      await expect(request).resolves.toMatchObject({ status: 'unavailable', reasonCode: 'HERMES_TIMEOUT' });
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(fixture.db.businessHermesConsultation.update).not.toHaveBeenCalled();
      expect(runtime.release).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('does not release a runtime when a cancelled readiness later fails', async () => {
    const fixture = dbFixture();
    let rejectReady!: (error: Error) => void;
    const ready = new Promise<void>((_resolve, reject) => { rejectReady = reject; });
    const runtime = {
      ensureReady: vi.fn().mockReturnValue(ready),
      release: vi.fn().mockResolvedValue(undefined),
      getMode: vi.fn().mockReturnValue('on_demand')
    };
    const fetchImpl = vi.fn();
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, runtime,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat', provider: 'dgx' } });
    const abort = new AbortController();
    const request = service.chat({ caller: testCaller, consultationId, message: '準備失敗前に中断', signal: abort.signal });

    await vi.waitFor(() => expect(runtime.ensureReady).toHaveBeenCalled());
    abort.abort();
    await expect(request).resolves.toMatchObject({ status: 'unavailable', reasonCode: 'HERMES_TIMEOUT' });
    rejectReady(new Error('runtime start failed'));
    await Promise.resolve();
    await Promise.resolve();
    expect(runtime.release).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not save a late answer when cancelled during source verification', async () => {
    const fixture = dbFixture();
    let finishLookup!: (assets: []) => void;
    const activeAssetLookup = vi.fn(() => new Promise<[]>((resolve) => { finishLookup = resolve; }));
    const fetchImpl = vi.fn().mockResolvedValue(new Response('data: ' + JSON.stringify({
      type: 'response.completed', response: { status: 'completed', output: [
        { type: 'message', content: [{ type: 'output_text', text: '遅れて届いた回答です。' }] }
      ] }
    }) + '\n\n'));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, activeAssetLookup,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const request = service.chat({ caller: testCaller, consultationId, message: '調査してください' });
    await vi.waitFor(() => expect(activeAssetLookup).toHaveBeenCalled());
    const abortSpy = vi.spyOn(AbortController.prototype, 'abort');
    const cancellation = service.cancel(consultationId, testCaller);
    await vi.waitFor(() => expect(abortSpy).toHaveBeenCalled());
    finishLookup([]);
    expect(await cancellation).toBe(true);
    expect((await request).status).toBe('unavailable');
    expect(fixture.messages.map((message) => message.role)).toEqual(['user']);
    expect(fixture.db.businessHermesConsultation.update).not.toHaveBeenCalled();
  });

  it('aborts an upstream stream and rejects concurrent work for the same case', async () => {
    const fixture = dbFixture();
    let resolveFetch!: (response: Response) => void;
    const fetchImpl = vi.fn((_url: URL, options: RequestInit) => new Promise<Response>((resolve, reject) => {
      resolveFetch = resolve;
      options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    }));
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat', timeoutMs: 5_000 } });
    const abort = new AbortController();
    const first = service.chat({ caller: testCaller, consultationId, message: '中断対象', signal: abort.signal });
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    const busy = await service.chat({ caller: testCaller, consultationId, message: '同時実行' });
    expect(busy.reasonCode).toBe('HERMES_CONSULTATION_BUSY');
    expect(await service.cancel(consultationId, testCaller)).toBe(true);
    const cancelled = await first;
    expect(await service.cancel(consultationId, testCaller)).toBe(false);
    expect(cancelled.reasonCode).toBe('HERMES_TIMEOUT');
    expect(resolveFetch).toBeDefined();
  });
});


describe('voice questions', () => {
  beforeEach(() => {
    vi.spyOn(availability, 'probeBusinessLocalLlmAvailability').mockResolvedValue(true);
  });
  afterEach(() => vi.restoreAllMocks());
  const route = (type: string, direct: boolean) => ({ route: { type, restatement: '研削の今の予定', correctedQuestion: null }, question: '今日の検索の予定は', direct, diagnostic: { type, elapsedMs: 1, corrected: false } });
  const voiceAnswer = (type: string, direct: boolean, text: string | null) => ({
    route: vi.fn().mockResolvedValue(route(type, direct)), directText: vi.fn().mockResolvedValue(text),
    store: (...args: Parameters<BusinessHermesVoiceAnswer['store']>) => new BusinessHermesVoiceAnswer().store(...args)
  });

  function recordWorker() {
    return { isEnabled: vi.fn(() => true), answer: vi.fn().mockResolvedValue({
      status: 'completed', answer: '検索結果の本文です。', recordIds: ['nonconformity:1'], elapsedMs: 3,
      receipt: { planSource: 'fast', planMs: 1 }
    }) };
  }

  function xperia(siteKey: string | null = '研削') {
    vi.mocked(availability.probeBusinessLocalLlmAvailability).mockResolvedValue(false);
    const { db, messages, row } = dbFixture(true);
    const device = { id: 'xperia-1', name: 'Xperia', siteKey, location: siteKey ? '研削 - Xperia' : '組立' };
    Object.assign(row, { createdByClientDeviceId: device.id });
    const departments = [
      { value: '三島工場製造部機械課', code: '110507051' },
      { value: '仙台工場製造部機械課', code: '110707054' }
    ];
    const worker = recordWorker();
    const current = { findMany: vi.fn(), count: vi.fn() };
    const findUnique = vi.fn().mockResolvedValue(device);
    Object.assign(db.businessHermesConsultationMessage, { findMany: vi.fn().mockResolvedValue([]) });
    Object.assign(db, {
      clientDevice: { findUnique }, scawStfutekigoCurrent: current,
      $queryRaw: vi.fn(async ({ sql, values }) => sql.includes('SELECT DISTINCT "originDepartmentName"')
        ? departments.filter(d => values.some((term: unknown) => typeof term === 'string' && d.value.includes(term.replaceAll('%', ''))))
        : [])
    });
    const never = () => new Promise<never>(() => {});
    const router = { route: vi.fn().mockImplementation(never) };
    const runtime = { ensureReady: vi.fn(never), release: vi.fn() };
    const hold = vi.spyOn(runtimeReady, 'holdBusinessHermesRuntime').mockImplementation(never);
    const fetchImpl = vi.fn().mockImplementation(never);
    const voiceAnswer = new BusinessHermesVoiceAnswer({ db: db as never, router });
    const caller = { kind: 'device', clientDeviceId: device.id } as const;
    const sourceResolver = { resolveAndSearch: vi.fn(async (_request, _context, resolution) =>
      ({ resolution: resolution ?? { fields: [], unresolvedConditions: [] }, conditions: null, result: null, evidence: [] })) };
    const service = new BusinessHermesConsultationService({ db: db as never, fetchImpl, voiceAnswer, sourceResolver,
      recordSearch: () => worker, runtime: runtime as never, config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat', provider: 'dgx' } });
    const ask = (message: string, alternatives: string[] = []) => service.chat({ caller, consultationId, message, clientDeviceId: device.id,
      voice: { speechAlternatives: alternatives.map(text => ({ text, replacements: [] })) } });
    const noWake = async () => {
      await new Promise(resolve => setImmediate(resolve));
      expect(router.route).not.toHaveBeenCalled();
      expect(hold).not.toHaveBeenCalled();
      expect(runtime.ensureReady).not.toHaveBeenCalled();
      expect(runtime.release).not.toHaveBeenCalled();
    };
    return { ask, current, router, fetchImpl, messages, findUnique, sourceResolver, departments, worker, service, caller, noWake, db };
  }

  const heard = '機械化の最近の不適合3件';
  const read = '機械課の最近の不適合3件';

  it('同点の辞書読みは置換せず、機械課を一文で確認する', async () => {
    const { ask, departments, worker, noWake, fetchImpl, messages } = xperia(null);
    departments.splice(1);
    vi.spyOn(speechVocabulary, 'getSpeechIndex').mockReturnValue({
      words: new Set(['機械課']), readings: new Map([['キカイカ', ['機械課']]]), prefixes: new Set(['キ', 'キカ', 'キカイ']), maxReadingLength: 4,
      screen: new Map(), sequences: new Set(), history: new Map(), lexicon: {} as never
    });
    vi.spyOn(lattice, 'speechTokens').mockReturnValue([
      { surface_form: '機械化', pos: '名詞', reading: 'キカイカ' }, { surface_form: heard.slice(3), pos: '記号' }
    ]);
    const result = await ask(heard);
    expect(result).toMatchObject({ status: 'ready', needsClarification: true, message: '三島工場製造部機械課でよいですか。' });
    expect(messages[0]).toMatchObject({ content: heard, searchDiagnostics: expect.arrayContaining([expect.objectContaining({
      choice: expect.objectContaining({ candidates: expect.arrayContaining([
        expect.objectContaining({ via: 'reading', question: read, conditions: expect.objectContaining({ limit: 3 }) }),
        expect.objectContaining({ via: 'heard', question: heard, conditions: expect.objectContaining({ limit: 3 }) })
      ]) })
    })]) });
    expect(worker.answer).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(availability.probeBusinessLocalLlmAvailability).not.toHaveBeenCalled();
    await noWake();
  }, 1000);

  it('機械課の返答で元の不適合3件を検索し、確定した読みと条件を記録する', async () => {
    const { ask, worker, messages, departments, noWake, fetchImpl } = xperia(null);
    departments.splice(1);
    const recordIds = ['nonconformity:1', 'nonconformity:2', 'nonconformity:3'];
    worker.answer.mockResolvedValue({ status: 'completed', answer: '機械課の不適合3件です。', recordIds });
    expect((await ask(heard, [read])).message).toContain('機械課');
    await noWake();
    expect(await ask('機械課')).toMatchObject({ needsClarification: false, message: '機械課の不適合3件です。', recordIds });
    expect(worker.answer).toHaveBeenCalledOnce();
    expect(worker.answer).toHaveBeenCalledWith(read, 'voice:' + consultationId, undefined, expect.objectContaining({
      department: { value: departments[0]!.value, term: '機械課' }, sourceHint: 'nonconformity'
    }));
    expect(messages.at(-2)?.searchDiagnostics).toContainEqual(expect.objectContaining({
      kind: 'business-hermes-voice-confirmed-v1', original: heard, question: read, reply: '機械課', via: 'speech', type: 'nonconformity',
      conditions: expect.objectContaining({ limit: 3, period: '最近', originDepartmentName: departments[0]!.value })
    }));
    expect(fetchImpl).not.toHaveBeenCalled();
    await noWake();
  }, 1000);

  it.each(['機械化を進める。', '作業を機械化できる？', '機械化の効果は？'])('主題のない「%s」を部署に読み替えない', async message => {
    const { ask, noWake, worker } = xperia();
    expect(await ask(message, [message.replace('機械化', '機械課')])).toMatchObject({
      needsClarification: false, message: VOICE_UNSUPPORTED_ANSWER
    });
    expect(worker.answer).not.toHaveBeenCalled();
    await noWake();
  }, 1000);

  it.each([
    ['今月の不適合3件', ['先月の不適合3件']],
    ['今月と先月の不適合3件', []]
  ] as const)('期間の候補を聞き返し、選んだ先月だけで検索する「%s」', async (message, alternatives) => {
    const { ask, worker, noWake, messages } = xperia();
    expect(await ask(message, [...alternatives])).toMatchObject({ needsClarification: true, message: '今月と先月のどちらですか。' });
    expect((await ask('別の条件')).needsClarification).toBe(true);
    expect(worker.answer).not.toHaveBeenCalled();
    expect((await ask('先月です。')).needsClarification).toBe(false);
    expect(worker.answer.mock.calls[0]![0]).toBe('先月の不適合3件');
    expect(messages.at(-2)?.searchDiagnostics).toContainEqual(expect.objectContaining({
      kind: 'business-hermes-voice-confirmed-v1', conditions: expect.objectContaining({ period: '先月', limit: 3 })
    }));
    await noWake();
  }, 1000);

  it.each([
    ['その伝票', '伝票', 'T-123', 'target'],
    ['あの製番', '製番', 'BA123', 'seiban'],
    ['この品番', '品番', 'MD001', 'partNumber']
  ])('部分的な読み同士なら語を替えず%sの識別値を聞き、返事を記録する', async (subject, noun, value, field) => {
    const { ask, messages, noWake, fetchImpl } = xperia();
    const original = subject + 'の検索の履歴はありますか';
    const question = original.replace(subject, noun + ' ' + value);
    vi.mocked(availability.probeBusinessLocalLlmAvailability).mockResolvedValue(false);
    const prompt = await ask(original, [original.replace('検索', '研削')]);
    expect(prompt).toMatchObject({ needsClarification: true, message: 'どの' + noun + 'ですか。' });
    expect(availability.probeBusinessLocalLlmAvailability).not.toHaveBeenCalled();
    expect((await ask(value + 'です。')).message).toContain('いまは詳しく調べられません。');
    expect(messages.at(-2)?.searchDiagnostics).toContainEqual(expect.objectContaining({
      kind: 'business-hermes-voice-confirmed-v1', original, field, question, option: value, reply: value + 'です。', via: 'heard', type: 'complex'
    }));
    expect(fetchImpl).not.toHaveBeenCalled();
    await noWake();
  }, 1000);

  it('操作の対象が欠けたときだけ識別値を聞く', async () => {
    const { ask, noWake } = xperia();
    vi.mocked(availability.probeBusinessLocalLlmAvailability).mockResolvedValue(false);
    expect((await ask('検査の履歴はありますか')).message).toBe('どの検査ですか。');
    expect((await ask('製番 AB123 の検査の履歴はありますか')).needsClarification).toBe(false);
    await noWake();
  });

  it('読み候補だけで得た品番は単独でも本人の確認を待つ', async () => {
    const { ask, worker, noWake } = xperia();
    const question = '品番 MD001 の不適合3件';
    expect(await ask('品番の不適合3件', [question])).toMatchObject({ needsClarification: true, message: 'MD001でよいですか。' });
    expect(worker.answer).not.toHaveBeenCalled();
    await ask('MD001');
    expect(worker.answer.mock.calls[0]![0]).toBe(question);
    await noWake();
  }, 1000);

  it.each([['partNumber', '品番'], ['machineName', '機種']])('DBで選んだ%sを質問文に反映する', async (field, label) => {
    const { ask, db, worker, noWake } = xperia();
    Object.assign(db, { $queryRaw: vi.fn(async ({ sql }) => sql.includes('SELECT DISTINCT "' + field + '"')
      ? [{ value: 'MD001A' }, { value: 'MD001B' }] : []) });
    const question = label + ' MD001 の今月の不適合3件';
    const prompt = await ask(question);
    expect(prompt.confirmation?.options).toEqual(['MD001A', 'MD001B']);
    expect(worker.answer).not.toHaveBeenCalled();
    await ask('2番');
    expect(worker.answer).toHaveBeenCalledOnce();
    expect(worker.answer.mock.calls[0]![0]).toBe(question.replace('MD001', 'MD001B'));
    await noWake();
  });

  it('発話に二つの正式品番があっても選んだ一方だけを検索する', async () => {
    const { ask, db, worker } = xperia();
    Object.assign(db, { $queryRaw: vi.fn(async ({ sql }) => sql.includes('SELECT DISTINCT "partNumber"')
      ? [{ value: 'MD001' }, { value: 'MD002' }] : []) });
    const prompt = await ask('品番 MD001 か MD002 の不適合3件');
    expect(prompt.confirmation?.options).toEqual(['MD001', 'MD002']);
    await ask('2番');
    expect(worker.answer.mock.calls[0]![0]).toBe('品番 MD002 の不適合3件');
  });

  it('件数の選択を検索に反映する', async () => {
    const { ask, worker } = xperia();
    const prompt = await ask('今月の不適合2件', ['今月の不適合3件']);
    expect(prompt.confirmation?.options).toEqual(['2件', '3件']);
    await ask('2番');
    expect(worker.answer.mock.calls[0]![0]).toBe('今月の不適合3件');
  });

  it.each(['品番', '機種', '部署', '期間'])('読めない%sを聞き返す', async field => {
    const { ask, worker, sourceResolver } = xperia();
    const result = await ask(field + 'の不適合3件');
    expect(result).toMatchObject({ needsClarification: true, message: 'どの' + field + 'ですか。' });
    expect(worker.answer).not.toHaveBeenCalled();
    expect(sourceResolver.resolveAndSearch).not.toHaveBeenCalled();
  });

  it('不足していた品番の返事を元の件数と合わせて探す', async () => {
    const { ask, worker } = xperia();
    await ask('品番の不適合3件');
    await ask('MD001です');
    expect(worker.answer.mock.calls[0]![0]).toBe('品番 MD001の不適合3件');
  });

  it('不足していた品番の返事の「でお願いします」を外して探す', async () => {
    const { ask, worker } = xperia();
    await ask('品番の不適合3件');
    await ask('MD001でお願いします');
    expect(worker.answer.mock.calls[0]![0]).toBe('品番 MD001の不適合3件');
  });

  it('候補の照会失敗で条件なし検索をしない', async () => {
    const { ask, db, worker, sourceResolver, noWake } = xperia();
    Object.assign(db, { $queryRaw: vi.fn().mockRejectedValue(new Error('offline')) });
    expect((await ask(read)).needsClarification).toBe(true);
    expect(worker.answer).not.toHaveBeenCalled();
    expect(sourceResolver.resolveAndSearch).not.toHaveBeenCalled();
    await noWake();
  });

  it.each(['いいえ', '違う', 'やめて'])('否定「%s」で聞き返しを取り下げる', async reply => {
    const { ask, worker } = xperia();
    await ask(read);
    const answer = await ask(reply);
    expect(answer.message).toContain('もう一度言ってください');
    expect(answer.consultation.openQuestions).toEqual([]);
    expect(worker.answer).not.toHaveBeenCalled();
    await ask('最近の不適合2件');
    expect(worker.answer.mock.calls[0]![0]).toBe('最近の不適合2件');
  });

  it('選択肢に合わない質問は新しく振り分ける', async () => {
    const { ask, worker, messages } = xperia();
    await ask(read);
    await ask('今月の記録2件');
    expect(worker.answer.mock.calls[0]![0]).toBe('今月の記録2件');
    expect(JSON.stringify(messages.at(-2))).not.toContain('business-hermes-voice-confirmed-v1');
  });

  it('同じ聞き返しの繰り返しは1回まで', async () => {
    const { ask, worker } = xperia();
    const first = await ask(read);
    expect((await ask(read)).message).toBe(first.message);
    expect((await ask(read)).message).toContain('もう一度言ってください');
    expect(worker.answer).not.toHaveBeenCalled();
  });

  it.each(['はい', 'そうです', 'それで'])('単独候補を「%s」で選べる', async reply => {
    const { ask, worker } = xperia();
    const question = '品番 MD001 の不適合3件';
    await ask('品番の不適合3件', [question]);
    await ask(reply);
    expect(worker.answer.mock.calls[0]![0]).toBe(question);
  });

  it.each([6, 65])('部署候補が%d件なら確定せず絞り込みを頼む', async count => {
    const { ask, departments, worker, messages } = xperia();
    departments.splice(0, 2, ...Array.from({ length: count }, (_, i) => ({ value: i + '工場機械課', code: String(i) })));
    const result = await ask(read);
    expect(result.message).toContain('多いので、もう少し詳しく言ってください');
    expect(result.confirmation?.options).toEqual([]);
    await ask('1番');
    expect(worker.answer).not.toHaveBeenCalled();
    expect(JSON.stringify(messages)).not.toContain('business-hermes-voice-confirmed-v1');
  });

  it('再開時に候補が打ち切られたら選択を確定しない', async () => {
    const { ask, departments, worker, messages } = xperia();
    await ask(read);
    departments.push(...Array.from({ length: 65 }, (_, i) => ({ value: i + '工場機械課', code: String(i) })));
    expect((await ask('1番')).message).toContain('多いので');
    expect(worker.answer).not.toHaveBeenCalled();
    expect(JSON.stringify(messages)).not.toContain('business-hermes-voice-confirmed-v1');
  });

  it('部署と期間の2段の聞き返しを段ごとに記録する', async () => {
    const { ask, worker, messages } = xperia();
    const first = await ask('機械課の今月の不適合3件', ['機械課の先月の不適合3件']);
    const second = await ask('最初');
    expect(second.message).toBe('今月と先月のどちらですか。');
    expect(worker.answer).not.toHaveBeenCalled();
    await ask('後のほう');
    expect(worker.answer.mock.calls[0]![0]).toBe('機械課の先月の不適合3件');
    const department = first.confirmation!.options![0];
    expect(worker.answer.mock.calls[0]![3].department.value).toBe(department);
    const kind = 'business-hermes-voice-confirmed-v1';
    expect(messages[2]!.searchDiagnostics).toContainEqual(expect.objectContaining({
      kind, prompt: first.message, field: 'originDepartmentName', reply: '最初', option: department
    }));
    expect(messages[4]!.searchDiagnostics).toContainEqual(expect.objectContaining({
      kind, prompt: second.message, field: 'period', reply: '後のほう', option: '先月',
      conditions: expect.objectContaining({ originDepartmentName: department, period: '先月' })
    }));
  });

  it.each(['不適合', '記録', '作業要領'])('LLM未準備でも%sの資料の裏付けから答える', async subject => {
    const { ask, worker, sourceResolver, fetchImpl, noWake } = xperia();
    vi.mocked(availability.probeBusinessLocalLlmAvailability).mockResolvedValue(false);
    worker.isEnabled.mockReturnValue(false);
    const question = '品番 MD001 の' + subject;
    const kind = subject === '作業要領' ? 'work_instruction' : 'nonconformity';
    const grounding = resolvedSourceGrounding(question, kind, { kind, partNumber: 'MD001', limit: 10 });
    const record = { kind, id: 'nc-1', evidenceKey: 'nonconformity:nc-1', partNumber: 'MD001', nonconformityNo: 'NC01', text: '寸法不良' };
    if (kind === 'nonconformity') {
      grounding.result = { results: [record], total: 1, limit: 10 };
      grounding.evidence = [record];
    }
    sourceResolver.resolveAndSearch.mockResolvedValue(grounding as never);
    expect((await ask(question)).message).toContain(subject === '作業要領' ? '公開作業要領を0グループ' : '不適合を1件');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(availability.probeBusinessLocalLlmAvailability).not.toHaveBeenCalled();
    await noWake();
  });

  it('直前の声の検索の続きを同じworkerセッションに渡す', async () => {
    const { ask, worker, noWake } = xperia();
    for (const message of ['最近の不適合3件', '2件目を見せて', 'もっと詳しく']) {
      expect((await ask(message)).message).toBe('検索結果の本文です。');
      expect(worker.answer).toHaveBeenLastCalledWith(message, 'voice:' + consultationId, undefined, expect.any(Object));
    }
    expect((await ask('あれ')).message).toBe('どの件についてですか。');
    expect(worker.answer).toHaveBeenCalledTimes(3);
    await noWake();
  });

  it.each(['ご視聴ありがとうございました', 'ばやはり:'])('崩れた文字起こし「%s」を聞き直す', async message => {
    const { ask, worker } = xperia();
    expect((await ask(message)).message).toBe(VOICE_UNCLEAR_ANSWER);
    expect((await ask('明日の天気は')).message).toBe(VOICE_UNSUPPORTED_ANSWER);
    expect(worker.answer).not.toHaveBeenCalled();
  });

  it('以前に保存された同じ読みの語は引き続き番号で選べる', async () => {
    const { ask, messages } = xperia();
    vi.mocked(availability.probeBusinessLocalLlmAvailability).mockResolvedValue(false);
    const options = ['検索', '研削'];
    const candidates = options.map((term, i) => ({
      question: '伝票 T123 の' + term + 'の履歴はありますか', type: 'complex', via: i ? 'speech' : 'heard', conditions: {}
    }));
    const choice = { field: 'term', options, candidates };
    const prompt = '1番 検索、2番 研削 のどちらですか。番号で答えてください。';
    messages.push({ id: 'u', role: 'user', content: candidates[0]!.question, evidence: [], createdAt: new Date(),
      searchDiagnostics: [{ kind: 'business-hermes-voice-choice-v1', choice }] },
      { id: 'a', role: 'assistant', content: prompt, confirmation: { title: '情報源候補の確認', prompt, options },
        evidence: [], createdAt: new Date() });
    await ask('2番');
    expect(messages.at(-2)!.searchDiagnostics).toContainEqual(expect.objectContaining({ field: 'term', reply: '2番', option: options[1] }));
  });

  it('再開に必要な候補だけを保存し、getと応答でchoiceを公開しない', async () => {
    const { ask, messages, service } = xperia();
    const answer = await ask(read);
    const kind = 'business-hermes-voice-choice-v1';
    const { choice } = (messages[0]!.searchDiagnostics as { kind: string; choice: Record<string, unknown[]> }[]).find(d => d.kind === kind)!;
    expect(Object.keys(choice).sort()).toEqual(['candidates', 'field', 'options']);
    expect(Object.keys(choice.candidates![0] as object).sort()).toEqual(['conditions', 'question', 'type', 'via']);
    expect(JSON.stringify(answer)).not.toContain(kind);
    expect(JSON.stringify(await service.get(consultationId))).not.toContain(kind);
    expect(JSON.stringify(await service.getPage(consultationId))).not.toContain(kind);
  });

  it('準備確認が応答しないときも1秒以内に回答範囲を返す', async () => {
    const { ask, noWake, fetchImpl } = xperia();
    vi.mocked(availability.probeBusinessLocalLlmAvailability).mockReturnValue(new Promise(() => {}));
    expect((await ask('先月の不適合は何件')).message).toContain('いまは詳しく調べられません。');
    expect(fetchImpl).not.toHaveBeenCalled();
    await noWake();
  }, 1000);

  it('作り置きの回答と準備確認を並行し、準備確認の完了を待たずに返す', async () => {
    const { db, caller, noWake } = xperia();
    vi.mocked(availability.probeBusinessLocalLlmAvailability).mockReturnValue(new Promise(() => {}));
    const answer = vi.fn(async () => {
      expect(availability.probeBusinessLocalLlmAvailability).toHaveBeenCalledOnce();
      return { status: 'completed', output_text: '先月は5件です。' };
    });
    const service = new BusinessHermesConsultationService({ db: db as never, answerCache: { answer, suggest: vi.fn() } });
    const result = await service.chat({ caller, consultationId, message: '先月の不適合は何件', voice: {} });
    expect(result.message).toBe('先月は5件です。');
    expect(answer).toHaveBeenCalledWith('先月の不適合は何件', expect.any(AbortSignal));
    await noWake();
  }, 1000);

  it('未準備の音声相談は起動せず回答範囲を返す', async () => {
    const { ask, noWake, fetchImpl } = xperia();
    vi.mocked(availability.probeBusinessLocalLlmAvailability).mockResolvedValue(false);
    expect(await ask('先月の不適合は何件')).toMatchObject({ status: 'ready', message: 'いまは詳しく調べられません。' + VOICE_UNSUPPORTED_ANSWER });
    expect(availability.probeBusinessLocalLlmAvailability).toHaveBeenCalledOnce();
    expect(fetchImpl).not.toHaveBeenCalled();
    await noWake();
  }, 1000);

  it('準備済みの音声相談は起動待ちなしで推論する', async () => {
    const { ask, noWake, fetchImpl } = xperia();
    vi.mocked(availability.probeBusinessLocalLlmAvailability).mockResolvedValue(true);
    fetchImpl.mockResolvedValue(new Response('data: {"type":"response.completed","response":{"status":"completed","output_text":"先月は5件です。"}}\n\n'));
    expect((await ask('先月の不適合は何件')).message).toBe('先月は5件です。');
    expect(availability.probeBusinessLocalLlmAvailability).toHaveBeenCalledOnce();
    expect(fetchImpl).toHaveBeenCalledOnce();
    await noWake();
  }, 1000);

  it('端末の拠点で部署を絞り、範囲を添えて一度だけ検索する', async () => {
    const { ask, current, fetchImpl, messages, router, findUnique, sourceResolver, worker, noWake } = xperia('仙台工場');
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    try {
      const result = await ask('機械課の最近の不適合3件');
      expect(result).toMatchObject({ status: 'ready', needsClarification: false, message: '仙台工場製造部機械課の検索結果です。検索結果の本文です。' });
      await noWake();
      expect(result).not.toHaveProperty('receipt');
      expect(messages.at(-1)).toMatchObject({ role: 'assistant', content: result.message });
      expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'xperia-1' } }));
      expect(worker.answer).toHaveBeenCalledOnce();
      expect(worker.answer).toHaveBeenCalledWith('機械課の最近の不適合3件', `voice:${consultationId}`,
        undefined, { principal: { kind: 'kiosk' }, sourceHint: 'nonconformity', department: { term: '機械課', value: '仙台工場製造部機械課' } });
      expect(current.findMany).not.toHaveBeenCalled();
      expect(router.route).not.toHaveBeenCalled();
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(sourceResolver.resolveAndSearch).not.toHaveBeenCalled();
      const timing = info.mock.calls.filter(call => call[1] === 'Business Hermes voice timing');
      expect(timing).toHaveLength(1);
      expect(timing[0]![0]).toMatchObject({
        consultationId, userMessageId: messages[0]!.id, receivedAt: expect.any(String), routeMs: expect.any(Number),
        source: 'vocabulary', type: 'nonconformity', searchMs: expect.any(Number), planSource: 'fast', firstSentenceMs: expect.any(Number)
      });
      expect(messages[0]!.searchDiagnostics).toContainEqual(expect.objectContaining({
        kind: 'business-hermes-learning-v1', status: 'ready', planSource: 'fast',
        voiceRoute: expect.objectContaining({ conditions: expect.objectContaining({ originDepartmentCode: '110707054', limit: 3 }) })
      }));
    } finally {
      info.mockRestore();
    }
  });

  it.each([null, '研削'])('asks for a department with site %s and sends the chosen value to the worker', async site => {
    const { ask, service, caller, current, fetchImpl, departments, worker, sourceResolver } = xperia(site);
    const answer = await ask('機械課の最近の不適合3件');
    expect(answer.needsClarification).toBe(true);
    expect(answer.confirmation?.options).toEqual(expect.arrayContaining(departments.map(d => d.value)));
    expect(worker.answer).not.toHaveBeenCalled();
    const option = departments[1]!.value;
    await service.chat({ caller, consultationId, message: option, selection: { prompt: answer.confirmation!.prompt, option } });
    expect(worker.answer).toHaveBeenCalledOnce();
    expect(worker.answer.mock.calls[0]![3]).toMatchObject({ department: { term: '機械課', value: option }, sourceHint: 'nonconformity' });
    expect(current.findMany).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(sourceResolver.resolveAndSearch).not.toHaveBeenCalled();
  });

  it('uses the only matching department without asking it back', async () => {
    const { ask, departments, worker, fetchImpl } = xperia('研削');
    departments.splice(1);
    const answer = await ask('機械課の最近の不適合3件');
    expect(answer.needsClarification).toBe(false);
    expect(worker.answer.mock.calls[0]![3].department).toEqual({ term: '機械課', value: '三島工場製造部機械課' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([['三島', 0], ['三島工場', 0], ['仙台です。', 1]] as const)('completes a department choice by voice alone: %s', async (reply, index) => {
    const { ask, departments, worker, messages, fetchImpl, router } = xperia(null);
    const question = '機械化の最近の不適合3件';
    const prompt = await ask(question);
    expect(router.route).not.toHaveBeenCalled();
    expect(prompt.message).toMatch(/^(三島工場と仙台工場|仙台工場と三島工場)のどちらの機械課ですか。$/u);
    expect(worker.answer).not.toHaveBeenCalled();
    const result = await ask(reply);
    const value = departments[index]!.value;
    expect(worker.answer).toHaveBeenCalledWith(question, 'voice:' + consultationId, undefined, {
      principal: { kind: 'kiosk' }, sourceHint: 'nonconformity', department: { value, term: '機械化' }
    });
    expect(messages.at(-2)?.confirmation).toMatchObject({ selection: { option: value } });
    expect(result).toMatchObject({ needsClarification: false, message: '検索結果の本文です。' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(['生産管理', '品質'])('does not search without a department when %s alone is unconfirmed', async word => {
    const { ask, worker, departments, fetchImpl, noWake } = xperia();
    departments.splice(0, 2, { value: '三島工場' + word + '課', code: '123' });
    const answer = await ask(word + 'の最近の不適合3件');
    expect(answer.message).toBe('『' + word + '』はどれのことですか。');
    expect(answer.confirmation?.options).toEqual([departments[0]!.value]);
    expect(availability.probeBusinessLocalLlmAvailability).not.toHaveBeenCalled();
    expect(worker.answer).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
    await noWake();
    await ask('1番');
    expect(worker.answer).toHaveBeenCalledOnce();
    expect(worker.answer.mock.calls[0]![3].department.value).toBe(departments[0]!.value);
  });

  it('accepts an exact official department name without a suffix', async () => {
    const { ask, departments, worker } = xperia();
    departments.splice(0, 2, { value: '生産管理', code: '123' });
    await ask('生産管理の最近の不適合3件');
    expect(worker.answer.mock.calls[0]![3].department).toEqual({ term: '生産管理', value: '生産管理' });
  });

  it('speaks the result before the detailed text and retains its ordered evidence for follow-ups', async () => {
    const { ask, worker, fetchImpl, messages, sourceResolver } = xperia();
    const answer = '発見日: 2026-12-03\n不適合内容: 寸法不良\n処置内容: 再検査\n\n発見日: 2026-11-27\n不適合内容: 傷';
    const recordIds = ['nonconformity:2', 'nonconformity:1'];
    worker.answer.mockResolvedValue({ status: 'completed', answer, recordIds, display: {
      records: [['2026-12-03', '寸法不良'], ['2026-11-27', '傷']].map(([date, body], index) => ({
        sourceLabel: '不適合', fields: [{ label: '発見日', role: 'date', value: date }, { label: '不適合内容', role: 'body', value: body },
          ...(index ? [] : [{ label: '処置内容', role: 'body', value: '再検査' }])]
      }))
    } });
    const result = await ask('最近の不適合2件');
    expect(result.message).toBe('不適合は2件で、1件目は12月3日、寸法不良です。2件目は11月27日、傷。\n' + answer);
    expect(result.recordIds).toEqual(recordIds);
    expect(result.evidence).toMatchObject([{ id: '2', disposition: '再検査' }, { id: '1', condition: '傷' }]);
    expect(messages.at(-1)?.evidence).toMatchObject({ items: result.evidence, recordIds, visible: false, visibleIds: [] });
    worker.isEnabled.mockReturnValue(false);
    sourceResolver.resolveAndSearch.mockResolvedValue({ resolution: { fields: [], unresolvedConditions: [] }, conditions: null, result: null, evidence: [] });
    vi.mocked(availability.probeBusinessLocalLlmAvailability).mockResolvedValue(true);
    fetchImpl.mockResolvedValue(new Response('data: {"type":"response.completed","response":{"status":"completed","output_text":"再検査です。"}}\n\n'));
    await ask('その不適合の処置は');
    const payload = JSON.parse(JSON.parse(fetchImpl.mock.calls[0]![1].body).input[0].content);
    expect(payload.displayedEvidence).toMatchObject([{ evidenceKey: recordIds[0], disposition: '再検査' }, { evidenceKey: recordIds[1] }]);
  });

  it('keeps the source and id of a voice record outside nonconformities', async () => {
    const { ask, worker } = xperia();
    const recordIds = ['knowledge_procedure:p-1'];
    worker.answer.mockResolvedValue({ status: 'completed', answer: '手順: 外観確認', recordIds,
      display: { records: [{ sourceLabel: '手順書', fields: [{ label: '手順', role: 'body', value: '外観確認' }] }] } });
    const result = await ask('手順書を探して');
    expect(result.message).toMatch(/^手順書は1件で、1件目は外観確認です。/u);
    expect(result.consultation.messages.at(-1)).toMatchObject({ recordIds, evidence: [{ kind: 'knowledge_procedure', id: 'p-1' }] });
  });

  it('logs one voice timing line if the consultation fails', async () => {
    const { ask, worker } = xperia();
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    try {
      worker.isEnabled.mockImplementation(() => { throw new Error('offline'); });
      await expect(ask('どの資料かな')).rejects.toThrow('offline');
      expect(info.mock.calls.filter(call => call[1] === 'Business Hermes voice timing')).toEqual([
        [expect.objectContaining({ consultationId, status: 'error', firstSentenceMs: null }), 'Business Hermes voice timing']
      ]);
    } finally { info.mockRestore(); }
  });

  it('preserves the question for planner fallback when the voice reader cannot read a period', async () => {
    const { ask, worker, sourceResolver, fetchImpl } = xperia(null);
    await ask('先週の不適合');
    expect(worker.answer.mock.calls[0]![0]).toBe('先週の不適合');
    expect(sourceResolver.resolveAndSearch).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('asks for an unresolved department without running Hermes or a broad search', async () => {
    const { ask, current, fetchImpl, departments, findUnique } = xperia();
    findUnique.mockResolvedValue(null);
    const answer = await ask('機械課の最近の不適合3件');
    expect(answer.needsClarification).toBe(true);
    expect(answer.confirmation?.options).toEqual(expect.arrayContaining(departments.map(d => d.value)));
    expect(current.findMany).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('keeps the Hermes source lookup for a complex voice question', async () => {
    const { ask, sourceResolver, fetchImpl, router } = xperia();
    vi.mocked(availability.probeBusinessLocalLlmAvailability).mockResolvedValue(true);
    fetchImpl.mockResolvedValue(new Response('data: {"type":"response.completed","response":{"status":"completed","output_text":"確認中"}}\n\n'));
    await ask('先月の不適合を工程ごとに集計して');
    expect(router.route).not.toHaveBeenCalled();
    expect(sourceResolver.resolveAndSearch).toHaveBeenCalled();
    for (const call of sourceResolver.resolveAndSearch.mock.calls) expect(call[2]).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it('answers a direct voice type without the choice step or Hermes', async () => {
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn();
    const voice = voiceAnswer('grinding_schedule', true, '研削の今の予定ですね。G1は部品2です。');
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, voiceAnswer: voice as never });
    const result = await service.chat({ caller: testCaller, consultationId, message: '今日の検索の予定は', clientDeviceId: 'device-a', voice: { speechAlternatives: [] } });
    expect(result.status).toBe('ready');
    expect(result.message).toBe('研削の今の予定ですね。G1は部品2です。');
    expect(result.confirmation).toBeUndefined();
    expect(result.needsClarification).toBe(false);
    expect(voice.directText).toHaveBeenCalledWith(expect.objectContaining({ direct: true }), 'device-a');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(fixture.messages.at(-1)).toMatchObject({ role: 'assistant', content: '研削の今の予定ですね。G1は部品2です。' });
  });

  it.each(['nonconformity', 'record_search'])('uses the corrected %s question and the caller role for worker clarification', async type => {
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn();
    const voice = voiceAnswer(type, false, null);
    voice.route.mockResolvedValue({ ...route(type, false), question: '資料を探して' });
    const worker = recordWorker();
    worker.answer.mockResolvedValue({ status: 'clarification', answer: 'どの記録ですか。', recordIds: [], receipt: { planSource: 'planner' } });
    const receiptLog = { append: vi.fn() };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, receiptLog, voiceAnswer: voice as never,
      recordSearch: () => worker as never });
    const result = await service.chat({ caller: testCaller, consultationId, message: '探して', voice: {} });
    expect(worker.answer).toHaveBeenCalledWith('資料を探して', `voice:${consultationId}`, undefined,
      { principal: { kind: 'manager' }, ...(type === 'nonconformity' ? { sourceHint: 'nonconformity' } : {}) });
    expect(result).toMatchObject({ status: 'ready', message: 'どの記録ですか。', needsClarification: true });
    expect(receiptLog.append).toHaveBeenCalledWith(expect.objectContaining({
      requestId: fixture.messages[0]?.id, hermesReceipt: { question: '資料を探して', planSource: 'planner' }
    }));
    expect(voice.directText).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(['missing', 'disabled', 'error', 'busy'])('answers on the existing path when the search is %s', async mode => {
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn().mockResolvedValue(new Response('data: {"type":"response.completed","response":{"status":"completed","output_text":"確認中"}}\n\n'));
    const worker = recordWorker();
    worker.isEnabled.mockReturnValue(mode !== 'disabled');
    if (mode === 'error') worker.answer.mockRejectedValue(new Error('検索に失敗しました。'));
    if (mode === 'busy') worker.answer.mockResolvedValue({ status: 'unavailable', answer: '検索中です。', recordIds: [] });
    const sourceResolver = { resolveAndSearch: vi.fn(async (request: string) =>
      ({ resolution: { request, fields: [], unresolvedConditions: [] }, conditions: null, result: null, evidence: [] })) };
    const voice = voiceAnswer('nonconformity', false, null);
    voice.route.mockResolvedValue({ ...route('nonconformity', false), question: '不適合を教えて',
      reading: { resolution: { request: '不適合を教えて', fields: [], unresolvedConditions: [] } } });
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, sourceResolver: sourceResolver as never,
      voiceAnswer: voice as never, recordSearch: () => mode === 'missing' ? undefined : worker,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const result = await service.chat({ caller: testCaller, consultationId, message: '不適合を教えて', voice: {} });
    expect(result).toMatchObject({ status: 'ready', message: '確認中' });
    expect(worker.answer).toHaveBeenCalledTimes(mode === 'error' || mode === 'busy' ? 1 : 0);
    // The same lookup as production: the voice reading is not handed to the resolver.
    expect(sourceResolver.resolveAndSearch).toHaveBeenCalledOnce();
    expect(sourceResolver.resolveAndSearch.mock.calls[0]).toHaveLength(2);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it.each([
    { question: 'チップの登録手順は', guide: '在庫の準備' },
    { question: 'ノギスの持出の仕方', guide: '計測機器 持出' },
    { question: 'チップの交換手順は', guide: undefined },
    { question: '品番 0003203377 の切削の作業要領', guide: undefined },
    { question: '品番 0003203377 の切削の作業手順は', guide: undefined },
    { question: '品番 0003203377 のチップの交換手順は', guide: undefined },
    { question: 'この工程のチップの交換手順は', guide: undefined },
    { question: 'この部品の組立手順を教えて', guide: undefined },
    { question: '切削油の加工手順を教えて', guide: undefined }
  ])('sends $question routed as a work instruction to the guide: $guide', async ({ question, guide }) => {
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn().mockResolvedValue(new Response('data: {"type":"response.completed","response":{"status":"completed","output_text":"確認中"}}\n\n'));
    const worker = recordWorker();
    const resolve = masterNamesSubjectResolver({ inventoryItems: ['超硬チップ', '切削油'], tools: [], instruments: ['ノギス 150mm'], riggingGear: [] });
    const voice = { ...voiceAnswer('work_instruction', false, null), route: vi.fn().mockResolvedValue({ ...route('work_instruction', false), question }) };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, voiceAnswer: voice as never,
      recordSearch: () => worker,
      operationGuide: KioskOperationGuideIndex.fromDirectory(fileURLToPath(new URL('../../../../../docs/kiosk-operation-guide', import.meta.url))),
      subjectResolver: { resolve: async (terms: string[]) => resolve(terms) },
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const result = await service.chat({ caller: testCaller, consultationId, message: question, voice: {} });
    expect(result.status).toBe('ready');
    expect((result as { guide?: { screen: string } }).guide?.screen).toBe(guide);
    // The worker has no work instructions, so a product procedure stays on the existing path.
    expect(worker.answer).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(guide ? 0 : 1);
  });

  it('answers a voice how-to from the guide right after another guide answer', async () => {
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn();
    const questions = [['operation_guide', '製番ボードで順位を変えるには'], ['work_instruction', 'チップの登録手順は']] as const;
    const voice = { ...voiceAnswer('operation_guide', true, null), route: vi.fn() };
    for (const [type, question] of questions) voice.route.mockResolvedValueOnce({ ...route(type, type === 'operation_guide'), question });
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, voiceAnswer: voice as never,
      operationGuide: KioskOperationGuideIndex.fromDirectory(fileURLToPath(new URL('../../../../../docs/kiosk-operation-guide', import.meta.url))),
      subjectResolver: { resolve: async (terms: string[]) => terms.includes('チップ') ? ['inventory'] : [] } });
    const results = [];
    for (const [, message] of questions) results.push(await service.chat({ caller: testCaller, consultationId, message, voice: {} }));
    const screens = results.map((result) => (result as { guide?: { screen: string } }).guide?.screen);
    expect(screens[0]).toBeTruthy();
    expect(screens[1]).toBe('在庫の準備');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('falls through to the normal path when a direct type has no text', async () => {
    const fixture = dbFixture(true);
    const fetchImpl = vi.fn().mockImplementation(async () => new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
      status: 'completed', output_text: JSON.stringify({ message: '通常の回答', needsClarification: false }) } })}\n\n`));
    const voice = voiceAnswer('grinding_arrived', true, null);
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, voiceAnswer: voice as never,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const result = await service.chat({ caller: testCaller, consultationId, message: '着いている部品は', voice: {} });
    expect(voice.directText).toHaveBeenCalledTimes(1);
    expect(result.confirmation).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalled();
  });

  it('does not route a voice reply to an open question from Hermes', async () => {
    const fixture = dbFixture(false);
    (fixture.row as { openQuestions: unknown }).openQuestions = ['どの機械ですか'];
    const fetchImpl = vi.fn().mockImplementation(async () => new Response(`data: ${JSON.stringify({ type: 'response.completed', response: {
      status: 'completed', output_text: JSON.stringify({ message: 'G1の回答', needsClarification: false }) } })}\n\n`));
    const voice = voiceAnswer('grinding_schedule', true, '研削の今の予定ですね。');
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl, voiceAnswer: voice as never,
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    await service.chat({ caller: testCaller, consultationId, message: 'G1です', voice: {} });
    expect(voice.route).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalled();
  });

  it('asks again for a garbled Whisper loop even without the voice mark and during an open question', async () => {
    const fixture = dbFixture(false);
    (fixture.row as { openQuestions: unknown }).openQuestions = ['どの機械ですか'];
    const fetchImpl = vi.fn();
    const router = { route: vi.fn().mockResolvedValue({ type: 'unclear', restatement: '聞き取れなかった発言', correctedQuestion: null }) };
    const service = new BusinessHermesConsultationService({ db: fixture.db as never, fetchImpl,
      voiceAnswer: new BusinessHermesVoiceAnswer({ router, grinding: { answer: vi.fn() } }),
      config: { baseUrl: 'http://hermes.local', apiKey: 'secret', model: 'chat' } });
    const result = await service.chat({ caller: testCaller, consultationId,
      message: '数値が分からないとき、数値が分からないとき、数値が分からないとき、数値が分からないとき' });
    expect(result.message).toBe(VOICE_UNCLEAR_ANSWER);
    expect(router.route).toHaveBeenCalledWith(expect.objectContaining({ repetitionLoop: true }));
    expect(fetchImpl).not.toHaveBeenCalled();
    expect((fixture.row as { openQuestions: unknown }).openQuestions).toEqual(['どの機械ですか']);
  });
});

describe('modelState operation guide routing', () => {
  it.each(['operation_guide', 'trouble_report', 'record_search', 'handoff'])('accepts %s with camelCase or snake_case keys', (route) => {
    expect(modelState({ output_text: JSON.stringify({ routeDecision: route, guideMiss: false }) }, ''))
      .toMatchObject({ routeDecision: route, guideMiss: false });
    expect(modelState({ output_text: JSON.stringify({ route_decision: route, guide_miss: true }) }, ''))
      .toMatchObject({ routeDecision: route, guideMiss: true });
  });

  it('recognizes routing-only state and rejects unknown routes and nonboolean misses', () => {
    expect(modelState({ output_text: '{"guide_miss":true}' }, '').guideMiss).toBe(true);
    expect(modelState({ output_text: '{"route_decision":"handoff"}' }, '').routeDecision).toBe('handoff');
    const state = modelState({ output_text: '{"routeDecision":"invented","guideMiss":"true"}' }, '');
    expect(state.routeDecision).toBeUndefined();
    expect(state.guideMiss).toBeUndefined();
  });
});
