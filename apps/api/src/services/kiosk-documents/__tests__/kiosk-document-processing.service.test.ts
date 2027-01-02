import { describe, expect, it, vi } from 'vitest';

import { InferenceDeferredError } from '../../inference/ports/text-completion.port.js';
import { OpenAiCompatibleDocumentSummaryInferenceAdapter } from '../adapters/openai-document-summary-inference.adapter.js';
import { KioskDocumentOcrScheduler } from '../kiosk-document-ocr.scheduler.js';
import { KioskDocumentProcessingService } from '../kiosk-document-processing.service.js';
import type { KioskDocumentRepositoryPort } from '../ports/kiosk-document-repository.port.js';
import type { DocumentTextExtractorPort } from '../ports/document-text-extractor.port.js';
import type { OcrEnginePort } from '../ports/ocr-engine.port.js';
import type { MetadataLabelerPort } from '../ports/metadata-labeler.port.js';
import type { DocumentSearchIndexerPort } from '../ports/document-search-indexer.port.js';

const cronRuns = vi.hoisted(() => [] as Array<() => Promise<void>>);
const withRuntime = vi.hoisted(() => vi.fn((run: () => Promise<unknown>) => run()));
vi.mock('../kiosk-document-summary-on-demand-runtime.js', () => ({ withDocumentSummaryOnDemandRuntime: withRuntime }));
vi.mock('node-cron', () => ({
  default: { validate: () => true, schedule: (_: string, run: () => Promise<void>) => { cronRuns.push(run); return { stop: vi.fn() }; } },
}));

function createRepoStub(): KioskDocumentRepositoryPort {
  const doc = {
    id: '11111111-1111-1111-1111-111111111111',
    title: '元タイトル',
    displayTitle: null,
    filePath: '/tmp/test.pdf',
    confirmedFhincd: null,
    confirmedDrawingNumber: null,
    confirmedProcessName: null,
    confirmedResourceCd: null,
    documentCategory: null,
  } as Awaited<ReturnType<KioskDocumentRepositoryPort['findById']>> extends Promise<infer T> ? T : never;

  return {
    create: vi.fn(),
    findById: vi.fn(async () => doc),
    findByGmailDedupeKey: vi.fn(),
    findByGmailLogicalKey: vi.fn(),
    list: vi.fn(),
    listPendingProcessing: vi.fn(),
    delete: vi.fn(),
    update: vi.fn(async (_id, data) => ({ ...doc, ...data })),
    createMetadataHistory: vi.fn(),
  };
}

describe('KioskDocumentProcessingService', () => {
  it('stores raw extracted text while labeling with normalized text', async () => {
    const repo = createRepoStub();
    const textExtractor: DocumentTextExtractorPort = {
      extractText: vi.fn(async () => ({ text: 'ＦＨＩＮＣＤ ZX98\n研削' })),
    };
    const ocrEngine: OcrEnginePort = {
      runOcr: vi.fn(async () => ({ text: '', engine: 'NDLOCR-Lite' })),
    };
    const labeler: MetadataLabelerPort = {
      labelFromText: vi.fn(async () => ({
        candidates: { fhincd: 'zx98', processName: '研削' },
        confidence: { fhincd: 0.99, processName: 0.96 },
        suggestedDisplayTitle: 'ZX98 - 研削',
      })),
    };
    const indexer: DocumentSearchIndexerPort = {
      refreshDocumentIndex: vi.fn(async () => {}),
    };

    const service = new KioskDocumentProcessingService(repo, textExtractor, ocrEngine, labeler, indexer, undefined);
    await service.processDocumentById('11111111-1111-1111-1111-111111111111');

    expect(labeler.labelFromText).toHaveBeenCalledWith('fhincd zx98 研削');
    expect(repo.update).toHaveBeenCalledWith(
      '11111111-1111-1111-1111-111111111111',
      expect.objectContaining({
        extractedText: 'ＦＨＩＮＣＤ ZX98\n研削',
        confirmedFhincd: 'zx98',
        confirmedProcessName: '研削',
      })
    );
  });

  it('does not apply document timeout wrapper to OCR engine execution', async () => {
    const repo = createRepoStub();
    const textExtractor: DocumentTextExtractorPort = {
      extractText: vi.fn(async () => ({ text: '' })),
    };
    const ocrEngine: OcrEnginePort = {
      runOcr: vi.fn(
        async () =>
          await new Promise((resolve) =>
            setTimeout(() => resolve({ text: 'OCR結果', engine: 'NDLOCR-Lite' }), 20),
          ),
      ),
    };
    const labeler: MetadataLabelerPort = {
      labelFromText: vi.fn(async () => ({
        candidates: {},
        confidence: {},
        suggestedDisplayTitle: null,
      })),
    };
    const indexer: DocumentSearchIndexerPort = {
      refreshDocumentIndex: vi.fn(async () => {}),
    };

    const service = new KioskDocumentProcessingService(repo, textExtractor, ocrEngine, labeler, indexer, undefined);
    await expect(
      service.processDocumentById('11111111-1111-1111-1111-111111111111', { timeoutMs: 1 }),
    ).resolves.toBeUndefined();

    expect(ocrEngine.runOcr).toHaveBeenCalledWith('/tmp/test.pdf');
    expect(repo.update).toHaveBeenCalledWith(
      '11111111-1111-1111-1111-111111111111',
      expect.objectContaining({
        extractedText: 'OCR結果',
        ocrEngine: 'NDLOCR-Lite',
        ocrStatus: 'COMPLETED',
      }),
    );
  });

  it('uses LLM summary in candidate1 when inference port returns text', async () => {
    const repo = createRepoStub();
    const textExtractor: DocumentTextExtractorPort = {
      extractText: vi.fn(async () => ({ text: '目的：検査を実施する。詳細は後述。'.repeat(3) })),
    };
    const ocrEngine: OcrEnginePort = {
      runOcr: vi.fn(async () => ({ text: '', engine: 'NDLOCR-Lite' })),
    };
    const labeler: MetadataLabelerPort = {
      labelFromText: vi.fn(async () => ({
        candidates: {},
        confidence: {},
        suggestedDisplayTitle: null,
      })),
    };
    const indexer: DocumentSearchIndexerPort = {
      refreshDocumentIndex: vi.fn(async () => {}),
    };
    const summaryInference = {
      trySummarize: vi.fn(async () => '推論による短い要約'),
    };

    const service = new KioskDocumentProcessingService(
      repo,
      textExtractor,
      ocrEngine,
      labeler,
      indexer,
      summaryInference,
    );
    await service.processDocumentById('11111111-1111-1111-1111-111111111111');

    expect(summaryInference.trySummarize).toHaveBeenCalled();
    const updateCall = vi.mocked(repo.update).mock.calls.find((c) => c[1].ocrStatus === 'COMPLETED');
    expect(updateCall?.[1]).toMatchObject({
      summaryCandidate1: '推論による短い要約',
      ocrStatus: 'COMPLETED',
    });
  });

  it.each([
    { labelCategory: '図面', expected: '手動分類' },
    { labelCategory: undefined, expected: '手動分類' },
  ])('preserves existing documentCategory on reprocess when labeler returns $labelCategory', async ({ labelCategory, expected }) => {
    const repo = createRepoStub();
    Object.assign((await repo.findById('doc'))!, { documentCategory: '手動分類' });
    const service = new KioskDocumentProcessingService(
      repo,
      { extractText: vi.fn(async () => ({ text: '本文テキスト' })) },
      { runOcr: vi.fn(async () => ({ text: '', engine: 'NDLOCR-Lite' })) },
      {
        labelFromText: vi.fn(async () => ({
          candidates: { documentCategory: labelCategory },
          confidence: {},
          suggestedDisplayTitle: null,
        })),
      },
      { refreshDocumentIndex: vi.fn(async () => {}) },
      undefined,
    );

    await service.processDocumentById('11111111-1111-1111-1111-111111111111');

    const updateCall = vi.mocked(repo.update).mock.calls.find((c) => c[1].ocrStatus === 'COMPLETED');
    expect(updateCall?.[1]).toMatchObject({ documentCategory: expected });
  });

  it('populates documentCategory from labeler when previous documentCategory is null', async () => {
    const repo = createRepoStub();
    const service = new KioskDocumentProcessingService(
      repo,
      { extractText: vi.fn(async () => ({ text: '本文テキスト' })) },
      { runOcr: vi.fn(async () => ({ text: '', engine: 'NDLOCR-Lite' })) },
      {
        labelFromText: vi.fn(async () => ({
          candidates: { documentCategory: '図面' },
          confidence: {},
          suggestedDisplayTitle: null,
        })),
      },
      { refreshDocumentIndex: vi.fn(async () => {}) },
      undefined,
    );

    await service.processDocumentById('11111111-1111-1111-1111-111111111111');

    const updateCall = vi.mocked(repo.update).mock.calls.find((c) => c[1].ocrStatus === 'COMPLETED');
    expect(updateCall?.[1]).toMatchObject({ documentCategory: '図面' });
  });

  it('preserves documentCategory manually updated while reprocessing is in flight via updateLocked', async () => {
    const repo = createRepoStub();
    const latestDoc = { ...(await repo.findById('doc'))!, documentCategory: null as string | null };
    let savedData: Record<string, unknown> | undefined;
    repo.updateLocked = vi.fn(async (_id, buildData) => {
      const data = buildData(latestDoc);
      savedData = data as Record<string, unknown>;
      return { ...latestDoc, ...data } as never;
    });

    const service = new KioskDocumentProcessingService(
      repo,
      {
        extractText: vi.fn(async () => {
          // 再処理の実行中に別リクエストで手動分類が保存された状況を再現する
          latestDoc.documentCategory = '処理中に設定した分類';
          return { text: '本文テキスト' };
        }),
      },
      { runOcr: vi.fn(async () => ({ text: '', engine: 'NDLOCR-Lite' })) },
      {
        labelFromText: vi.fn(async () => ({
          candidates: { documentCategory: '図面' },
          confidence: {},
          suggestedDisplayTitle: null,
        })),
      },
      { refreshDocumentIndex: vi.fn(async () => {}) },
      undefined,
    );

    await service.processDocumentById('11111111-1111-1111-1111-111111111111');

    expect(repo.updateLocked).toHaveBeenCalledTimes(1);
    expect(savedData).toMatchObject({
      ocrStatus: 'COMPLETED',
      documentCategory: '処理中に設定した分類',
    });
  });
});

describe('while the DGX is in other use', () => {
  it.each(['PENDING', 'PROCESSING'])('restores %s as waiting instead of completing or failing', async (ocrStatus) => {
    const repo = createRepoStub();
    const before = { ocrStatus, ocrStartedAt: null, ocrFinishedAt: null, ocrFailureReason: null };
    Object.assign((await repo.findById('doc'))!, before);
    const complete = vi.fn().mockRejectedValue(new InferenceDeferredError());
    const service = new KioskDocumentProcessingService(
      repo,
      { extractText: vi.fn(async () => ({ text: '研削の手順を説明する要領書の本文です。順番に作業してください。' })) },
      { runOcr: vi.fn() },
      { labelFromText: vi.fn(async () => ({ candidates: {}, confidence: {} })) },
      { refreshDocumentIndex: vi.fn() },
      new OpenAiCompatibleDocumentSummaryInferenceAdapter({ complete })
    );

    await expect(service.processDocumentById('doc', { maxRetry: 1 })).rejects.toBeInstanceOf(InferenceDeferredError);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(repo.update).toHaveBeenCalledTimes(2);
    expect(repo.update).toHaveBeenLastCalledWith('doc', { ...before, ocrStatus: 'PENDING' });
  });

  it('retries the nightly run after 60 seconds until stopped', async () => {
    vi.useFakeTimers();
    try {
      const listPendingProcessing = vi.fn(async () => [{ id: 'a' }, { id: 'b' }]);
      const processDocumentById = vi.fn().mockRejectedValue(new InferenceDeferredError());
      const alerts = { notifyBatchFailure: vi.fn(), notifyPermanentFailure: vi.fn() };
      const scheduler = new KioskDocumentOcrScheduler(
        { listPendingProcessing } as never, { processDocumentById } as never, alerts as never
      );
      await scheduler.start();
      await cronRuns.at(-1)!();
      expect(processDocumentById).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(processDocumentById).toHaveBeenCalledTimes(2);
      scheduler.stop();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(processDocumentById).toHaveBeenCalledTimes(2);
      expect(alerts.notifyBatchFailure).not.toHaveBeenCalled();
      expect(alerts.notifyPermanentFailure).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('does not wake the DGX when there is nothing to process', async () => {
    withRuntime.mockClear();
    await new KioskDocumentOcrScheduler({ listPendingProcessing: vi.fn(async () => []) } as never, {} as never, {} as never).runOnce();
    expect(withRuntime).not.toHaveBeenCalled();
  });
});
