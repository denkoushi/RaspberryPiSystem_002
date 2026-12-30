import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import pkg from '@prisma/client';
import { prisma } from '../../../lib/prisma.js';
import { ApiError } from '../../../lib/errors.js';
import type { CsvImporter, ImportSummary } from '../csv-importer.types.js';
import { buildUpdateDiff } from '../diff/master-data-diff.js';
import { CsvImportConfigService } from '../csv-import-config.service.js';
import { CsvRowMapper } from '../csv-row-mapper.js';
import { assertInventoryNfcUidAvailable } from '../../../lib/nfc-uid-availability.js';

const { ItemStatus } = pkg;

export const itemCodeSchema = z.string().regex(/^TO\d{4}$/, '管理番号はTO + 数字4桁である必要があります（例: TO0001）');

const itemCsvSchema = z.object({
  itemCode: itemCodeSchema,
  name: z.string().min(1, '工具名は必須です'),
  nfcTagUid: z.string().optional(),
  category: z.string().optional(),
  storageLocation: z.string().optional(),
  status: z.string().optional(),
  notes: z.string().optional()
});

const backupRowSchema = itemCsvSchema.extend({
  name: z.string().regex(/\S/, '工具名は必須です'),
  description: z.string().optional()
});
export const itemBackupNameSchema = backupRowSchema.pick({ name: true });

type ItemCsvRow = z.infer<typeof backupRowSchema> & { preserveDescription?: boolean };

function normalizeItemStatus(value?: string) {
  if (!value || !value.trim()) return ItemStatus.AVAILABLE;
  const upper = value.trim().toUpperCase();
  if (upper in ItemStatus) {
    return ItemStatus[upper as keyof typeof ItemStatus];
  }
  return ItemStatus.AVAILABLE;
}

function parseCsvRows(buffer: Buffer, trim: boolean): Record<string, string>[] {
  if (!buffer.length) {
    return [];
  }
  return parse(buffer, {
    columns: true,
    skip_empty_lines: true,
    trim,
    bom: true // UTF-8 BOMを自動的に処理
  }) as Record<string, string>[];
}

/**
 * アイテムCSVインポータ
 */
export class ItemCsvImporter implements CsvImporter {
  readonly type = 'items' as const;
  private readonly configService: CsvImportConfigService;
  private readonly rowMapper: CsvRowMapper;

  constructor(
    configService: CsvImportConfigService = new CsvImportConfigService(),
    rowMapper: CsvRowMapper = new CsvRowMapper()
  ) {
    this.configService = configService;
    this.rowMapper = rowMapper;
  }

  async parse(buffer: Buffer, format?: 'backup'): Promise<ItemCsvRow[]> {
    // バックアップの管理番号は外部CSVの列変換や空白除去を通さず、保存時の値で検証する。
    const isRestore = format === 'backup';
    const config = isRestore ? null : await this.configService.getEffectiveConfig(this.type);
    if (config?.columnDefinitions?.length) {
      const mappedRows = this.rowMapper.mapBuffer(buffer, config.columnDefinitions);
      return mappedRows.map((row, index) => {
        try {
          return itemCsvSchema.parse(row);
        } catch (error) {
          throw new ApiError(400, `アイテムCSVの${index + 2}行目でエラー: ${error instanceof Error ? error.message : String(error)}`);
        }
      });
    }

    const parsedRows = parseCsvRows(buffer, !isRestore);
    const schema = isRestore ? backupRowSchema : itemCsvSchema;
    return parsedRows.map((row, index) => {
      try {
        const parsed = schema.parse(row);
        // 旧バックアップには説明列がない。空欄を明示した新形式と区別する。
        return isRestore && row.description === undefined ? { ...parsed, preserveDescription: true } : parsed;
      } catch (error) {
        throw new ApiError(400, `アイテムCSVの${index + 2}行目でエラー: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  }

  async import(
    rows: unknown[],
    replaceExisting: boolean,
    logger?: { info: (obj: unknown, msg: string) => void; error: (obj: unknown, msg: string) => void }
  ): Promise<ImportSummary> {
    void logger;
    const itemRows = rows as ItemCsvRow[];

    if (itemRows.length === 0) {
      return { processed: 0, created: 0, updated: 0 };
    }

    const result: ImportSummary = {
      processed: itemRows.length,
      created: 0,
      updated: 0
    };

    // CSV内のnfcTagUid重複チェック
    const itemNfcTagUidMap = new Map<string, string[]>();
    for (const row of itemRows) {
      if (row.nfcTagUid && row.nfcTagUid.trim()) {
        const uid = row.nfcTagUid.trim();
        if (!itemNfcTagUidMap.has(uid)) {
          itemNfcTagUidMap.set(uid, []);
        }
        itemNfcTagUidMap.get(uid)!.push(row.itemCode);
      }
    }
    const duplicateItemNfcTagUids = Array.from(itemNfcTagUidMap.entries())
      .filter(([, codes]) => codes.length > 1)
      .map(([uid, codes]) => ({ uid, itemCodes: codes }));
    if (duplicateItemNfcTagUids.length > 0) {
      const errorMessage = `CSV内でnfcTagUidが重複しています: ${duplicateItemNfcTagUids.map(({ uid, itemCodes }) => `nfcTagUid="${uid}" (itemCode: ${itemCodes.join(', ')})`).join('; ')}`;
      throw new ApiError(400, errorMessage);
    }

    // 各行をループ処理
    await prisma.$transaction(async (tx) => {
      const clearedTags = new Set<string>();
      if (replaceExisting) {
        // 参照を切らない。旧バックアップの同一管理番号も残して、復元できない説明を維持する。
        const keepDescriptions = itemRows.filter(row => row.preserveDescription).map(row => row.itemCode);
        await tx.item.deleteMany({
          where: {
            loans: { none: {} },
            mobilePlacementEvents: { none: {} },
            ...(keepDescriptions.length ? { itemCode: { notIn: keepDescriptions } } : {})
          }
        });
        // CSV内で移動するタグだけ先に外し、交換も行順に依存させない。
        // CSV外の工具のタグは外さず、競合時は下の重複検査で置換全体を取り消す。
        if (itemNfcTagUidMap.size > 0) {
          const tagged = await tx.item.findMany({
            where: { itemCode: { in: itemRows.map(row => row.itemCode) }, nfcTagUid: { not: null } },
            select: { itemCode: true, nfcTagUid: true }
          });
          for (const item of tagged) {
            const owner = itemNfcTagUidMap.get(item.nfcTagUid?.trim() ?? '')?.[0];
            if (owner !== undefined && owner !== item.itemCode) clearedTags.add(item.itemCode);
          }
          if (clearedTags.size > 0) {
            await tx.item.updateMany({
              where: { itemCode: { in: [...clearedTags] } },
              data: { nfcTagUid: null }
            });
          }
        }
      }

      for (const row of itemRows) {
        const updateData = {
          name: row.name,
          // 通常取込は従来どおり備考を説明にも使う。復元時の空欄は消去する。
          ...(row.preserveDescription ? {} : { description: (row.description ?? row.notes) || null }),
          category: row.category || null,
          storageLocation: row.storageLocation || null,
          nfcTagUid: row.nfcTagUid || null,
          status: normalizeItemStatus(row.status),
          notes: row.notes || null
        };
        const createData = {
          itemCode: row.itemCode,
          ...updateData
        };

        const existing = await tx.item.findUnique({ where: { itemCode: row.itemCode } });
        
        if (existing) {
          // 更新処理
          if (row.nfcTagUid && row.nfcTagUid.trim()) {
            await assertInventoryNfcUidAvailable(row.nfcTagUid.trim(), tx);
            const otherItem = await tx.item.findFirst({
              where: {
                nfcTagUid: row.nfcTagUid.trim(),
                itemCode: { not: row.itemCode }
              }
            });
            if (otherItem) {
              const errorMessage = `nfcTagUid="${row.nfcTagUid}"は既にitemCode="${otherItem.itemCode}"で使用されています。itemCode="${row.itemCode}"では使用できません。`;
              throw new ApiError(400, errorMessage);
            }
          }
          
          const diff = buildUpdateDiff(existing, updateData);
          if (!diff.hasChanges) {
            continue;
          }
          await tx.item.update({
            where: { itemCode: row.itemCode },
            data: diff.data
          });
          clearedTags.delete(row.itemCode);
          result.updated += 1;
        } else {
          // 作成処理
          if (row.nfcTagUid && row.nfcTagUid.trim()) {
            await assertInventoryNfcUidAvailable(row.nfcTagUid.trim(), tx);
            const existingWithSameNfcTag = await tx.item.findFirst({
              where: {
                nfcTagUid: row.nfcTagUid.trim()
              }
            });
            if (existingWithSameNfcTag) {
              const errorMessage = `nfcTagUid="${row.nfcTagUid}"は既にitemCode="${existingWithSameNfcTag.itemCode}"で使用されています。itemCode="${row.itemCode}"では使用できません。`;
              throw new ApiError(400, errorMessage);
            }
          }
          
          await tx.item.create({
            data: createData
          });
          result.created += 1;
        }
      }
      // タグを外しただけの工具も、他の列を更新した工具と重複せずに数える。
      result.updated += clearedTags.size;
    }, {
      timeout: 30000,
      isolationLevel: 'ReadCommitted'
    });

    return result;
  }
}
