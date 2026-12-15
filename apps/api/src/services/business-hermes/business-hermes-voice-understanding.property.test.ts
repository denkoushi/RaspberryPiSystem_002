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
  ['今日の研削の予定を教えて', 'grinding_schedule', undefined, 'vocabulary'],
  ['研削で今日終わらせる製番は', 'grinding_schedule', undefined, 'vocabulary'],
  ['研削に着いている部品は', 'grinding_arrived', undefined, 'vocabulary'],
  ['製番 BA1S2025 の納期はいつ', 'unsupported'],
  ['品番 MD000006698 の不適合は', 'nonconformity', undefined, 'vocabulary'],
  ['品番 MD100197850 の不適合の処置を教えて', 'nonconformity', undefined, 'vocabulary'],
  ['品番 0003203377 の切削の作業要領', 'work_instruction', undefined, 'vocabulary'],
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
  it.each(questions)('reads %s as %s', async (message, type, previous, source = 'fast') => {
    const history = previous ? [{ role: 'user', content: previous }] : [];
    const turn = await voice.route({ message, voice: {}, history });
    expect(turn.diagnostic).toMatchObject({ type, source });
    expect(router.route).not.toHaveBeenCalled();
    if (previous) expect(turn.question).toBe(previous);
  });

  it.each([
    ['研削の順番を教えて', 'grinding_schedule'],
    ['研削で次にやる部品は', 'grinding_schedule'], ['研削待ちの部品は', 'grinding_arrived']
  ])('answers the classified paraphrase %s from the board', async (message, type) => {
    const { router, db } = fixture();
    const grinding = { answer: vi.fn().mockResolvedValue({ message: 'ボードの回答' }) };
    const voice = new BusinessHermesVoiceAnswer({ db: db as never, router, grinding });
    const turn = await voice.route({ message, voice: {}, history: [] });
    expect(turn.direct).toBe(true);
    expect(await voice.directText(turn, 'device')).toBe('ボードの回答');
    expect(grinding.answer).toHaveBeenCalledWith(type, 'device', expect.any(String), expect.objectContaining({ type }));
  });

  it.each(['研削に着いていない部品は', '研削に届きません', '研削の予定以外は', '研削を除く予定は',
    '研削に未着の部品は', '研削の予定はないですか'])('never returns a positive board answer to %s', async message => {
    const { voice, router } = fixture();
    const turn = await voice.route({ message, voice: {}, history: [] });
    expect(turn.direct && turn.route?.type !== 'unsupported').toBe(false);
    expect(router.route).not.toHaveBeenCalled();
  });

  // Found in review (2026-12-14): each was answered as a different question. Do not substitute a board or drop an unread condition.
  it.each([
    ['切削の予定は'], ['今日の切削の予定を教えて'], ['切削に着いている部品は'], ['組立に着いている部品は'],
    ['明日の研削の予定は'], ['製番 BA1S2025 の研削の予定は'], ['今週の不適合は'], ['先々月の不適合は'],
    ['明日、研削', '今日の研削の予定は'], ['本日の研削の予定は'], ['研削に来ている品物は']
  ])('keeps the original scope of %s without an LLM guess', async (message, previous?: string) => {
    const { voice, router } = fixture();
    const turn = await voice.route({ message, voice: {}, history: previous ? [{ role: 'user', content: previous }] : [] });
    expect(turn.question).toBe(message);
    expect(turn.direct && turn.route?.type !== 'unsupported').toBe(false);
    expect(router.route).not.toHaveBeenCalled();
  });

  it.each([
    ['明日の研削の予定は', 'grinding_schedule'], ['製番 BA1S2025 の研削の予定は', 'grinding_schedule'],
    ['切削の予定は', 'grinding_schedule'], ['組立に着いている部品は', 'grinding_arrived']
  ])('does not give the fixed answer to %s even when an alternative suggests %s', async (message, type) => {
    const { voice, router } = fixture();
    const text = type === 'grinding_arrived' ? '研削に着いている部品は' : '研削の予定は';
    expect((await voice.route({ message, voice: { speechAlternatives: [{ text, replacements: [] }] }, history: [] })).direct).toBe(false);
    expect(router.route).not.toHaveBeenCalled();
    expect((await voice.route({ message: '今日の研削の予定は', voice: {}, history: [] })).direct).toBe(true);
  });

  it('keeps the fixed grinding answer to the seed wording after learning a wider question', async () => {
    const entry = { kind: 'business-hermes-learning-v1', status: 'ready', needsClarification: false, voiceRoute: { type: 'grinding_schedule' } };
    const { voice } = fixture([{ consultationId: 'a', content: '明日の研削の予定は', createdAt: new Date(Date.now() - 3_600_000), searchDiagnostics: [entry] }]);
    await voice.route({ message: '明日の天気は', voice: {}, history: [] });
    expect((await voice.route({ message: '明日の研削の予定は', voice: {}, history: [] })).direct).toBe(false);
  });

  it('leaves even a fully read record question to the search worker', async () => {
    const { db, voice } = fixture();
    db.$queryRaw.mockImplementation(async ({ sql }) => sql.includes('SELECT DISTINCT "partNumber"') ? [{ value: 'MD000006698' }] : []);
    const turn = await voice.route({ message: '品番 MD000006698 の不適合は', voice: {}, history: [] });
    expect(turn).toMatchObject({ direct: false, reading: { conditions: { partNumber: 'MD000006698' } } });
    expect(await voice.directText(turn, undefined)).toBeNull();
  });

  it('uses only completed LLM examples, including historical routes without a source, and caches them', async () => {
    const entry = { kind: 'business-hermes-learning-v1', status: 'ready', needsClarification: false, voiceRoute: { type: 'operation_guide' } };
    const old = new Date(Date.now() - 3_600_000);
    const row = (content: string, updates = {}) => ({ consultationId: content, content, createdAt: old, searchDiagnostics: [{ ...entry, ...updates }] });
    const { voice, findMany, router } = fixture([
      row('工場内の地図を開く'), row('持出履歴の見方', { voiceRoute: { type: 'operation_guide', source: 'llm' } }),
      row('在庫を登録する方法', { status: 'pending' }), row('保存の仕方', { needsClarification: true }),
      row('備品の貸出窓口', { voiceRoute: { type: 'operation_guide', source: 'vocabulary' } }),
      row('タグを追加', { voiceRoute: { type: 'operation_guide', source: 'fast' } }),
      row('先月の不適合は何件', { voiceRoute: { type: 'nonconformity' } })
    ]);
    const ask = (message: string) => voice.route({ message, history: [], voice: {} });
    await ask('明日の天気は');
    for (const question of ['工場内の地図を開く', '持出履歴の見方']) {
      expect((await ask(question)).diagnostic).toMatchObject({ source: 'fast', type: 'operation_guide' });
    }
    expect((await ask('先月の不適合は何件')).route?.type).toBe('complex');
    for (const question of ['在庫を登録する方法', '保存の仕方', 'タグを追加', '備品の貸出窓口']) {
      expect((await ask(question)).diagnostic.source).toBe('subject');
    }
    expect(router.route).not.toHaveBeenCalled();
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
      expect((await ask(question)).diagnostic.source).toBe('subject');
    }
  });

  it('keeps the seeds available on a cache read failure and declines uncertain questions locally', async () => {
    const { voice, findMany, router } = fixture();
    findMany.mockRejectedValueOnce(new Error('offline'));
    const ask = (message: string) => voice.route({ message, history: [], voice: {} });
    await ask('明日の天気は');
    expect((await ask('チップの登録手順は')).diagnostic.source).toBe('fast');
    expect((await ask('続きはどうなった')).diagnostic).toMatchObject({ source: 'subject', type: 'unsupported' });
    expect(router.route).not.toHaveBeenCalled();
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

  it('reads JST discovery dates including the year boundary without executing a search', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-31T15:00:00Z'));
      const { db } = fixture();
      const reader = new BusinessHermesVoiceUnderstanding(db as never);
      const message = '先月の品番 MD000006698 の不適合の処置を３件';
      db.$queryRaw.mockImplementation(async ({ sql }) => sql.includes('SELECT DISTINCT "partNumber"') ? [{ value: 'MD000006698' }] : []);
      const { conditions, resolution } = await reader.readConditions('nonconformity', message);
      expect(resolution?.fields[0]?.status).toBe('resolved');
      expect(conditions).toMatchObject({ partNumber: 'MD000006698', dateFrom: '2026-12-01', dateTo: '2026-12-31', limit: 3 });
      expect((await reader.readConditions('nonconformity', '今日の不適合')).conditions)
        .toMatchObject({ dateFrom: '2027-01-01', dateTo: '2027-01-01' });
    } finally {
      vi.useRealTimers();
    }
  });
});
