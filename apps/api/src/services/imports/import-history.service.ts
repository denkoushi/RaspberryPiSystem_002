import { prisma } from '../../lib/prisma.js';
import { ImportStatus, Prisma } from '@prisma/client';

/** A PROCESSING history older than this is treated as interrupted. */
export const STALE_PROCESSING_MINUTES = 60;

export interface ImportSummary {
  employees?: {
    processed: number;
    created: number;
    updated: number;
  };
  items?: {
    processed: number;
    created: number;
    updated: number;
  };
}

/**
 * CSVインポート履歴サービス
 */
export class ImportHistoryService {
  private static readonly DEFAULT_STALE_PROCESSING_REASON =
    'Stale PROCESSING history was auto-failed by scheduler watchdog';
  /**
   * インポート履歴を作成
   */
  async createHistory(params: {
    scheduleId: string;
    scheduleName?: string;
    employeesPath?: string;
    itemsPath?: string;
  }): Promise<string> {
    const history = await prisma.csvImportHistory.create({
      data: {
        scheduleId: params.scheduleId,
        scheduleName: params.scheduleName,
        employeesPath: params.employeesPath,
        itemsPath: params.itemsPath,
        status: ImportStatus.PROCESSING,
        startedAt: new Date()
      }
    });
    return history.id;
  }

  /**
   * インポート履歴を完了として更新
   */
  async completeHistory(
    historyId: string,
    summary: ImportSummary
  ): Promise<void> {
    await prisma.csvImportHistory.update({
      where: { id: historyId },
      data: {
        status: ImportStatus.COMPLETED,
        summary: summary as unknown as Prisma.InputJsonValue,
        completedAt: new Date()
      }
    });
  }

  /**
   * インポート履歴を失敗として更新
   */
  async failHistory(
    historyId: string,
    errorMessage: string
  ): Promise<void> {
    await prisma.csvImportHistory.update({
      where: { id: historyId },
      data: {
        status: ImportStatus.FAILED,
        errorMessage,
        completedAt: new Date()
      }
    });
  }

  /**
   * インポート履歴を取得
   */
  async getHistory(historyId: string) {
    return prisma.csvImportHistory.findUnique({
      where: { id: historyId }
    });
  }

  /**
   * スケジュールIDでインポート履歴を取得（最新順）
   */
  async getHistoryByScheduleId(
    scheduleId: string,
    limit: number = 100
  ) {
    return prisma.csvImportHistory.findMany({
      where: { scheduleId },
      orderBy: { startedAt: 'desc' },
      take: limit
    });
  }

  /**
   * すべてのインポート履歴を取得（最新順）
   */
  async getAllHistory(limit: number = 100) {
    return prisma.csvImportHistory.findMany({
      orderBy: { startedAt: 'desc' },
      take: limit
    });
  }

  /**
   * 失敗したインポート履歴を取得（最新順）
   */
  async getFailedHistory(limit: number = 100) {
    return prisma.csvImportHistory.findMany({
      where: { status: ImportStatus.FAILED },
      orderBy: { startedAt: 'desc' },
      take: limit
    });
  }

  /**
   * フィルタ/ページング付きでインポート履歴を取得
   */
  async getHistoryWithFilter(params: {
    status?: ImportStatus;
    scheduleId?: string;
    startDate?: Date;
    endDate?: Date;
    offset?: number;
    limit?: number;
  }) {
    const {
      status,
      scheduleId,
      startDate,
      endDate,
      offset = 0,
      limit = 100
    } = params;

    const where: Prisma.CsvImportHistoryWhereInput = {};

    if (status) {
      where.status = status;
    }

    if (scheduleId) {
      where.scheduleId = scheduleId;
    }

    if (startDate || endDate) {
      where.startedAt = {};
      if (startDate) {
        where.startedAt.gte = startDate;
      }
      if (endDate) {
        where.startedAt.lte = endDate;
      }
    }

    const [histories, total] = await Promise.all([
      prisma.csvImportHistory.findMany({
        where,
        orderBy: { startedAt: 'desc' },
        skip: offset,
        take: limit
      }),
      prisma.csvImportHistory.count({ where })
    ]);

    return {
      histories,
      total,
      offset,
      limit
    };
  }

  /**
   * 古い履歴を削除（保持期間を超えた履歴）
   */
  async cleanupOldHistory(retentionDays: number = 90): Promise<number> {
    const retentionDate = new Date();
    retentionDate.setDate(retentionDate.getDate() - retentionDays);
    
    const result = await prisma.csvImportHistory.deleteMany({
      where: {
        completedAt: {
          lt: retentionDate
        }
      }
    });
    
    return result.count;
  }

  /**
   * 長時間PROCESSINGのまま残っている履歴をFAILEDに確定する
   */
  async failStaleProcessingHistory(params?: {
    staleMinutes?: number;
    reason?: string;
  }): Promise<number> {
    const staleMinutes = params?.staleMinutes ?? STALE_PROCESSING_MINUTES;
    const reason = params?.reason ?? ImportHistoryService.DEFAULT_STALE_PROCESSING_REASON;
    const threshold = new Date(Date.now() - staleMinutes * 60_000);

    const result = await prisma.csvImportHistory.updateMany({
      where: {
        status: ImportStatus.PROCESSING,
        startedAt: { lt: threshold },
      },
      data: {
        status: ImportStatus.FAILED,
        errorMessage: reason,
        completedAt: new Date(),
      },
    });

    return result.count;
  }
}
