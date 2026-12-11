import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getProcedureDocumentFeedback, runProcedureDocumentFeedback, setProcedureDocumentFeedbackRating, setProcedureDocumentFeedbackTarget } from './procedure-document-feedback.service.js';
import { getProcedureDocumentFeedbackScheduler } from './procedure-document-feedback.scheduler.js';

const mocks = vi.hoisted(() => ({
  env: {
    PROCEDURE_DOCUMENT_FEEDBACK_ENABLED: 'true',
    PROCEDURE_DOCUMENT_FEEDBACK_CRON: '50 2 * * *',
    PROCEDURE_DOCUMENT_FEEDBACK_LOOKBACK_DAYS: 2,
    PROCEDURE_DOCUMENT_FEEDBACK_BATCH_LIMIT: 20,
  },
  candidates: vi.fn(), findDocument: vi.fn(), employees: vi.fn(), save: vi.fn(),
  text: vi.fn(), vision: vi.fn(), read: vi.fn(), ensureReady: vi.fn(), release: vi.fn(),
  warn: vi.fn(), schedule: vi.fn(), stop: vi.fn(),
  adopted: vi.fn(), findSeries: vi.fn(), findRevisions: vi.fn(), findFeedback: vi.fn(), findOptOut: vi.fn(), upsertRating: vi.fn(), deleteRating: vi.fn(), createOptOut: vi.fn(), deleteOptOut: vi.fn(),
}));

vi.mock('../../config/env.js', () => ({ env: mocks.env }));
vi.mock('../../lib/logger.js', () => ({ logger: { info: vi.fn(), warn: mocks.warn, error: vi.fn() } }));
vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    $queryRaw: mocks.candidates,
    $transaction: (work: (tx: unknown) => unknown) => work({ assemblyProcedureDocument: { findUnique: mocks.findDocument } }),
    employee: { findMany: mocks.employees },
    assemblyProcedureDocument: { findUnique: mocks.findSeries },
    assemblyProcedureDocumentRevision: { findMany: mocks.findRevisions },
    assemblyProcedureDocumentFeedback: { createMany: mocks.save, findFirst: mocks.findFeedback },
    assemblyProcedureDocumentFeedbackProposal: { findMany: mocks.adopted },
    assemblyProcedureDocumentFeedbackRating: { upsert: mocks.upsertRating, deleteMany: mocks.deleteRating },
    assemblyProcedureDocumentFeedbackOptOut: { findUnique: mocks.findOptOut, createMany: mocks.createOptOut, deleteMany: mocks.deleteOptOut },
  },
}));
vi.mock('../assembly-procedure-assets/index.js', () => ({ getAssemblyProcedureAssetStorage: () => ({ read: mocks.read }) }));
vi.mock('../inference/inference-runtime.js', () => ({
  buildInferenceRuntime: () => ({ createTextCompletionPort: () => ({ complete: mocks.text }) }),
  getInferenceRuntime: () => ({
    createVisionCompletionPort: () => ({ complete: mocks.vision }),
  }),
}));
vi.mock('../inference/runtime/get-local-llm-runtime-controller.js', () => ({
  getLocalLlmRuntimeController: () => ({ ensureReady: mocks.ensureReady, release: mocks.release }),
}));
vi.mock('node-cron', () => ({ default: { schedule: mocks.schedule } }));

const updatedAt = new Date('2026-11-26T02:00:00Z');
const candidate = { id: 'version-2', updatedAt };
const document = {
  name: '山田太郎の加工要領',
  updatedAt,
  revisionMetadata: { revisionRootId: 'root', revisionNumber: 2 },
  pages: [
    { pageIndex: 0, overlayElements: [{ kind: 'TEXT', text: '山田が加工する' }, { kind: 'TEXT', text: '太郎が確認する' }] },
    { pageIndex: 1, overlayElements: [{ kind: 'TEXT', text: '鈴木 花子が記録する' }] },
  ],
};
const run = () => runProcedureDocumentFeedback(new AbortController().signal);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.env.PROCEDURE_DOCUMENT_FEEDBACK_ENABLED = 'true';
  mocks.candidates.mockResolvedValue([candidate]);
  mocks.findDocument.mockResolvedValue(document);
  mocks.employees.mockResolvedValue([
    { displayName: '山田 太郎', lastName: '山田', firstName: '太郎' },
    { displayName: '鈴木 花子', lastName: '鈴木', firstName: '花子' },
  ]);
  mocks.adopted.mockResolvedValue([]);
  mocks.save.mockResolvedValue({ count: 1 });
  mocks.text.mockResolvedValue({ rawText: '{"questions":["加工原点の確認は？"]}' });
});

describe('夜間の要領書への感想', () => {
  it('フラグが無効ならスケジュールも処理も起動しない', async () => {
    mocks.env.PROCEDURE_DOCUMENT_FEEDBACK_ENABLED = 'false';
    getProcedureDocumentFeedbackScheduler().start();
    await expect(run()).resolves.toEqual({ selected: 0, saved: 0 });
    expect(mocks.schedule).not.toHaveBeenCalled();
    expect(mocks.candidates).not.toHaveBeenCalled();
    expect(mocks.text).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('稼働中に重複して起動せず、停止時に処理を待つ', async () => {
    mocks.schedule.mockReturnValue({ stop: mocks.stop });
    const scheduler = getProcedureDocumentFeedbackScheduler();
    scheduler.start();
    scheduler.start();
    expect(mocks.schedule).toHaveBeenCalledExactlyOnceWith('50 2 * * *', expect.any(Function), { timezone: 'Asia/Tokyo' });
    const tick = mocks.schedule.mock.calls[0]![1] as () => void;
    try {
      tick();
      tick();
      expect(mocks.candidates).toHaveBeenCalledOnce();
    } finally {
      await scheduler.stop();
    }
    expect(mocks.stop).toHaveBeenCalledOnce();
  });

  it('写真は3枚までJPEGで読み、入力と保存する感想の両方で従業員名を置き換える', async () => {
    const images = Array.from({ length: 4 }, (_, index) => ({ kind: 'IMAGE', asset: { storageKey: `asset-${index}` } }));
    mocks.findDocument.mockResolvedValue({ ...document, pages: [...document.pages, { pageIndex: 2, overlayElements: images }] });
    mocks.read.mockResolvedValue(await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer());
    mocks.vision.mockResolvedValue({ rawText: '・鈴木花子のメモと山田 太郎の印' });
    mocks.text.mockResolvedValue({ rawText: '\x60\x60\x60json\n' + JSON.stringify({
      questions: [' ', 42, '山田 太郎が担当？', '花子が記録？', '3', '4', '5', '6', '7'],
      missing: 'invalid', unclear: ['鈴木の欄'], ideas: ['太郎の手順'],
    }) + '\n\x60\x60\x60' });

    await expect(run()).resolves.toEqual({ selected: 1, saved: 1 });

    expect(mocks.read).toHaveBeenCalledTimes(3);
    expect(mocks.vision).toHaveBeenCalledTimes(3);
    const photo = mocks.vision.mock.calls[0]![0];
    expect(photo.mimeType).toBe('image/jpeg');
    expect((await sharp(photo.imageBytes).metadata()).format).toBe('jpeg');
    expect(photo.userText).not.toMatch(/山田|太郎|鈴木|花子/);
    const request = mocks.text.mock.calls[0]![0];
    expect(request).toMatchObject({ useCase: 'business_hermes', jsonOutput: true, enableThinking: false });
    const prompt = request.messages[1].content;
    expect(prompt).not.toMatch(/山田|太郎|鈴木|花子/);
    expect(prompt).toContain('文書名: 作業者Aの加工要領');
    expect(prompt).toContain('=== 専門知識(機械加工・段取り・組立・検査と、手順書の作り方)\n[R1 初品加工の流れと、各段で決めて書き残すこと]');
    expect(prompt).toContain('1ページ目\n作業者Aが加工する\n作業者Aが確認する\n\n2ページ目\n作業者Bが記録する');
    expect(prompt).toContain('3ページ目の写真 1\n・作業者Bのメモと作業者Aの印');
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith({
      data: {
        documentId: candidate.id, revisionRootId: 'root', revisionNumber: 2, sourceUpdatedAt: updatedAt,
        questions: ['作業者Aが担当？', '作業者Bが記録？', '3', '4', '5', '6'],
        missing: [], unclear: ['作業者Bの欄'], ideas: ['作業者Aの手順'],
        modelInput: expect.stringMatching(/^文書名: 作業者Aの加工要領\n\n=== 文書の文字\(ページごと\)\n1ページ目[\s\S]*3ページ目の写真 1\n・作業者Bのメモと作業者Aの印/),
        promptVersion: '4ec8977c7ffb',
      },
      skipDuplicates: true,
    });
    expect(mocks.ensureReady).toHaveBeenCalledExactlyOnceWith('business_hermes');
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith('business_hermes');
  });

  it.each(['{"questions": }', '{"questions":[null,"  "]}'])('使えない応答 %s を飛ばして次の文書を保存する', async rawText => {
    mocks.candidates.mockResolvedValue([candidate, { id: 'legacy', updatedAt }]);
    mocks.findDocument.mockResolvedValueOnce(document).mockResolvedValueOnce({ ...document, revisionMetadata: null });
    mocks.text.mockResolvedValueOnce({ rawText });
    await expect(run()).resolves.toEqual({ selected: 2, saved: 1 });
    expect(mocks.save).toHaveBeenCalledOnce();
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      documentId: 'legacy', revisionRootId: 'legacy', revisionNumber: 1,
    }) }));
    expect(mocks.warn).toHaveBeenCalledWith({ documentId: candidate.id }, 'procedure_document_feedback_unusable_response');
    expect(mocks.release).toHaveBeenCalledTimes(2);
  });

  it('AI呼び出しが失敗した文書の実行枠を解放し、次の文書を保存する', async () => {
    mocks.candidates.mockResolvedValue([candidate, { id: 'next', updatedAt }]);
    mocks.text.mockRejectedValueOnce(new Error('offline'));
    await expect(run()).resolves.toEqual({ selected: 2, saved: 1 });
    expect(mocks.save).toHaveBeenCalledOnce();
    expect(mocks.release).toHaveBeenCalledTimes(2);
  });

  it('採用済みの文を決定順に専門知識へ足し、その版を保存する', async () => {
    mocks.adopted.mockResolvedValue([{ additions: ['採用した知識その1。'] }, { additions: ['採用した知識その2。'] }]);
    await run();
    expect(mocks.adopted).toHaveBeenCalledWith({
      where: { status: 'ADOPTED' }, orderBy: [{ decidedAt: 'asc' }, { id: 'asc' }], select: { additions: true },
    });
    expect(mocks.text.mock.calls[0]![0].messages[1].content).toContain('採用した知識その1。\n採用した知識その2。\n\n=== 文書の文字');
    expect(mocks.save.mock.calls[0]![0].data.promptVersion).not.toBe('4ec8977c7ffb');
  });

  it('候補が無ければ従業員やAIにアクセスしない', async () => {
    mocks.candidates.mockResolvedValue([]);
    await expect(run()).resolves.toEqual({ selected: 0, saved: 0 });
    expect(mocks.employees).not.toHaveBeenCalled();
    expect(mocks.ensureReady).not.toHaveBeenCalled();
  });

  it('夜に読む対象の切り替え: しないで行を作り、するで消し、取得でも返す', async () => {
    mocks.findSeries.mockResolvedValue({ id: 'version-2' });
    mocks.findRevisions.mockResolvedValue([{ documentId: 'version-2', revisionRootId: 'root' }]);
    mocks.findFeedback.mockResolvedValue(null);
    mocks.findOptOut.mockResolvedValue({ revisionRootId: 'root' });
    await expect(setProcedureDocumentFeedbackTarget('version-2', false)).resolves.toEqual({ feedback: null, nightlyTarget: false });
    expect(mocks.createOptOut).toHaveBeenCalledWith({ data: { revisionRootId: 'root' }, skipDuplicates: true });

    mocks.findOptOut.mockResolvedValue(null);
    await expect(setProcedureDocumentFeedbackTarget('version-2', true)).resolves.toEqual({ feedback: null, nightlyTarget: true });
    expect(mocks.deleteOptOut).toHaveBeenCalledWith({ where: { revisionRootId: 'root' } });
    await expect(getProcedureDocumentFeedback('version-2')).resolves.toEqual({ feedback: null, nightlyTarget: true });
  });

  it('感想の評価: 付ける・消す、別の系列の感想は404、範囲外は400、確かめた後に消えた感想は404', async () => {
    mocks.findSeries.mockResolvedValue({ id: 'version-2' });
    mocks.findRevisions.mockResolvedValue([{ documentId: 'version-2', revisionRootId: 'root' }]);
    mocks.findOptOut.mockResolvedValue(null);
    const sections = { questions: ['q1'], missing: [], unclear: [], ideas: [] };
    mocks.findFeedback.mockResolvedValue({ id: 'f1', ratings: [], ...sections, revisionNumber: 1, createdAt: updatedAt });
    const request = { feedbackId: 'f1', section: 'questions', itemIndex: 0, verdict: 'useful' } as const;

    await setProcedureDocumentFeedbackRating('version-2', request);
    expect(mocks.findFeedback).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'f1', revisionRootId: 'root' } }));
    expect(mocks.upsertRating).toHaveBeenCalledWith({
      where: { feedbackId_section_itemIndex: { feedbackId: 'f1', section: 'questions', itemIndex: 0 } },
      create: { feedbackId: 'f1', section: 'questions', itemIndex: 0, verdict: 'useful' },
      update: { verdict: 'useful' },
    });

    await setProcedureDocumentFeedbackRating('version-2', { ...request, verdict: null });
    expect(mocks.deleteRating).toHaveBeenCalledWith({ where: { feedbackId: 'f1', section: 'questions', itemIndex: 0 } });

    await expect(setProcedureDocumentFeedbackRating('version-2', { ...request, itemIndex: 1 })).rejects.toMatchObject({ statusCode: 400 });
    mocks.upsertRating.mockRejectedValueOnce(Object.assign(new Error('fk'), { code: 'P2003' }));
    await expect(setProcedureDocumentFeedbackRating('version-2', request)).rejects.toMatchObject({ statusCode: 404 });
    mocks.findFeedback.mockResolvedValue(null);
    await expect(setProcedureDocumentFeedbackRating('version-2', request)).rejects.toMatchObject({ statusCode: 404 });
  });
});
