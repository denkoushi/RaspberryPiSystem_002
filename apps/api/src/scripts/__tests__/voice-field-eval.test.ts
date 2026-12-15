import { expect, it } from 'vitest';
import { evaluateUnderstanding, type Understand } from '../../../scripts/voice-field-eval.js';

it('聞き取りごとに回答の正否、聞き返し、最近傍順位のp95を集計する', async () => {
  const understand: Understand = async ({ heard }) => ({
    text: '研、 削Ａ', type: 'grinding_schedule', conditions: { period: '今日', extra: true },
    outcome: heard === '対象外' ? 'decline' : heard === '不明' ? 'clarify' : heard === '保留' ? 'llm' : 'answer',
    ms: heard === '保留' ? 101 : 5
  });
  const result = await evaluateUnderstanding([
    { id: 'a', text: '研削A', expect: 'answer', type: 'grinding_schedule', conditions: { period: '今日' },
      must: ['研削A'], mustNot: ['検索'], heard: ['予定', '不明'] },
    { id: 'b', text: '明日', expect: 'answer', type: 'grinding_schedule', conditions: { period: '明日' }, heard: ['明日'] },
    { id: 'c', text: '再確認', expect: 'clarify', heard: ['不明', '不明', '保留', '予定'] },
    { id: 'd', text: '対象外', expect: 'decline', heard: Array(13).fill('対象外') }
  ], understand);
  expect(result).toMatchObject({
    total: 20, correct: 16, accuracy: 16 / 20, answerRate: 2 / 3, correctAnswerRate: 1 / 3,
    precision: 2 / 3, recall: 2 / 4, unnecessary: 1, p95Ms: 5, maxMs: 101, overBudget: 1
  });
});
