import cron from 'node-cron';

import { logger } from '../../lib/logger.js';
import { InferenceDeferredError } from '../inference/ports/text-completion.port.js';
import { KioskDocumentAlertService } from './kiosk-document-alert.service.js';
import { withDocumentSummaryOnDemandRuntime } from './kiosk-document-summary-on-demand-runtime.js';
import { PrismaKioskDocumentRepository } from './adapters/prisma-kiosk-document.repository.js';
import { createDefaultKioskDocumentProcessingService } from './kiosk-document-processing.factory.js';
import { KioskDocumentProcessingService } from './kiosk-document-processing.service.js';
import { KioskDocumentService } from './kiosk-document.service.js';
import { PdfStorageFileStoreAdapter } from './adapters/pdf-storage-file-store.adapter.js';
import { PdfStorageRenderAdapter } from './adapters/pdf-storage-render.adapter.js';

const DEFAULT_SCHEDULE = process.env.KIOSK_DOCUMENT_OCR_CRON || '30 2 * * *';
const DEFAULT_BATCH_SIZE = parseInt(process.env.KIOSK_DOCUMENT_OCR_BATCH_SIZE || '100', 10);

export class KioskDocumentOcrScheduler {
  private task: cron.ScheduledTask | null = null;
  private running = false;
  private retryTimer: NodeJS.Timeout | null = null;
  private readonly service: KioskDocumentService;
  private readonly processingService: KioskDocumentProcessingService;
  private readonly alertService: KioskDocumentAlertService;

  constructor(
    service?: KioskDocumentService,
    processingService?: KioskDocumentProcessingService,
    alertService?: KioskDocumentAlertService
  ) {
    this.service =
      service ??
      new KioskDocumentService(
        new PrismaKioskDocumentRepository(),
        new PdfStorageFileStoreAdapter(),
        new PdfStorageRenderAdapter()
      );
    this.processingService =
      processingService ?? createDefaultKioskDocumentProcessingService(new PrismaKioskDocumentRepository());
    this.alertService = alertService ?? new KioskDocumentAlertService();
  }

  async start(): Promise<void> {
    if (this.task) return;
    if (!cron.validate(DEFAULT_SCHEDULE)) {
      logger.warn({ schedule: DEFAULT_SCHEDULE }, '[KioskDocumentOcrScheduler] invalid cron, skip start');
      return;
    }
    this.task = cron.schedule(
      DEFAULT_SCHEDULE,
      () => this.runScheduled(),
      { timezone: 'Asia/Tokyo', scheduled: true }
    );
  }

  private async runScheduled(): Promise<void> {
    await this.runOnce().catch(async (error) => {
      if (error instanceof InferenceDeferredError) return this.scheduleRetry();
      logger.error({ err: error }, '[KioskDocumentOcrScheduler] run failed');
      await this.alertService.notifyBatchFailure(error instanceof Error ? error.message : String(error));
    });
  }

  private scheduleRetry(): void {
    this.clearRetry();
    if (!this.task) return;
    // 業務の番が来てから5分は確実に使えるので、60秒ごとに確かめれば間に合う。
    // 手動実行と重なったときは、やり直しの予定を失わないように次へ回す。
    this.retryTimer = setTimeout(() => (this.running ? this.scheduleRetry() : void this.runScheduled()), 60_000);
    this.retryTimer.unref();
  }

  private clearRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  stop(): void {
    this.clearRetry();
    this.task?.stop();
    this.task = null;
  }

  async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;

    try {
      // 処理するものが無い夜は、DGX を起こさず、使用中の順番にも並ばない。
      const pending = await this.service.listPendingProcessing(DEFAULT_BATCH_SIZE);
      if (pending.length === 0) return;
      await withDocumentSummaryOnDemandRuntime(async () => {
        for (const doc of pending) {
          try {
            // FIFO / 1並列
            // eslint-disable-next-line no-await-in-loop
            await this.processingService.processDocumentById(doc.id, { maxRetry: 1 });
          } catch (error) {
            if (error instanceof InferenceDeferredError) throw error;
            logger.warn({ err: error, documentId: doc.id }, '[KioskDocumentOcrScheduler] document process failed');
            // eslint-disable-next-line no-await-in-loop
            await this.alertService.notifyPermanentFailure(doc.id, error instanceof Error ? error.message : String(error));
          }
        }
      });
    } finally {
      this.running = false;
    }
  }
}

let instance: KioskDocumentOcrScheduler | null = null;

export function getKioskDocumentOcrScheduler(): KioskDocumentOcrScheduler {
  if (!instance) {
    instance = new KioskDocumentOcrScheduler();
  }
  return instance;
}
