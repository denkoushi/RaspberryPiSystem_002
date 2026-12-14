import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../../lib/prisma.js', () => ({ prisma: {} }));

import { isHomophoneRephrase, recordVoiceQuestionTurn } from '../procedure-speech-voice-turns.js';

import { refreshSpeechVocabulary } from '../procedure-speech-vocabulary.js';

beforeAll(async () => {
  await refreshSpeechVocabulary(async () => new Set(['研削']));
});

type Row = { id: string; consultationId: string; questionText: string; createdAt: Date; [key: string]: unknown };

function fakeDb() {
  const rows: Row[] = [];
  const db = {
    procedureSpeechVoiceTurn: {
      findFirst: vi.fn(async ({ where }: { where: { consultationId: string } }) =>
        [...rows].filter(r => r.consultationId === where.consultationId).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        rows.push({ id: `t${rows.length + 1}`, ...data } as Row);
        return rows[rows.length - 1];
      })
    }
  };
  return { db, rows };
}

const T0 = new Date('2026-12-12T00:00:00Z');
const at = (sec: number) => new Date(T0.getTime() + sec * 1000);

describe('recordVoiceQuestionTurn', () => {
  it('marks a same-reading rephrase within 120s', async () => {
    const { db, rows } = fakeDb();
    await recordVoiceQuestionTurn({ consultationId: 'c', message: '今日の検索の予定は？' }, { prisma: db, now: () => at(0) });
    await recordVoiceQuestionTurn({ consultationId: 'c', message: '今日の研削の予定は？' }, { prisma: db, now: () => at(30) });
    expect(rows[1]).toMatchObject({ homophoneRephrase: true, previousTurnId: 't1', gapMs: 30_000 });
  });

  it('does not mark the identical question asked again', async () => {
    const { db, rows } = fakeDb();
    await recordVoiceQuestionTurn({ consultationId: 'c', message: '今日の研削の予定は？' }, { prisma: db, now: () => at(0) });
    await recordVoiceQuestionTurn({ consultationId: 'c', message: '今日の研削の予定は？' }, { prisma: db, now: () => at(30) });
    expect(rows[1]).toMatchObject({ homophoneRephrase: false, previousTurnId: 't1' });
  });

  it('does not link a turn after 130s', async () => {
    const { db, rows } = fakeDb();
    await recordVoiceQuestionTurn({ consultationId: 'c', message: '今日の検索の予定は？' }, { prisma: db, now: () => at(0) });
    await recordVoiceQuestionTurn({ consultationId: 'c', message: '今日の研削の予定は？' }, { prisma: db, now: () => at(130) });
    expect(rows[1]).toMatchObject({ homophoneRephrase: false, previousTurnId: null });
  });

  it('measures the gap from askedAt when given', async () => {
    const { db, rows } = fakeDb();
    await recordVoiceQuestionTurn({ consultationId: 'c', message: '今日の検索の予定は？', askedAt: at(0) }, { prisma: db, now: () => at(500) });
    await recordVoiceQuestionTurn({ consultationId: 'c', message: '今日の研削の予定は？', askedAt: at(20) }, { prisma: db, now: () => at(500) });
    expect(rows[1]).toMatchObject({ homophoneRephrase: true, gapMs: 20_000, createdAt: at(20) });
  });

  it('keeps alternatives as sent', async () => {
    const { db, rows } = fakeDb();
    const speechAlternatives = [{ text: '今日の検索の予定は？', replacements: [{ from: '研削', to: '検索' }] }];
    await recordVoiceQuestionTurn({ consultationId: 'c', message: '今日の研削の予定は？', speechAlternatives }, { prisma: db, now: () => at(0) });
    expect(rows[0].alternatives).toEqual(speechAlternatives);
  });

  it('does not throw when the DB write fails', async () => {
    const { db } = fakeDb();
    db.procedureSpeechVoiceTurn.create.mockRejectedValue(new Error('db down'));
    await expect(recordVoiceQuestionTurn({ consultationId: 'c', message: 'x' }, { prisma: db })).resolves.toBeUndefined();
  });
});

describe('isHomophoneRephrase', () => {
  it('is false for different questions', () => {
    expect(isHomophoneRephrase('今日の研削の予定は', '明日の研削の予定は')).toBe(false);
    expect(isHomophoneRephrase('検索の寸法は1.5', '研削の寸法は15')).toBe(false);
    expect(isHomophoneRephrase('検索の寸法は1.5', '研削の寸法は1.5')).toBe(true);
  });

  it('is false for every pair of distinct known questions', () => {
    const dir = path.resolve(__dirname, '../../../../../../scripts/analysis/voice-homophone');
    const questions = new Set<string>();
    for (const file of ['questions.tsv', 'holdout.tsv']) {
      for (const line of fs.readFileSync(path.join(dir, file), 'utf8').split('\n')) {
        const q = line.split('\t')[2]?.trim();
        if (q) questions.add(q);
      }
    }
    const list = [...questions];
    expect(list.length).toBeGreaterThan(10);
    const hits: string[] = [];
    for (const a of list) for (const b of list) if (a !== b && isHomophoneRephrase(a, b)) hits.push(`${a} / ${b}`);
    expect(hits).toEqual([]);
  });
});
