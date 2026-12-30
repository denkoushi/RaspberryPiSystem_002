import { stringify } from 'csv-stringify/sync';
import { employeeBackupColumns, employeeBackupNameSchema } from '../../imports/importers/employee.js';
import { itemBackupNameSchema, itemCodeSchema } from '../../imports/importers/item.js';
import { prisma } from '../../../lib/prisma.js';
import type { BackupTarget } from '../backup-target.interface.js';
import type { BackupTargetInfo, RestoreOptions, RestoreResult } from '../backup-types.js';
import { processCsvImport } from '../../imports/csv-import-process.service.js';
import { logger } from '../../../lib/logger.js';
import { getString } from '../../../lib/type-guards.js';

/**
 * CSVバックアップターゲット
 * 
 * 従業員データまたはアイテムデータをCSV形式でバックアップします。
 */
export class CsvBackupTarget implements BackupTarget {
  info: BackupTargetInfo;
  readonly type: 'employees' | 'items';

  constructor(type: 'employees' | 'items', metadata?: Record<string, unknown>) {
    const metadataLabel = metadata ? getString(metadata, 'label') : undefined;
    this.type = type;
    this.info = {
      type: 'csv',
      source: type,
      metadata: {
        ...metadata,
        label: metadataLabel || `csv-${type}-${new Date().toISOString()}`
      }
    };
  }

  async createBackup(): Promise<Buffer> {
    if (this.type === 'employees') {
      return this.createEmployeesCsv();
    } else {
      return this.createItemsCsv();
    }
  }

  /**
   * 従業員データをCSV形式でエクスポート
   */
  private async createEmployeesCsv(): Promise<Buffer> {
    const batchSize = 1000;
    let offset = 0;
    let isFirstBatch = true;
    const chunks: string[] = [];
    let missingNameCount = 0;

    let hasMore = true;
    while (hasMore) {
      const employees = await prisma.employee.findMany({
        orderBy: { employeeCode: 'asc' },
        skip: offset,
        take: batchSize
      });
      hasMore = employees.length > 0;
      if (!hasMore) break;

      for (const employee of employees) {
        if (!employeeBackupNameSchema.safeParse(employee).success) missingNameCount++;
      }
      const csvChunk = stringify(employees, {
        header: isFirstBatch,
        columns: employeeBackupColumns
      });
      chunks.push(csvChunk);
      isFirstBatch = false;
      offset += employees.length;
    }

    this.info.metadata = { ...this.info.metadata, missingNameCount };
    if (missingNameCount > 0) {
      logger?.warn({ type: this.type, missingNameCount }, '従業員CSVに姓または名がなく復元できない行があります');
    }
    return Buffer.from(chunks.join(''), 'utf-8');
  }

  /**
   * アイテムデータをCSV形式でエクスポート
   */
  private async createItemsCsv(): Promise<Buffer> {
    const batchSize = 1000;
    let offset = 0;
    let isFirstBatch = true;
    const chunks: string[] = [];
    let invalidItemCodeCount = 0;
    let missingItemNameCount = 0;

    let hasMore = true;
    while (hasMore) {
      const items = await prisma.item.findMany({
        orderBy: { itemCode: 'asc' },
        skip: offset,
        take: batchSize
      });
      hasMore = items.length > 0;
      if (!hasMore) break;

      for (const item of items) {
        if (!itemCodeSchema.safeParse(item.itemCode).success) invalidItemCodeCount++;
        if (!itemBackupNameSchema.safeParse(item).success) missingItemNameCount++;
      }
      const rows = items.map(item => ({
        itemCode: item.itemCode,
        name: item.name,
        nfcTagUid: item.nfcTagUid || '',
        category: item.category || '',
        storageLocation: item.storageLocation || '',
        status: item.status,
        notes: item.notes || '',
        description: item.description || ''
      }));

      const csvChunk = stringify(rows, {
        header: isFirstBatch,
        columns: ['itemCode', 'name', 'nfcTagUid', 'category', 'storageLocation', 'status', 'notes', 'description']
      });
      chunks.push(csvChunk);
      isFirstBatch = false;
      offset += items.length;
    }

    this.info.metadata = { ...this.info.metadata, invalidItemCodeCount, missingItemNameCount };
    if (invalidItemCodeCount > 0) {
      logger?.warn({ type: this.type, invalidItemCodeCount }, '工具CSVに現行の管理番号形式で復元できない行があります');
    }
    if (missingItemNameCount > 0) {
      logger?.warn({ type: this.type, missingItemNameCount }, '工具CSVに工具名がなく復元できない行があります');
    }
    return Buffer.from(chunks.join(''), 'utf-8');
  }

  async restore(backupData: Buffer, options?: RestoreOptions): Promise<RestoreResult> {
    logger?.info({ type: this.type }, '[CsvBackupTarget] Restoring CSV from backup');

    try {
      const logWrapper = {
        info: (obj: unknown, msg: string) => {
          logger?.info(obj, msg);
        },
        error: (obj: unknown, msg: string) => {
          logger?.error(obj, msg);
        }
      };

      await processCsvImport({ [this.type]: backupData }, options?.overwrite ?? true, logWrapper, 'backup');

      logger?.info({ type: this.type }, '[CsvBackupTarget] CSV restore completed');

      return {
        backupId: this.type,
        success: true,
        timestamp: new Date()
      };
    } catch (error) {
      logger?.error({ err: error, type: this.type }, '[CsvBackupTarget] CSV restore failed');
      throw error;
    }
  }
}
