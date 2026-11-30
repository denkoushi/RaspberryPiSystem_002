import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InferenceDeferredError } from '../inference/ports/text-completion.port.js';
import { runProcedureDocumentFeedbackLearning } from './procedure-document-feedback-learning.service.js';
import { feedbackPromptVersion } from './procedure-document-feedback.prompt.js';

const mocks = vi.hoisted(() => ({
  env: {
    LOG_LEVEL: 'silent',
    PROCEDURE_DOCUMENT_FEEDBACK_ENABLED: 'true',
    PROCEDURE_DOCUMENT_FEEDBACK_LEARNING_MIN_RATINGS: 4,
    PROCEDURE_DOCUMENT_FEEDBACK_LEARNING_MAX_DOCUMENTS: 2,
  },
  candidates: vi.fn(), feedback: vi.fn(), employees: vi.fn(), latestOrPending: vi.fn(), adopted: vi.fn(),
  transaction: vi.fn(), lock: vi.fn(), surviving: vi.fn(), save: vi.fn(),
  buildRuntime: vi.fn(), complete: vi.fn(), ensureReady: vi.fn(), release: vi.fn(),
}));

vi.mock('../../config/env.js', () => ({ env: mocks.env }));
vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    $queryRaw: mocks.candidates,
    $transaction: mocks.transaction,
    assemblyProcedureDocumentFeedback: { findMany: mocks.feedback },
    assemblyProcedureDocumentFeedbackProposal: { findFirst: mocks.latestOrPending, findMany: mocks.adopted },
    employee: { findMany: mocks.employees },
  },
}));
vi.mock('../inference/inference-runtime.js', () => ({
  buildInferenceRuntime: mocks.buildRuntime,
}));
vi.mock('../inference/runtime/get-local-llm-runtime-controller.js', () => ({
  getLocalLlmRuntimeController: () => ({ ensureReady: mocks.ensureReady, release: mocks.release }),
}));

const latest = new Date('2026-11-30T01:00:00Z');
const previous = new Date('2026-11-29T01:00:00Z');
const old = new Date('2026-11-28T01:00:00Z');
const knowledge = '固定爪の当たり面から基準を読む。';
const response = { questions: ['治具の基準は？'], missing: [], unclear: [], ideas: [] };
const reply = (value: unknown) => ({ rawText: JSON.stringify(value) });
const row = (revisionRootId: string, name: string) => ({
  id: `f-${revisionRootId}`, revisionRootId,
  modelInput: `文書名: ${name}\n\n=== 文書の文字(ページごと)\n合成の手順`,
  questions: ['穴の数をもう一度数える？', '締め付け順は？', '旧版での開始位置は？'],
  missing: [], unclear: [], ideas: [],
  ratings: [
    { section: 'questions', itemIndex: 0, verdict: 'miss', updatedAt: latest },
    { section: 'questions', itemIndex: 1, verdict: 'useful', updatedAt: latest },
    { section: 'questions', itemIndex: 2, verdict: 'useful', updatedAt: old },
  ],
});
const improve = row('root-a', '改善用');
const holdout = row('root-c', '確認用');
const candidates = [improve, holdout].map(({ id, revisionRootId }) => ({ id, revisionRootId, latest, ratingCount: 2 }));
const employees = [{ displayName: '山田 太郎', lastName: '山田', firstName: '太郎' }];
const run = runProcedureDocumentFeedbackLearning;
const transaction = {
  $executeRaw: mocks.lock, $queryRaw: mocks.surviving,
  assemblyProcedureDocumentFeedbackProposal: { findFirst: mocks.latestOrPending, create: mocks.save },
};

function compare(before: number[], after: number[]) {
  mocks.complete.mockResolvedValueOnce(reply(response)).mockResolvedValueOnce(reply(response))
    .mockResolvedValueOnce(reply({ matched: before })).mockResolvedValueOnce(reply({ matched: after }));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.env.PROCEDURE_DOCUMENT_FEEDBACK_ENABLED = 'true';
  mocks.buildRuntime.mockReturnValue({ createTextCompletionPort: () => ({ complete: mocks.complete }) });
  mocks.latestOrPending.mockImplementation(async (query) => query.where ? null : { id: 'last-run', ratedThrough: previous });
  mocks.candidates.mockResolvedValue(candidates);
  mocks.feedback.mockResolvedValue([holdout, improve]);
  mocks.employees.mockResolvedValue(employees);
  mocks.adopted.mockResolvedValue([{ additions: [knowledge] }]);
  mocks.transaction.mockImplementation((work) => work(transaction));
  mocks.surviving.mockResolvedValue([improve, holdout]);
  mocks.save.mockResolvedValue({ id: 'saved' });
});

afterEach(() => vi.unstubAllGlobals());

describe('夜間の感想学習', () => {
  it.each(['無効', '評価不足', '保留中の案あり', '片側だけ', '新しい評価なし'])('%s のとき推論も保存もしない', async reason => {
    if (reason === '無効') mocks.env.PROCEDURE_DOCUMENT_FEEDBACK_ENABLED = 'false';
    if (reason === '評価不足') mocks.candidates.mockResolvedValue([{ ...candidates[0], ratingCount: 3 }]);
    if (reason === '保留中の案あり') mocks.latestOrPending.mockResolvedValue({ id: 'pending', ratedThrough: previous });
    if (reason === '片側だけ') mocks.candidates.mockResolvedValue([{ ...candidates[0], ratingCount: 10 }]);
    if (reason === '新しい評価なし') mocks.candidates.mockResolvedValue([]);
    await expect(run()).resolves.toMatchObject({ selected: 0, compared: 0, saved: 0 });
    expect(mocks.ensureReady).not.toHaveBeenCalled();
    expect(mocks.complete).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it.each(['{"additions":[]}', 'JSONなし'])('案を作れない応答 %s は今回の評価位置を保存する', async rawText => {
    mocks.complete.mockResolvedValueOnce({ rawText });
    await expect(run()).resolves.toEqual({ ratingCount: 4, selected: 2, compared: 0, saved: 1 });
    expect(mocks.candidates.mock.calls[0]).toEqual([expect.any(Array), previous]);
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: expect.objectContaining({
      status: 'NO_PROPOSAL', additions: [], ratedThrough: latest, ratingCount: 4, cases: { createMany: { data: [] } },
    }) }));
    expect(mocks.complete).toHaveBeenCalledOnce();
  });

  it.each([
    { name: '両側で改善', improve: [[1, 2, 3], [2, 3]], holdout: [[1, 2], [2, 3]], status: 'PROPOSED' },
    { name: '全体で悪化', improve: [[2], [1]], holdout: [[2], [2]], status: 'NOT_BETTER' },
    { name: '全体で改善しても確認用で悪化', improve: [[1, 2], [2, 3]], holdout: [[1, 2], [1]], status: 'NOT_BETTER' },
  ])('$name の場合は $status を保存する', async ({ improve: [improveBefore, improveAfter], holdout: [holdoutBefore, holdoutAfter], status }) => {
    const addition = '治具の位置決めは接触する面を手がかりに読み解く。';
    mocks.complete.mockResolvedValueOnce(reply({ additions: [addition] }));
    compare(improveBefore!, improveAfter!);
    compare(holdoutBefore!, holdoutAfter!);
    await expect(run({ signal: new AbortController().signal })).resolves.toEqual({ ratingCount: 4, selected: 2, compared: 2, saved: 1 });
    const data = mocks.save.mock.calls[0]![0].data;
    expect(data).toMatchObject({
      status, additions: [addition], promptVersion: feedbackPromptVersion([knowledge]),
      improveMissCount: 1, improveUsefulCount: 2, improveUsefulBefore: improveBefore!.filter(n => n !== 1).length,
      holdoutMissCount: 1, holdoutUsefulCount: 2, holdoutUsefulAfter: holdoutAfter!.filter(n => n !== 1).length,
    });
    expect(data.cases.createMany.data.map(({ split, before, after }: { split: string; before: unknown; after: unknown }) => ({ split, before, after })))
      .toEqual(['improve', 'holdout'].map(split => ({ split, before: response, after: response })));
    expect(data.cases.createMany.data[0].judgement[2]).toMatchObject({ itemIndex: 2, verdict: 'useful' });
    const requests = mocks.complete.mock.calls.map(([request]) => request);
    expect(requests).toHaveLength(9);
    expect(requests.every(request => request.useCase === 'business_hermes' && request.timeoutMs === 300_000 && request.signal instanceof AbortSignal)).toBe(true);
    expect(requests[0].messages[1].content).toContain('改善用');
    expect(requests[0].messages[1].content).not.toContain('確認用');
    expect(requests[0].messages[1].content).toContain(knowledge);
    expect(requests[1].messages[1].content).toContain(knowledge);
    expect(requests[1].messages[1].content).not.toContain(addition);
    expect(requests[2].messages[1].content).toContain(`${knowledge}\n${addition}`);
    expect(requests[3].messages[0]).toEqual(requests[4].messages[0]);
    for (const request of [requests[3], requests[4]]) {
      expect(JSON.parse(request.messages[1].content)).toEqual({
        original: improve.questions.map((text, index) => ({ number: index + 1, text })),
        feedback: response.questions,
      });
    }
    expect(mocks.ensureReady).toHaveBeenCalledExactlyOnceWith('business_hermes');
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith('business_hermes');
  });

  it.each(['感想', '判定'])('確認用の%sが使えない場合は改善用のケースだけで NO_PROPOSAL を保存する', async kind => {
    mocks.complete.mockResolvedValueOnce(reply({ additions: ['治具の接触面を見て位置決めを読む。'] }));
    compare([1, 2], [2]);
    mocks.complete.mockResolvedValueOnce(reply(response)).mockResolvedValueOnce(reply(kind === '感想' ? {} : response))
      .mockResolvedValueOnce(reply({ matched: [2] })).mockResolvedValueOnce(reply({ missed: [] }));
    await expect(run()).resolves.toMatchObject({ compared: 1, saved: 1 });
    const data = mocks.save.mock.calls[0]![0].data;
    expect(data.status).toBe('NO_PROPOSAL');
    expect(data.cases.createMany.data).toHaveLength(1);
  });

  it.each([new InferenceDeferredError(), new Error('offline')])('推論例外 $name では実行枠を解放して行を残さない', async failure => {
    mocks.complete.mockRejectedValueOnce(failure);
    await expect(run()).rejects.toBe(failure);
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith('business_hermes');
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('壊れた HTTP 応答の本文を例外に含めず、別の送信先へ転送しない', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('応答に混ざった作業内容'));
    vi.stubGlobal('fetch', fetch);
    mocks.complete.mockImplementationOnce(async () => {
      const privateFetch = mocks.buildRuntime.mock.calls[0]![0] as typeof globalThis.fetch;
      return (await privateFetch('http://inference.internal')).json();
    });
    await expect(run()).rejects.toThrow(/^Malformed feedback inference response envelope$/);
    expect(fetch).toHaveBeenCalledWith('http://inference.internal', { redirect: 'error' });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('推論中に中断されたら行を残さない', async () => {
    const controller = new AbortController();
    mocks.complete.mockImplementationOnce(async () => {
      controller.abort();
      return reply({ additions: [] });
    });
    await expect(run({ signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('材料が比較中に消えたら行を残さない', async () => {
    mocks.complete.mockResolvedValueOnce(reply({ additions: [] }));
    mocks.surviving.mockResolvedValue([improve]);
    await expect(run()).rejects.toThrow('material disappeared');
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('メモリの材料で dryRun し、案の名前を伏せ、前後は返すが書き込まない', async () => {
    const modelInput = improve.modelInput + '長'.repeat(8_100) + '末尾';
    mocks.complete.mockResolvedValueOnce(reply({ additions: [knowledge, '山田太郎の確認を例に基準面を考える。'] }));
    compare([1, 2], [2]);
    compare([2], [2]);
    const result = await run({
      dryRun: true, materials: { feedback: [{ ...improve, modelInput }, holdout], adoptedAdditions: [knowledge], employees },
    });
    expect(result).toMatchObject({
      saved: 0, additions: ['作業者Aの確認を例に基準面を考える。'], cases: [{ before: response, after: response }, { before: response, after: response }],
    });
    const proposalInput = JSON.parse(mocks.complete.mock.calls[0]![0].messages[1].content);
    expect(proposalInput.documents[0].modelInput).toHaveLength(8_000);
    expect(mocks.complete.mock.calls[1]![0].messages[1].content).toContain('末尾');
    expect(mocks.complete.mock.calls[2]![0].messages[1].content).not.toContain('山田太郎');
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.candidates).not.toHaveBeenCalled();
  });

  it('DB の材料で dryRun しても書き込まない', async () => {
    mocks.complete.mockResolvedValueOnce(reply({ additions: [] }));
    await expect(run({ dryRun: true })).resolves.toMatchObject({ saved: 0, status: 'NO_PROPOSAL' });
    expect(mocks.feedback).toHaveBeenCalledOnce();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
