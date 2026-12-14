import { describe, expect, it, vi } from 'vitest';

import { evaluateVoiceVocabulary } from '../../../scripts/evaluate-voice-vocabulary.js';
import { logger } from '../../lib/logger.js';
import { answerVoiceRecords, BusinessHermesVoiceAnswer, logVoiceTiming, prepareVoiceAnswer, type VoiceMeasurement, type VoiceRecordSearch } from './business-hermes-voice-answer.js';
import { BusinessHermesVoiceUnderstanding } from './business-hermes-voice-understanding.js';
import { classifyVocabulary } from './business-hermes-voice-vocabulary.js';

function fixture() {
  const db = { businessHermesConsultationMessage: { findMany: vi.fn().mockResolvedValue([]) },
    $queryRaw: vi.fn().mockResolvedValue([]) };
  const router = { route: vi.fn().mockResolvedValue({ type: 'complex', correctedQuestion: null, restatement: '集計' }) };
  const voice = new BusinessHermesVoiceAnswer({ db: db as never, router });
  const commit = vi.fn();
  const worker = { isEnabled: () => true, answer: vi.fn<VoiceRecordSearch['answer']>(async (_question, _session, _page, options) => {
    if (options?.prefetch) options.prefetch.commit = commit;
    return { status: 'completed' as const, answer: options?.prefetch ? '先回り' : '本検索', recordIds: [], elapsedMs: 1,
      confirmationPending: null, receipt: { planSource: 'fast' } };
  }) };
  const records = { worker, caller: { kind: 'device', clientDeviceId: 'device' } as const, consultationId: 'a' };
  const measurement: VoiceMeasurement = { startedAt: new Date().toISOString() };
  const ask = (message: string) => voice.route({ message, history: [], voice: {}, measurement, records });
  const prepare = (turn: Awaited<ReturnType<typeof ask>>) =>
    prepareVoiceAnswer(voice, turn, undefined, measurement, undefined, records);
  return { db, router, worker, measurement, commit, ask, prepare };
}

describe('voice vocabulary', () => {
  it.each([
    ['今日の研削の予定を教えて', 'grinding_schedule', { period: '今日' }],
    ['研削に着いている部品は', 'grinding_arrived', {}],
    ['品番 MD000006698 の不適合は', 'nonconformity', { partNumber: 'MD000006698' }],
    ['最近の不適合3件', 'nonconformity', { period: '最近', limit: 3 }],
    ['先月の不適合を２件', 'nonconformity', { period: '先月', limit: 2 }],
    ['研削の予定', 'grinding_schedule', {}],
    ['研削で次にやる部品', 'grinding_schedule', {}],
    ['研削で終わらせる製番は', 'grinding_schedule', {}],
    ['記録3件', 'record_search', { limit: 3 }],
    ['品番 MD001 の記録', 'record_search', { partNumber: 'MD001' }],
    ['研削の順番は', 'grinding_schedule', {}],
    ['不適合番号 NC001 の処置', 'nonconformity', { nonconformityNo: 'NC001' }],
    ['品番 MD001 の要領書', 'work_instruction', { partNumber: 'MD001' }],
    ['アプリの操作方法', 'operation_guide', {}]
  ] as const)('routes %s before example matching or inference', async (message, type, conditions) => {
    const { db, router, worker, ask, measurement } = fixture();
    const turn = await ask(message);
    expect(turn.route?.type).toBe(type);
    expect(measurement.voiceRoute).toMatchObject({ type, source: 'vocabulary', conditions });
    expect(db.businessHermesConsultationMessage.findMany).not.toHaveBeenCalled();
    expect(router.route).not.toHaveBeenCalled();
    expect(worker.answer).not.toHaveBeenCalled();
  });

  it.each(['先月の不適合は何件', '品番3つの不適合を比べて', '不適合の集計', '検索の予定は', '明日の天気は',
    '研削と切削の予定', '最近の不適合1234件', '研削の予定と不適合', '研削の予定と着いている部品', '研削の予定をこっそり教えて',
    '明日の研削の予定', '研削の予定以外', '品番の不適合', '不適合番号の処置', '機種の不適合', '研削', '操作', '今月と先月の不適合',
    '研削の予定'.repeat(3), '違う、研削'])('declines %s', message => {
    expect(classifyVocabulary({ message })).toBeNull();
  });

  it.each(['品番の不適合は', '不適合', '不適合の原因', '記録', '作業要領', '手順書を探して',
    '研削の次は', '研削を終わらせる', '研削の予定と不適合', '研削の予定をこっそり教えて'])(
    'defers an incomplete or conflicting subject directly to the LLM: %s', async message => {
      const { ask, db, router } = fixture();
      expect((await ask(message)).diagnostic.source).toBe('llm');
      expect(db.businessHermesConsultationMessage.findMany).not.toHaveBeenCalled();
      expect(router.route).toHaveBeenCalledOnce();
    });

  it('uses a shooting target from the roster', async () => {
    const { ask, db } = fixture();
    db.$queryRaw.mockImplementation(async ({ sql }) => sql.includes('SELECT DISTINCT "shootingTarget"') ? [{ value: '仕上げ' }] : []);
    expect((await ask('仕上げの作業要領')).diagnostic).toMatchObject({
      source: 'vocabulary', type: 'work_instruction', conditions: { shootingTarget: '仕上げ' }
    });
  });

  it('leaves 検索 to the LLM without substituting 研削', async () => {
    const { ask, router } = fixture();
    expect((await ask('検索の予定は')).diagnostic.source).toBe('llm');
    expect(router.route).toHaveBeenCalledWith(expect.objectContaining({ message: '検索の予定は' }));
  });

  it('falls back to the LLM on unexplained words even after matching the vocabulary', async () => {
    const { ask, router } = fixture();
    const spy = vi.spyOn(BusinessHermesVoiceUnderstanding.prototype, 'readConditions')
      .mockResolvedValueOnce({ conditions: {}, unexplained: ['未解決'] });
    try {
      expect((await ask('研削の予定')).diagnostic.source).toBe('llm');
      expect(router.route).toHaveBeenCalledOnce();
    } finally { spy.mockRestore(); }
  });

  it('reuses the example reading when the LLM returns the same question and type', async () => {
    const { router, ask } = fixture();
    router.route.mockResolvedValue({ type: 'operation_guide', correctedQuestion: null });
    const spy = vi.spyOn(BusinessHermesVoiceUnderstanding.prototype, 'readConditions')
      .mockResolvedValueOnce({ conditions: {}, unexplained: ['未解決'] });
    try {
      expect((await ask('チップの登録手順は')).diagnostic.source).toBe('llm');
      expect(spy).toHaveBeenCalledOnce();
    } finally { spy.mockRestore(); }
  });

  it('reads the machine name from the roster', async () => {
    const { ask, db } = fixture();
    db.$queryRaw.mockImplementation(async ({ sql }) => sql.includes('SELECT DISTINCT "machineName"') ? [{ value: 'MX123' }] : []);
    expect((await ask('機種 MX123 の不適合')).diagnostic).toMatchObject({
      source: 'vocabulary', type: 'nonconformity', conditions: { machineName: 'MX123' }
    });
  });

  it.each(['機械課の最近の不適合3件', '機械課のあの件を調べて'])('asks back for %s without speculating', async message => {
    const { db, ask, prepare, worker, router } = fixture();
    db.$queryRaw.mockImplementation(async ({ sql }) => sql.includes('SELECT DISTINCT "originDepartmentName"')
      ? [{ value: '三島工場製造部機械課' }, { value: '仙台工場製造部機械課' }] : []);
    router.route.mockResolvedValue({ type: 'nonconformity', correctedQuestion: null });
    const turn = await ask(message);
    expect(turn.diagnostic).toMatchObject({ source: message.includes('不適合') ? 'vocabulary' : 'llm', type: 'nonconformity' });
    expect((await prepare(turn)).departmentCandidate?.resolution.ambiguous).toBe(true);
    expect(worker.answer).not.toHaveBeenCalled();
  });
});

describe('voice record prefetch', () => {
  it('starts during inference and adopts one search with the same department', async () => {
    const { router, db, worker, commit, ask, prepare, measurement } = fixture();
    const message = '機械課で起きた不適合の例を見せて';
    db.$queryRaw.mockImplementation(async ({ sql }) => sql.includes('SELECT DISTINCT "originDepartmentName"')
      ? [{ value: '三島工場製造部機械課' }] : []);
    let finish!: (result: unknown) => void;
    router.route.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const pending = ask(message);
    await vi.waitFor(() => expect(worker.answer).toHaveBeenCalledOnce());
    expect(worker.answer).toHaveBeenCalledWith(message, 'voice:a', undefined, expect.objectContaining({
      principal: { kind: 'kiosk' }, sourceHint: 'nonconformity', department: { term: '機械課', value: '三島工場製造部機械課' }
    }));
    expect(commit).not.toHaveBeenCalled();
    finish({ type: 'nonconformity', correctedQuestion: null });
    const prepared = await prepare(await pending);
    expect(prepared.recordResult?.answer).toBe('先回り');
    expect(worker.answer).toHaveBeenCalledOnce();
    expect(commit).not.toHaveBeenCalled();
    expect(measurement).toMatchObject({ voicePrefetch: 'used', voicePrefetchMs: expect.any(Number), voicePrefetchWaitMs: expect.any(Number),
      voicePrefetchPlanSource: 'fast', planSource: 'fast', voiceRoute: { candidateMs: expect.any(Number) } });
    expect(measurement.searchMs).toBe(measurement.voicePrefetchWaitMs);
    expect(db.$queryRaw.mock.calls.filter(([query]) => query.sql.includes('SELECT DISTINCT "originDepartmentName"'))).toHaveLength(1);
  });

  it.each(['ready', 'unavailable', 'rejected', 'abort', 'abort-during-save'])('commits only after successful storage: %s', async outcome => {
    const { router, ask, prepare, commit } = fixture();
    router.route.mockResolvedValue({ type: 'nonconformity', correctedQuestion: null });
    const prepared = await prepare(await ask('品番の不適合は'));
    const controller = new AbortController();
    if (outcome === 'abort') controller.abort();
    const store = vi.fn(async () => {
      expect(commit).not.toHaveBeenCalled();
      if (outcome === 'rejected') throw new Error('save failed');
      if (outcome === 'abort-during-save') controller.abort();
      return { status: outcome === 'unavailable' ? 'unavailable' : 'ready' };
    });
    const saving = answerVoiceRecords({ failure: vi.fn() } as never, { store } as never, {
      consultationId: 'a', requestId: 'id', request: prepared.recordRequest!, result: prepared.recordResult!,
      signal: controller.signal, commit: prepared.commit, title: undefined
    });
    if (outcome === 'rejected') await expect(saving).rejects.toThrow('save failed');
    else await saving;
    expect(store).toHaveBeenCalledTimes(outcome === 'abort' ? 0 : 1);
    expect(commit).toHaveBeenCalledTimes(outcome === 'ready' ? 1 : 0);
  });

  it.each(['unavailable', 'error'])('falls back without retrying a matching %s search', async outcome => {
    const { ask, router, worker, prepare, measurement } = fixture();
    router.route.mockResolvedValue({ type: 'nonconformity', correctedQuestion: null });
    worker.answer.mockImplementationOnce(async () => {
      if (outcome === 'error') throw new Error('worker failed');
      return { status: 'unavailable', receipt: { planSource: 'planner' }, answer: '', recordIds: [], elapsedMs: 1, confirmationPending: null };
    });
    expect(await prepare(await ask('品番の不適合は'))).toMatchObject({ recordFallback: true, recordResult: null });
    expect(worker.answer).toHaveBeenCalledOnce();
    expect(measurement).toMatchObject({ voicePrefetch: 'failed', voicePrefetchMs: expect.any(Number) });
    if (outcome === 'unavailable') expect(measurement.voicePrefetchPlanSource).toBe('planner');
  });

  it('freezes elapsed time when a discarded search is still running at response time', async () => {
    const { ask, worker, prepare, measurement } = fixture();
    let finish!: () => void;
    worker.answer.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ status: 'completed', receipt: { planSource: 'fast' }, answer: '', recordIds: [], elapsedMs: 1, confirmationPending: null });
    }));
    const turn = await ask('昨日のあの不適合の件は');
    await prepare(turn);
    logVoiceTiming('a', {}, measurement, measurement.startedAt);
    expect(measurement.voicePrefetchElapsedAtResponseMs).toEqual(expect.any(Number));
    const snapshot = structuredClone(measurement);
    finish();
    await turn.prefetch!.result;
    expect(measurement).toEqual(snapshot);
    expect(measurement.voicePrefetchMs).toBeUndefined();
  });

  it('discards the search on another type without committing its session', async () => {
    const { ask, prepare, commit, measurement, worker } = fixture();
    expect((await prepare(await ask('昨日のあの不適合の件は'))).recordResult).toBeNull();
    expect(worker.answer).toHaveBeenCalledOnce();
    expect(commit).not.toHaveBeenCalled();
    expect(measurement).toMatchObject({ voicePrefetch: 'discarded', voicePrefetchPlanSource: 'fast', voicePrefetchMs: expect.any(Number) });
    expect(measurement.searchMs).toBeUndefined();
    expect(measurement.planSource).toBeUndefined();
  });

  it.each(['correction', 'department'])('runs the actual search after a changed %s', async change => {
    const { router, ask, prepare, commit, worker, db, measurement } = fixture();
    db.$queryRaw.mockImplementation(async ({ sql }) => sql.includes('SELECT DISTINCT "originDepartmentName"')
      ? [{ value: '三島工場製造部機械課' }] : []);
    router.route.mockResolvedValue({ type: 'nonconformity', correctedQuestion: change === 'correction' ? '機械課の不適合' : null });
    const turn = await ask('機械課のあの不適合の件は');
    if (change === 'department') turn.prefetch!.department = { term: '機械課', value: '仙台工場製造部機械課' };
    expect((await prepare(turn)).recordResult?.answer).toBe('本検索');
    expect(worker.answer).toHaveBeenCalledTimes(2);
    expect(commit).not.toHaveBeenCalled();
    expect(measurement.voicePrefetch).toBe('discarded');
  });

  it('does not search ahead for a question not read as a nonconformity', async () => {
    const { worker, ask, prepare, measurement } = fixture();
    await prepare(await ask('昨日のあの件は'));
    expect(worker.answer).not.toHaveBeenCalled();
    expect(measurement.voicePrefetch).toBe('none');
  });

  it('reports no speculative search when the worker has no slot', async () => {
    const { worker, ask, prepare, measurement } = fixture();
    worker.answer.mockImplementationOnce(async (_q, _id, _page, options) => {
      options!.prefetch!.skipped = true;
      return { status: 'unavailable', answer: '', recordIds: [], elapsedMs: 0, confirmationPending: null };
    });
    await prepare(await ask('昨日のあの不適合の件は'));
    expect(measurement.voicePrefetch).toBe('none');
    expect(measurement.voicePrefetchMs).toBeUndefined();
  });
});

it('counts TSV decisions and lists only mismatches, ignoring unlabeled questions', async () => {
  const tsv = ['utc\tquestion\tllm_type\tstatus\tclarification\tms\tanswer',
    '1\t研削の予定\tgrinding_schedule\tready\tfalse\t7\t回答',
    '2\t最近の不適合3件\tcomplex', '3\t検索の予定は\tgrinding_schedule', '4\t研削の予定\t-',
    '5\t機械課の不適合\tnonconformity', '6\t明日の天気は\tunsupported', '7\t品番の不適合は\tnonconformity'].join('\r\n');
  expect(await evaluateVoiceVocabulary(tsv)).toEqual({
    roster: '名簿なし', total: 6, coverage: 0.5, mismatchPairs: { 'nonconformity -> complex': 1 },
    decided: 3, matched: 2, mismatched: 1, deferred: 3, agreement: 2 / 3,
    mismatches: [{ question: '最近の不適合3件', llm_type: 'complex', vocabulary: 'nonconformity' }]
  });
});

it('reads the roster for TSV evaluation when connected', async () => {
  const { db } = fixture();
  db.$queryRaw.mockImplementation(async ({ sql }) => sql.includes('SELECT DISTINCT "originDepartmentName"')
    ? [{ value: '三島工場製造部機械課' }] : []);
  const result = await evaluateVoiceVocabulary('question\tllm_type\n機械課の不適合\tnonconformity', db as never);
  expect(result).toMatchObject({ roster: '名簿あり', coverage: 1, matched: 1 });
});

it.each([undefined, '0'])('schedules a shadow only after a vocabulary answer (setting %s)', async setting => {
  vi.stubEnv('BUSINESS_HERMES_VOICE_SHADOW_ROUTE', setting);
  const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  try {
    const { ask, router, measurement } = fixture();
    await ask('研削の予定');
    logVoiceTiming('a', {}, Object.assign(measurement, { userMessageId: 'm' }), measurement.startedAt, { status: 'ready', message: '回答' });
    expect(router.route).not.toHaveBeenCalled();
    await new Promise(resolve => setImmediate(resolve));
    expect(router.route).toHaveBeenCalledTimes(setting === '0' ? 0 : 1);
    const lines = info.mock.calls.filter(call => call[1] === 'Business Hermes voice shadow route');
    expect(lines).toHaveLength(setting === '0' ? 0 : 1);
    if (!setting) expect(lines[0]?.[0]).toMatchObject({
      consultationId: 'a', userMessageId: 'm', vocabularyType: 'grinding_schedule', llmType: 'complex', llmMs: expect.any(Number)
    });
  } finally { info.mockRestore(); vi.unstubAllEnvs(); }
});
