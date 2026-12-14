import type { StorageProvider } from '../backup/storage/storage-provider.interface.js';
import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { isEmptyCsvBuffer } from './csv-empty-content.js';
import { CsvDashboardIngestor } from './csv-dashboard-ingestor.js';
import { CsvDashboardStorage } from '../../lib/csv-dashboard-storage.js';
import { CsvDashboardSourceService } from './csv-dashboard-source.service.js';
import { NoMatchingMessageError } from '../backup/storage/gmail-storage.provider.js';
import { MEASURING_INSTRUMENT_LOANS_DASHBOARD_ID } from '../measuring-instruments/constants.js';
import { MeasuringInstrumentLoanEventService } from '../measuring-instruments/measuring-instrument-loan-event.service.js';
import { PrismaCsvImportSubjectPatternProvider } from '../imports/csv-import-subject-pattern.provider.js';
import { GmailUnifiedMailboxFetcher } from '../backup/gmail-unified-mailbox-fetcher.js';
import { CsvErrorDispositionPolicy } from './csv-error-disposition-policy.js';
import { BATCH_POST_INGEST_DASHBOARD_IDS, CsvDashboardPostIngestService } from './csv-dashboard-post-ingest.service.js';
import { withCsvDashboardIngestLock } from './csv-dashboard-ingest-lock.js';
import {
  ensureProductionScheduleSeibanMachineNameSupplementDashboard,
} from '../production-schedule/seiban-machine-name-supplement-dashboard.definition.js';
import { ensureProductionScheduleOrderSupplementDashboard } from '../production-schedule/order-supplement-dashboard.definition.js';
import { ensureProductionScheduleCustomerScawDashboard } from '../production-schedule/customer-scaw-dashboard.definition.js';
import { ensureProductionScheduleFkobainoDashboard } from '../production-schedule/fkobaino-dashboard.definition.js';
import { ensureProductionScheduleFkojunstStatusMailDashboard } from '../production-schedule/fkojunst-status-mail-dashboard.definition.js';
import {
  PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID,
  PRODUCTION_SCHEDULE_FKOBAINO_DASHBOARD_ID,
  PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID,
  PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID,
  PRODUCTION_SCHEDULE_SEIBAN_MACHINE_NAME_SUPPLEMENT_DASHBOARD_ID,
} from '../production-schedule/constants.js';
import { RIGGING_SLINGS_INSPECTION_POWERAPPS_DASHBOARD_ID } from '../rigging/constants.js';
import { ensureRiggingSlingsInspectionPowerappsDashboard } from '../rigging/slings-inspection-powerapps-dashboard.definition.js';
import {
  isItemInventoryGmailSubject,
  isProcedureMaterialGmailSubject,
  isWorkInstructionGmailSubject,
} from '../gmail/gmail-subject-reservation.policy.js';
import { ensureScawStfutekigoDashboard } from '../scaw-stfutekigo/dashboard.definition.js';
import {
  SCAW_STFUTEKIGO_DASHBOARD_ID,
  SCAW_STFUTEKIGO_SUBJECT_PATTERN,
} from '../scaw-stfutekigo/constants.js';

export type CsvDashboardIngestResult = {
  rowsProcessed: number;
  rowsAdded: number;
  rowsSkipped: number;
  debug?: {
    provider: string;
    bufferResultsCount: number;
    downloadedMessageIdSuffixes: string[];
    postProcessedMessageIdSuffixes: string[];
    failedMessageIdSuffixes: string[];
    postProcessErrorByMessageIdSuffix?: Record<string, { step: 'markAsRead' | 'trashMessage'; error: string }>;
    disposedMessageIdSuffixes?: string[];
    skippedEmptyMessageIdSuffixes?: string[];
    disposeReasonByMessageIdSuffix?: Record<string, string>;
    postProcessStateByMessageIdSuffix?: Record<string, 'completed' | 'skipped_empty' | 'disposed_non_retriable' | 'failed'>;
    canPostProcessGmail: boolean;
  };
};

export class CsvDashboardImportService {
  private sourceService = new CsvDashboardSourceService();
  private ingestor = new CsvDashboardIngestor();
  private measuringInstrumentLoanEventService = new MeasuringInstrumentLoanEventService();
  private subjectPatternProvider = new PrismaCsvImportSubjectPatternProvider();
  private unifiedMailboxFetcher = new GmailUnifiedMailboxFetcher();
  private errorDispositionPolicy = new CsvErrorDispositionPolicy();
  private postIngestService = new CsvDashboardPostIngestService();

  private static readonly INGEST_AUDIT_PREFIX = '[ingest-audit]';

  private static canFetchUnifiedMailbox(
    storageProvider: StorageProvider
  ): storageProvider is StorageProvider & {
    downloadAllBySubjectPatterns: (
      subjectPatterns: string[]
    ) => Promise<
      Record<string, Array<{ buffer: Buffer; messageId: string; messageSubject: string; receivedAt?: Date | null }>>
    >;
  } {
    return typeof (storageProvider as { downloadAllBySubjectPatterns?: unknown }).downloadAllBySubjectPatterns === 'function';
  }

  private static canPostProcessGmail(storageProvider: StorageProvider): storageProvider is StorageProvider & {
    markAsRead: (messageId: string) => Promise<void>;
    trashMessage: (messageId: string) => Promise<void>;
  } {
    const provider = storageProvider as StorageProvider & {
      markAsRead?: (messageId: string) => Promise<void>;
      trashMessage?: (messageId: string) => Promise<void>;
    };
    return typeof provider.markAsRead === 'function' && typeof provider.trashMessage === 'function';
  }

  private async resolveSubjectPatterns(dashboardId: string, legacyPattern?: string): Promise<string[]> {
    const patterns = await this.subjectPatternProvider.listEnabledPatterns({
      importType: 'csvDashboards',
      dashboardId,
    });
    const candidates = patterns.filter((p) => p.trim().length > 0);
    const legacy = legacyPattern?.trim();
    if (legacy && !candidates.includes(legacy)) {
      candidates.push(legacy);
    }
    return candidates;
  }

  private async appendIngestRunAudit(params: {
    dashboardId: string;
    messageId?: string;
    postProcessState: 'completed' | 'skipped_empty' | 'disposed_non_retriable' | 'failed';
    reason?: string;
  }): Promise<void> {
    if (!params.messageId) return;
    const latestRun = await prisma.csvDashboardIngestRun.findFirst({
      where: {
        csvDashboardId: params.dashboardId,
        messageId: params.messageId,
      },
      orderBy: { startedAt: 'desc' },
      select: { id: true, errorMessage: true },
    });
    if (!latestRun) return;
    const nextMessage = CsvDashboardImportService.mergeAuditMessage({
      currentErrorMessage: latestRun.errorMessage,
      postProcessState: params.postProcessState,
      reason: params.reason,
    });
    await prisma.csvDashboardIngestRun.update({
      where: { id: latestRun.id },
      data: { errorMessage: nextMessage },
    });
  }

  private async recordEmptyCsvIngestRun(params: {
    dashboardId: string;
    messageId?: string;
    messageSubject?: string;
    receivedAt?: Date | null;
  }): Promise<void> {
    await prisma.csvDashboardIngestRun.create({
      data: {
        csvDashboardId: params.dashboardId,
        status: 'COMPLETED',
        messageId: params.messageId ?? null,
        messageSubject: params.messageSubject ?? null,
        csvFilePath: null,
        sourceReceivedAt: params.receivedAt ?? null,
        rowsProcessed: 0,
        rowsAdded: 0,
        rowsSkipped: 0,
        completedAt: new Date(),
        errorMessage: CsvDashboardImportService.mergeAuditMessage({
          currentErrorMessage: null,
          postProcessState: 'skipped_empty',
          reason: 'empty CSV (no header row, no data rows)',
        }),
      },
    });
  }

  private async ensureFixedDashboardIfNeeded(dashboardId: string): Promise<void> {
    if (dashboardId === PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID) {
      await ensureProductionScheduleOrderSupplementDashboard(prisma);
      return;
    }

    if (dashboardId === PRODUCTION_SCHEDULE_SEIBAN_MACHINE_NAME_SUPPLEMENT_DASHBOARD_ID) {
      await ensureProductionScheduleSeibanMachineNameSupplementDashboard(prisma);
      return;
    }

    if (dashboardId === PRODUCTION_SCHEDULE_CUSTOMER_SCAW_DASHBOARD_ID) {
      await ensureProductionScheduleCustomerScawDashboard(prisma);
      return;
    }

    if (dashboardId === PRODUCTION_SCHEDULE_FKOBAINO_DASHBOARD_ID) {
      await ensureProductionScheduleFkobainoDashboard(prisma);
      return;
    }

    if (dashboardId === PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID) {
      await ensureProductionScheduleFkojunstStatusMailDashboard(prisma);
      return;
    }

    if (dashboardId === RIGGING_SLINGS_INSPECTION_POWERAPPS_DASHBOARD_ID) {
      await ensureRiggingSlingsInspectionPowerappsDashboard(prisma);
      return;
    }

    if (dashboardId === SCAW_STFUTEKIGO_DASHBOARD_ID) {
      await ensureScawStfutekigoDashboard(prisma);
    }
  }

  private static mergeAuditMessage(params: {
    currentErrorMessage: string | null;
    postProcessState: 'completed' | 'skipped_empty' | 'disposed_non_retriable' | 'failed';
    reason?: string;
  }): string {
    const auditLine = `${CsvDashboardImportService.INGEST_AUDIT_PREFIX} postProcessState=${params.postProcessState}${
      params.reason ? ` reason=${params.reason}` : ''
    }`;
    const current = params.currentErrorMessage?.trim();
    if (!current) return auditLine;
    const lines = current
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith(CsvDashboardImportService.INGEST_AUDIT_PREFIX));
    lines.push(auditLine);
    return lines.join('\n');
  }

  /**
   * csvDashboardsターゲット群を取り込み、dashboardId -> 結果 を返す。
   * - ダッシュボード不存在/無効/gmailSubjectPattern未設定は安全側でスキップ（ログのみ）
   */
  async ingestTargets(params: {
    provider: string;
    storageProvider: StorageProvider;
    dashboardIds: string[];
  }): Promise<Record<string, CsvDashboardIngestResult>> {
    const { provider, storageProvider, dashboardIds } = params;
    const results: Record<string, CsvDashboardIngestResult> = {};

    const dashboardSubjects = new Map<string, string[]>();
    const unifiedPatternSet = new Set<string>();
    for (const dashboardId of dashboardIds) {
      await this.ensureFixedDashboardIfNeeded(dashboardId);
      const dashboard = await prisma.csvDashboard.findUnique({ where: { id: dashboardId } });
      if (!dashboard || !dashboard.enabled) {
        continue;
      }
      const legacyPattern = (dashboard as unknown as { gmailSubjectPattern?: string | null }).gmailSubjectPattern;
      const subjectPatterns = await this.resolveSubjectPatterns(dashboardId, legacyPattern ?? undefined);
      dashboardSubjects.set(dashboardId, subjectPatterns);
      subjectPatterns.forEach((pattern) => unifiedPatternSet.add(pattern));
    }

    const unifiedResultsByPattern: Record<
      string,
      Array<{ buffer: Buffer; messageId: string; messageSubject: string; receivedAt?: Date | null }>
    > = {};
    if (
      provider === 'gmail' &&
      CsvDashboardImportService.canFetchUnifiedMailbox(storageProvider) &&
      unifiedPatternSet.size > 0
    ) {
      try {
        Object.assign(
          unifiedResultsByPattern,
          await this.unifiedMailboxFetcher.fetchBySubjectPatterns(storageProvider, Array.from(unifiedPatternSet))
        );
      } catch (error) {
        if (!(error instanceof NoMatchingMessageError)) {
          throw error;
        }
      }
    }

    for (const dashboardId of dashboardIds) {
      const dashboard = await prisma.csvDashboard.findUnique({ where: { id: dashboardId } });

      if (!dashboard) {
        logger?.warn({ dashboardId }, '[CsvDashboardImportService] CSV dashboard not found, skipping');
        continue;
      }

      if (!dashboard.enabled) {
        logger?.warn({ dashboardId }, '[CsvDashboardImportService] CSV dashboard is disabled, skipping');
        continue;
      }

      const subjectPatterns = dashboardSubjects.get(dashboardId) ?? [];
      if (subjectPatterns.length === 0) {
        logger?.warn(
          { dashboardId, provider },
          '[CsvDashboardImportService] CSV dashboard subject pattern is not set, skipping'
        );
        continue;
      }

      logger?.info(
        { dashboardId, subjectPatterns, provider },
        '[CsvDashboardImportService] Processing CSV dashboard ingestion'
      );

      const bufferResults: Array<{
        buffer: Buffer;
        messageId?: string;
        messageSubject?: string;
        receivedAt?: Date | null;
      }> = [];
      if (provider === 'gmail' && Object.keys(unifiedResultsByPattern).length > 0) {
        for (const pattern of subjectPatterns) {
          const unifiedResults = unifiedResultsByPattern[pattern] ?? [];
          bufferResults.push(...unifiedResults);
        }
      } else {
        for (const pattern of subjectPatterns) {
          try {
            const results = await this.sourceService.downloadCsv({
              provider,
              storageProvider,
              gmailSubjectPattern: pattern,
            });
            bufferResults.push(...results);
          } catch (error) {
            if (error instanceof NoMatchingMessageError) {
              logger?.info(
                { dashboardId, subjectPattern: pattern, provider },
                '[CsvDashboardImportService] No matching Gmail message, trying next pattern'
              );
              continue;
            }
            throw error;
          }
        }
      }

      if (dashboardId === SCAW_STFUTEKIGO_DASHBOARD_ID) {
        const exactSubject = SCAW_STFUTEKIGO_SUBJECT_PATTERN.toLocaleLowerCase();
        const exactMatches = bufferResults.filter(
          ({ messageSubject }) => messageSubject?.trim().toLocaleLowerCase() === exactSubject
        );
        bufferResults.splice(0, bufferResults.length, ...exactMatches);
      }

      if (bufferResults.length === 0) {
        logger?.info(
          { dashboardId, subjectPatterns, provider },
          '[CsvDashboardImportService] No matching Gmail message, skipping'
        );
        continue;
      }

      let totalProcessed = 0;
      let totalAdded = 0;
      let totalSkipped = 0;
      let lastError: unknown | null = null;
      const downloadedMessageIdSuffixes: string[] = [];
      const postProcessedMessageIdSuffixes: string[] = [];
      const disposedMessageIdSuffixes: string[] = [];
      const skippedEmptyMessageIdSuffixes: string[] = [];
      const failedMessageIdSuffixes: string[] = [];
      const postProcessStateByMessageIdSuffix: Record<
        string,
        'completed' | 'skipped_empty' | 'disposed_non_retriable' | 'failed'
      > = {};
      const postProcessErrorByMessageIdSuffix: Record<
        string,
        { step: 'markAsRead' | 'trashMessage'; error: string }
      > = {};
      const disposeReasonByMessageIdSuffix: Record<string, string> = {};
      const canPostProcessGmail = provider === 'gmail' && CsvDashboardImportService.canPostProcessGmail(storageProvider);

      const batchPostIngest = provider === 'gmail' && BATCH_POST_INGEST_DASHBOARD_IDS.has(dashboardId);
      const pending: Array<{ messageId?: string; ingestRunId: string; rowsProcessed: number }> = [];

      const completeGmailMessage = async (messageId: string | undefined, isEmpty: boolean) => {
        if (!messageId || !canPostProcessGmail) return;
        const safeMessageId = messageId.slice(-6);
        try {
          await storageProvider.trashMessage(messageId);
        } catch (postProcessError) {
          postProcessErrorByMessageIdSuffix[safeMessageId] = {
            step: 'trashMessage',
            error: postProcessError instanceof Error ? postProcessError.message : String(postProcessError),
          };
          // 未読のまま残し、次回の未読検索で再試行する
          throw postProcessError;
        }

        try {
          await storageProvider.markAsRead(messageId);
        } catch (postProcessError) {
          postProcessErrorByMessageIdSuffix[safeMessageId] = {
            step: 'markAsRead',
            error: postProcessError instanceof Error ? postProcessError.message : String(postProcessError),
          };
          logger?.warn(
            { err: postProcessError, dashboardId, messageId },
            '[CsvDashboardImportService] Failed to mark trashed message as read'
          );
        }

        postProcessedMessageIdSuffixes.push(safeMessageId);
        postProcessStateByMessageIdSuffix[safeMessageId] = isEmpty ? 'skipped_empty' : 'completed';
        if (!isEmpty) {
          await this.appendIngestRunAudit({
            dashboardId,
            messageId,
            postProcessState: 'completed',
          });
        }
      };

      const recordFailure = async (messageId: string | undefined, error: unknown) => {
        const safeMessageId = messageId?.slice(-6);
        lastError = error;
        if (safeMessageId) failedMessageIdSuffixes.push(safeMessageId);
        if (safeMessageId) postProcessStateByMessageIdSuffix[safeMessageId] = 'failed';
        logger?.error(
          { err: error, dashboardId, messageId, postProcessError: safeMessageId ? postProcessErrorByMessageIdSuffix[safeMessageId] : undefined },
          '[CsvDashboardImportService] CSV dashboard ingestion failed for message'
        );
        if (provider === 'gmail' && messageId) {
          try {
            await this.appendIngestRunAudit({
              dashboardId,
              messageId,
              postProcessState: 'failed',
              reason: error instanceof Error ? error.message : String(error),
            });
          } catch (auditError) {
            // 記録の失敗で、取り込めた分の後の計算を止めない。
            logger?.error(
              { err: auditError, dashboardId, messageId },
              '[CsvDashboardImportService] Failed to record ingest failure audit'
            );
          }
        }
      };

      for (const bufferResult of bufferResults) {
        const { buffer, messageId, messageSubject, receivedAt } = bufferResult;
        // Work-instruction mail belongs to its dedicated importer. The
        // unified CSV mailbox can still return it for a broad legacy pattern,
        // so ownership must be checked before parsing or post-processing.
        if (
          provider === 'gmail' &&
          messageSubject &&
          (isWorkInstructionGmailSubject(messageSubject) || isItemInventoryGmailSubject(messageSubject) || isProcedureMaterialGmailSubject(messageSubject))
        ) {
          logger?.info(
            { messageId, messageSubject },
            '[CsvDashboardImportService] Dedicated importer message is owned by another importer, skipping'
          );
          continue;
        }
        const safeMessageId = messageId ? messageId.slice(-6) : null;
        if (safeMessageId) downloadedMessageIdSuffixes.push(safeMessageId);
        const csvContent = buffer.toString('utf-8');

        try {
          const isEmpty = isEmptyCsvBuffer(buffer);
          if (isEmpty) {
            await this.recordEmptyCsvIngestRun({ dashboardId, messageId, messageSubject, receivedAt });
            if (safeMessageId) skippedEmptyMessageIdSuffixes.push(safeMessageId);
            logger?.info(
              { dashboardId, messageId, sizeBytes: buffer.length, postProcessState: 'skipped_empty' },
              '[CsvDashboardImportService] Empty CSV skipped (no header row, no data rows)'
            );
          } else {
            // CSVファイルを原本として保存
            const csvFilePath = await CsvDashboardStorage.saveRawCsv(dashboardId, buffer, messageId);

            const result = await withCsvDashboardIngestLock(dashboardId, async () => {
              // 取り込み処理と post-ingest 投影は同一 dashboard 内で直列化する
              const ingestResult = await this.ingestor.ingestFromGmail(
                dashboardId,
                csvContent,
                messageId,
                messageSubject,
                csvFilePath,
                receivedAt
              );

              if (batchPostIngest) return ingestResult;

              await this.postIngestService.runAfterSuccessfulIngest({
                dashboardId,
                ingestSource: 'gmail',
                ingestRunId: ingestResult.ingestRunId,
                rowsProcessed: ingestResult.rowsProcessed,
              });

              return ingestResult;
            });

            totalProcessed += result.rowsProcessed;
            totalAdded += result.rowsAdded;
            totalSkipped += result.rowsSkipped;

            // 再計算が成功するまで対象メールのゴミ箱移動・既読化を保留する。
            if (batchPostIngest && result.rowsProcessed > 0) {
              pending.push({ messageId, ingestRunId: result.ingestRunId, rowsProcessed: result.rowsProcessed });
              continue;
            }

            // 計測機器持出返却のイベント投影
            if (dashboardId === MEASURING_INSTRUMENT_LOANS_DASHBOARD_ID) {
              await this.measuringInstrumentLoanEventService.projectEventsFromCsv({
                dashboardId,
                csvContent,
                messageId,
                messageSubject,
              });
            }
          }

          await completeGmailMessage(messageId, isEmpty);
        } catch (error) {
          await recordFailure(messageId, error);
          if (
            provider === 'gmail' &&
            messageId &&
            CsvDashboardImportService.canPostProcessGmail(storageProvider) &&
            this.errorDispositionPolicy.classify(error) === 'NON_RETRIABLE'
          ) {
            try {
              await storageProvider.trashMessage(messageId);
              if (safeMessageId) {
                disposedMessageIdSuffixes.push(safeMessageId);
                postProcessStateByMessageIdSuffix[safeMessageId] = 'disposed_non_retriable';
                disposeReasonByMessageIdSuffix[safeMessageId] =
                  error instanceof Error ? error.message : String(error);
                // NON_RETRIABLE を廃棄できた場合は、最終判定用の failed 集計から除外する。
                const failedIndex = failedMessageIdSuffixes.lastIndexOf(safeMessageId);
                if (failedIndex >= 0) {
                  failedMessageIdSuffixes.splice(failedIndex, 1);
                }
              }
              await this.appendIngestRunAudit({
                dashboardId,
                messageId,
                postProcessState: 'disposed_non_retriable',
                reason: error instanceof Error ? error.message : String(error),
              });
              logger?.warn(
                {
                  dashboardId,
                  messageId,
                  disposition: 'NON_RETRIABLE',
                  postProcessState: 'disposed_non_retriable',
                },
                '[CsvDashboardImportService] Non-retriable CSV error: message moved to trash'
              );
            } catch (disposeError) {
              if (safeMessageId) {
                postProcessStateByMessageIdSuffix[safeMessageId] = 'failed';
                postProcessErrorByMessageIdSuffix[safeMessageId] = {
                  step: 'trashMessage',
                  error: disposeError instanceof Error ? disposeError.message : String(disposeError),
                };
              }
              await this.appendIngestRunAudit({
                dashboardId,
                messageId,
                postProcessState: 'failed',
                reason: disposeError instanceof Error ? disposeError.message : String(disposeError),
              });
              logger?.error(
                {
                  err: disposeError,
                  dashboardId,
                  messageId,
                  disposition: 'NON_RETRIABLE',
                  postProcessState: 'failed',
                },
                '[CsvDashboardImportService] Failed to trash non-retriable error message'
              );
            }
          }
          continue;
        }
      }

      // 末尾が空・0行・取込失敗でも、最後にデータを取り込めた回を使う。
      const last = pending.at(-1);
      if (last) {
        if (pending.length > 1) {
          logger?.info(
            { dashboardId, messageCount: pending.length, skippedCount: pending.length - 1 },
            '[CsvDashboardImportService] Coalesced Gmail post-ingest'
          );
        }
        try {
          await withCsvDashboardIngestLock(dashboardId, () =>
            this.postIngestService.runAfterSuccessfulIngest({
              dashboardId,
              ingestSource: 'gmail',
              ingestRunId: last.ingestRunId,
              rowsProcessed: last.rowsProcessed,
            })
          );
        } catch (error) {
          // 再計算の失敗は CSV 不備による廃棄判定に回さず、全通を再試行可能にする。
          for (const { messageId } of pending) {
            await recordFailure(messageId, error);
          }
          throw error;
        }
        for (const { messageId } of pending) {
          try {
            await completeGmailMessage(messageId, false);
          } catch (error) {
            await recordFailure(messageId, error);
          }
        }
      }

      if (lastError && failedMessageIdSuffixes.length > 0) {
        throw lastError;
      }

      const aggregatedResult = {
        rowsProcessed: totalProcessed,
        rowsAdded: totalAdded,
        rowsSkipped: totalSkipped,
        debug: {
          provider,
          bufferResultsCount: bufferResults.length,
          downloadedMessageIdSuffixes,
          postProcessedMessageIdSuffixes,
          disposedMessageIdSuffixes,
          skippedEmptyMessageIdSuffixes:
            skippedEmptyMessageIdSuffixes.length > 0 ? skippedEmptyMessageIdSuffixes : undefined,
          postProcessStateByMessageIdSuffix:
            Object.keys(postProcessStateByMessageIdSuffix).length > 0
              ? postProcessStateByMessageIdSuffix
              : undefined,
          failedMessageIdSuffixes,
          postProcessErrorByMessageIdSuffix:
            Object.keys(postProcessErrorByMessageIdSuffix).length > 0 ? postProcessErrorByMessageIdSuffix : undefined,
          disposeReasonByMessageIdSuffix:
            Object.keys(disposeReasonByMessageIdSuffix).length > 0 ? disposeReasonByMessageIdSuffix : undefined,
          canPostProcessGmail,
        },
      };
      results[dashboardId] = aggregatedResult;
      logger?.info({ dashboardId, result: aggregatedResult }, '[CsvDashboardImportService] CSV dashboard ingestion completed');
    }

    return results;
  }
}
