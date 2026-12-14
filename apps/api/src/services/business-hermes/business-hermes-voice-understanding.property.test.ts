import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

import { BusinessHermesVoiceAnswer } from './business-hermes-voice-answer.js';
import { BusinessHermesVoiceUnderstanding } from './business-hermes-voice-understanding.js';

function fixture(rows: unknown[] = []) {
  const findMany = vi.fn().mockResolvedValue(rows);
  const db = {
    businessHermesConsultationMessage: { findMany },
    $queryRaw: vi.fn().mockResolvedValue([]),
    clientDevice: { findUnique: vi.fn().mockResolvedValue(null) }
  };
  const router = { route: vi.fn().mockResolvedValue({ type: 'complex', correctedQuestion: null, restatement: '集計' }) };
  const voice = new BusinessHermesVoiceAnswer({ db: db as never, router });
  return { db, router, voice, findMany };
}

const questions = [
  ['今日の研削の予定を教えて', 'grinding_schedule'],
  ['今日の検索の予定は', 'grinding_schedule'],
  ['研削で今日終わらせる製番は', 'grinding_schedule'],
  ['研削に着いている部品は', 'grinding_arrived'],
  ['製番 BA1S2025 の納期はいつ', 'unsupported'],
  ['品番 MD000006698 の不適合は', 'nonconformity'],
  ['品番 MD100197850 の不適合の処置を教えて', 'nonconformity'],
  ['品番 0003203377 の切削の作業要領', 'work_instruction'],
  ['チップの登録手順は', 'operation_guide'],
  ['製番ボードで順位を変えるには', 'operation_guide'],
  ['先月の不適合は何件', 'complex'],
  ['違う、研削', 'grinding_schedule', '今日の研削の予定は'],
  ['持ち出し中の工具は', 'unsupported'],
  ['明日の天気は', 'unsupported'],
  ['研削' + 'の予定'.repeat(9), 'unclear'],
  ['ご視聴ありがとうございました'.repeat(3), 'unclear'],
  ['えーと'.repeat(5), 'unclear'],
  ['品番3つの不適合を比べて', 'complex']
] as const;

describe('fast voice understanding', () => {
  const { voice, router } = fixture();
  it.each(questions)('reads %s as %s within 20 ms', async (message, type, previous) => {
    const history = previous ? [{ role: 'user', content: previous }] : [];
    const start = performance.now();
    const turn = await voice.route({ message, voice: {}, history });
    const ms = performance.now() - start;
    expect(turn.diagnostic).toMatchObject({ type, source: 'fast' });
    expect(router.route).not.toHaveBeenCalled();
    expect(ms).toBeLessThanOrEqual(20);
    if (previous) expect(turn.question).toBe(previous);
  });

  // Found in review (2026-12-14): each was answered as a different question. They must reach the LLM, not a guess.
  it.each([
    ['切削の予定は'], ['今日の切削の予定を教えて'], ['切削に着いている部品は'], ['組立に着いている部品は'],
    ['明日の研削の予定は'], ['製番 BA1S2025 の研削の予定は'], ['今週の不適合は'], ['先々月の不適合は'],
    ['明日、研削', '今日の研削の予定は']
  ])('sends %s to the LLM instead of answering another question', async (message, previous?: string) => {
    const { voice, router } = fixture();
    const turn = await voice.route({ message, voice: {}, history: previous ? [{ role: 'user', content: previous }] : [] });
    expect(turn.diagnostic.source).toBe('llm');
    expect(router.route).toHaveBeenCalledOnce();
  });

  it.each([
    ['明日の研削の予定は', 'grinding_schedule'], ['製番 BA1S2025 の研削の予定は', 'grinding_schedule'],
    ['切削の予定は', 'grinding_schedule'], ['組立に着いている部品は', 'grinding_arrived']
  ])('does not give the fixed answer to %s even when the LLM chooses %s', async (message, type) => {
    const { voice, router } = fixture();
    router.route.mockResolvedValue({ type, correctedQuestion: null, restatement: '研削' });
    expect((await voice.route({ message, voice: {}, history: [] })).direct).toBe(false);
    expect((await voice.route({ message: '今日の研削の予定は', voice: {}, history: [] })).direct).toBe(true);
  });

  it('keeps the fixed grinding answer to the seed wording after learning a wider question', async () => {
    const entry = { kind: 'business-hermes-learning-v1', status: 'ready', needsClarification: false, voiceRoute: { type: 'grinding_schedule' } };
    const { voice } = fixture([{ consultationId: 'a', content: '明日の研削の予定は', createdAt: new Date(Date.now() - 3_600_000), searchDiagnostics: [entry] }]);
    await voice.route({ message: '明日の天気は', voice: {}, history: [] });
    expect((await voice.route({ message: '明日の研削の予定は', voice: {}, history: [] })).direct).toBe(false);
  });

  it('answers nonconformities directly only when every word of the question was read', async () => {
    const { db } = fixture();
    db.$queryRaw.mockImplementation(async ({ sql }) => sql.includes('SELECT DISTINCT "partNumber"') ? [{ value: 'MD000006698' }] : []);
    const reader = new BusinessHermesVoiceUnderstanding(db as never);
    expect((await reader.readConditions('nonconformity', '品番 MD000006698 の不適合は')).canAnswerDirectly).toBe(true);
    for (const question of ['今週の品番 MD000006698 の不適合は', '先々月の品番 MD000006698 の不適合は',
      '品番 MD000006698 の寸法不良は', '品番 MD000006698 の不適合の原因は', '品番 MD000006698 の機械加工の不適合は']) {
      expect((await reader.readConditions('nonconformity', question)).canAnswerDirectly, question).toBeFalsy();
    }
  });

  it('states the total when more records match than were read', async () => {
    const { db } = fixture();
    db.$queryRaw.mockImplementation(async ({ sql }) => sql.includes('SELECT DISTINCT "partNumber"') ? [{ value: 'MD000006698' }] : []);
    Object.assign(db, { scawStfutekigoCurrent: {
      findMany: vi.fn().mockResolvedValue([{ nonconformityNo: '001' }]), count: vi.fn().mockResolvedValue(12) } });
    const reader = new BusinessHermesVoiceUnderstanding(db as never);
    const message = '品番 MD000006698 の不適合1件';
    const reading = await reader.readConditions('nonconformity', message);
    expect(await reader.nonconformities(message, reading)).toContain('全12件のうち1件です');
  });

  it('uses only completed LLM examples, including historical routes without a source, and caches them', async () => {
    const entry = { kind: 'business-hermes-learning-v1', status: 'ready', needsClarification: false, voiceRoute: { type: 'operation_guide' } };
    const old = new Date(Date.now() - 3_600_000);
    const row = (content: string, updates = {}) => ({ consultationId: content, content, createdAt: old, searchDiagnostics: [{ ...entry, ...updates }] });
    const { voice, findMany, router } = fixture([
      row('工場内の地図を開く'), row('持出履歴の見方', { voiceRoute: { type: 'operation_guide', source: 'llm' } }),
      row('在庫を登録する方法', { status: 'pending' }), row('保存の仕方', { needsClarification: true }),
      row('タグを追加', { voiceRoute: { type: 'operation_guide', source: 'fast' } }),
      row('先月の不適合は何件', { voiceRoute: { type: 'nonconformity' } })
    ]);
    const ask = (message: string) => voice.route({ message, history: [], voice: {} });
    await ask('明日の天気は');
    for (const question of ['工場内の地図を開く', '持出履歴の見方']) {
      expect((await ask(question)).diagnostic).toMatchObject({ source: 'fast', type: 'operation_guide' });
    }
    expect((await ask('先月の不適合は何件')).route?.type).toBe('complex');
    for (const question of ['在庫を登録する方法', '保存の仕方', 'タグを追加']) {
      expect((await ask(question)).diagnostic.source).toBe('llm');
    }
    expect(router.route).toHaveBeenCalledTimes(3);
    expect(findMany).toHaveBeenCalledOnce();
  });

  it('learns only questions that were not rephrased or corrected and have settled', async () => {
    const entry = { kind: 'business-hermes-learning-v1', status: 'ready', needsClarification: false, voiceRoute: { type: 'operation_guide' } };
    const at = (msAgo: number) => new Date(Date.now() - msAgo);
    const turn = (consultationId: string, content: string, msAgo: number, learned = true) =>
      ({ consultationId, content, createdAt: at(msAgo), searchDiagnostics: learned ? [entry] : null });
    const { voice } = fixture([
      turn('a', '工場内の地図を開く', 3_600_000), turn('a', '温度記録の一覧を見る', 3_000_000),
      turn('b', '持出履歴の画面の見方', 3_600_000), turn('b', '持出履歴の画面の見かた', 3_590_000, false),
      turn('c', '刃具の交換時期を登録', 3_600_000), turn('c', '違う、研削', 3_595_000, false),
      turn('e', '工具の在庫の一覧を見る', 3_600_000), turn('e', '違う、工具の持出の一覧を開いて', 3_595_000, false),
      { ...turn('f', '保存した写真を消す', 3_600_000), searchDiagnostics: [{ ...entry, voiceRoute: { type: 'operation_guide', corrected: true } }] },
      { ...turn('g', '温度の記録を消す', 3_600_000), searchDiagnostics: [{ ...entry, voiceRoute: { type: 'unsupported' } }] },
      turn('d', '棚卸の結果を印刷する', 30_000)
    ]);
    const ask = (message: string) => voice.route({ message, history: [], voice: {} });
    await ask('明日の天気は');
    expect((await ask('工場内の地図を開く')).diagnostic.source).toBe('fast');
    for (const question of ['持出履歴の画面の見方', '刃具の交換時期を登録', '棚卸の結果を印刷する',
      '工具の在庫の一覧を見る', '保存した写真を消す', '温度の記録を消す']) {
      expect((await ask(question)).diagnostic.source).toBe('llm');
    }
  });

  it('keeps the seeds available on a cache read failure and sends uncertain questions to the LLM', async () => {
    const { voice, findMany, router } = fixture();
    findMany.mockRejectedValueOnce(new Error('offline'));
    const ask = (message: string) => voice.route({ message, history: [], voice: {} });
    await ask('明日の天気は');
    expect((await ask('今日の研削の予定を教えて')).diagnostic.source).toBe('fast');
    expect((await ask('続きはどうなった')).diagnostic).toMatchObject({ source: 'llm', type: 'complex' });
    expect(router.route).toHaveBeenCalledOnce();
  });

  it('does not confuse the requested count with an identifier, and keeps leading zeros', async () => {
    const reader = new BusinessHermesVoiceUnderstanding(fixture().db as never);
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 20 }), fc.integer({ min: 0, max: 999999 }), async (limit, id) => {
      const partNumber = String(id).padStart(10, '0');
      const message = `品番 ${partNumber} の不適合は`;
      expect(reader.classify({ message }).route?.type).toBe('nonconformity');
      const { conditions } = await reader.readConditions('nonconformity', `${message}${limit}件`);
      expect(conditions).toMatchObject({ limit, partNumber });
    }), { numRuns: 20 });
  });

  it('uses JST discovery dates including the year boundary, and keeps the recorded disposition', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-31T15:00:00Z'));
      const { db } = fixture();
      const reader = new BusinessHermesVoiceUnderstanding(db as never);
      const message = '先月の品番 MD000006698 の不適合の処置を３件';
      db.$queryRaw.mockImplementation(async ({ sql }) => sql.includes('SELECT DISTINCT "partNumber"') ? [{ value: 'MD000006698' }] : []);
      const findMany = vi.fn().mockResolvedValue([{ nonconformityNo: '001', dispositionContent: '再加工' }]);
      Object.assign(db, { scawStfutekigoCurrent: { findMany, count: vi.fn().mockResolvedValue(1) } });
      const { conditions, resolution } = await reader.readConditions('nonconformity', message);
      expect(resolution?.fields[0]?.status).toBe('resolved');
      expect(await reader.nonconformities(message, { conditions, resolution })).toContain('処置は再加工');
      expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { isPresentInLatestSnapshot: true, partNumber: 'MD000006698',
          discoveredOn: { gte: new Date('2026-12-01T00:00:00Z'), lte: new Date('2026-12-31T23:59:59.999Z') } }, take: 3
      }));
      expect((await reader.readConditions('nonconformity', '今日の不適合')).conditions)
        .toMatchObject({ dateFrom: '2027-01-01', dateTo: '2027-01-01' });
    } finally {
      vi.useRealTimers();
    }
  });
});
