import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import { hiraganaToKatakana } from '@raspi-system/part-search-core';
import pkg, { type Prisma } from '@prisma/client';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/client';
import { prisma } from '../../../lib/prisma.js';
import { ApiError } from '../../../lib/errors.js';
import type { CsvImporter, ImportSummary } from '../csv-importer.types.js';
import { buildUpdateDiff } from '../diff/master-data-diff.js';
import { CsvImportConfigService } from '../csv-import-config.service.js';
import { CsvRowMapper } from '../csv-row-mapper.js';
import { assertInventoryNfcUidAvailable } from '../../../lib/nfc-uid-availability.js';
import { employeeCodeSchema } from '../../../lib/employee-code.js';

const { EmployeeStatus } = pkg;

// Prisma 7 の実行時 DMMF には isList がないため、全リレーションとの一致を単体テストで確認する。
// where 直下の条件は AND。リストは空、1対1は参照なしの場合だけ削除する。
const unreferencedEmployeeWhere = {
  screenWatchSessions: { none: {} },
  kioskInquiryReceiver: null,
  kioskInquiryMessages: { none: {} },
  loans: { none: {} },
  inspectionRecords: { none: {} },
  riggingInspectionRecords: { none: {} },
  transactions: { none: {} },
  partMeasurementSheetsWorker: { none: {} },
  partMeasurementSheetsCreated: { none: {} },
  partMeasurementSheetsFinalized: { none: {} },
  selfInspectionLotEntries: { none: {} },
  selfInspectionInspectorEntries: { none: {} },
  selfInspectionMeasurementActorAuthentications: { none: {} },
  selfInspectionRecordApprovals: { none: {} },
  selfInspectionReductionApprover: null,
  assemblyWorkSessionRecordApprovals: { none: {} },
  assemblyWorkSessionOperatorAccesses: { none: {} },
  torqueTrainingSessions: { none: {} },
  torqueTrainingConfirmations: { none: {} },
  workInstructionEditorAuthentications: { none: {} },
  assemblyCheckSheetsCompleted: { none: {} },
  assemblyCheckSheetStamps: { none: {} },
  assemblyCheckSheetStampHistory: { none: {} }
} satisfies Prisma.EmployeeWhereInput;

const legacyBackupColumns = ['employeeCode', 'displayName', 'nfcTagUid', 'department', 'contact', 'status'];
export const employeeBackupColumns = [...legacyBackupColumns, 'lastName', 'firstName', 'section', 'positionName', 'nameKana'];

const employeeCsvSchema = z.object({
  employeeCode: employeeCodeSchema,
  lastName: z.string().min(1, '苗字は必須です'),
  firstName: z.string().min(1, '名前は必須です'),
  nfcTagUid: z.string().optional(),
  department: z.string().optional(),
  section: z.string().optional(),
  positionName: z.string().optional(),
  nameKana: z.string().optional(),
  status: z.string().optional()
});

const backupRowSchema = employeeCsvSchema.extend({
  lastName: z.string().regex(/\S/, '苗字は必須です'),
  firstName: z.string().regex(/\S/, '名前は必須です'),
  displayName: z.string().optional(),
  contact: z.string().optional(),
});
export const employeeBackupNameSchema = backupRowSchema.pick({ lastName: true, firstName: true });
type EmployeeCsvRow = z.infer<typeof backupRowSchema>;

function normalizeNameKana(value: string): string | null {
  const normalized = hiraganaToKatakana(value.normalize('NFKC').trim().replace(/[\s\u3000]+/g, '\u3000'));
  return normalized || null;
}

function normalizeEmployeeStatus(value?: string) {
  if (!value) return EmployeeStatus.ACTIVE;
  const upper = value.trim().toUpperCase();
  if (upper in EmployeeStatus) {
    return EmployeeStatus[upper as keyof typeof EmployeeStatus];
  }
  throw new ApiError(400, `無効な従業員ステータス: ${value}`);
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
 * 従業員CSVインポータ
 */
export class EmployeeCsvImporter implements CsvImporter {
  readonly type = 'employees' as const;
  private readonly configService: CsvImportConfigService;
  private readonly rowMapper: CsvRowMapper;

  constructor(
    configService: CsvImportConfigService = new CsvImportConfigService(),
    rowMapper: CsvRowMapper = new CsvRowMapper()
  ) {
    this.configService = configService;
    this.rowMapper = rowMapper;
  }

  async parse(buffer: Buffer, format?: 'backup'): Promise<EmployeeCsvRow[]> {
    // 自身が出力した形式は、外部CSV用に設定された列名の影響を受けない。
    const end = buffer.indexOf(10);
    const header = buffer.toString('utf8', 0, end < 0 ? buffer.length : end).trim();
    if (header === legacyBackupColumns.join(',')) {
      throw new ApiError(400, '従業員CSVに姓（lastName）と名（firstName）の列がありません。氏名を確認してください');
    }
    const isRestore = format === 'backup';
    // 復元は列順に依存しない。通常取込でバックアップの列を使う場合も空白は除去する。
    const useBackupSchema = isRestore || header === employeeBackupColumns.join(',');
    const config = useBackupSchema ? null : await this.configService.getEffectiveConfig(this.type);
    if (config?.columnDefinitions?.length) {
      const definitions = [...config.columnDefinitions];
      // 列定義が保存済みの古い設定にも、後から足した任意列を補う
      for (const [internalName, displayName] of [['positionName', '職位'], ['nameKana', 'フリガナ']] as const) {
        if (definitions.some(col => col.internalName === internalName)) continue;
        definitions.push({ internalName, displayName, csvHeaderCandidates: [internalName, displayName], dataType: 'string', required: false,
          order: Math.max(...definitions.map(col => col.order)) + 1 });
      }
      const mappedRows = this.rowMapper.mapBuffer(buffer, definitions);
      return mappedRows.map((row, index) => {
        try {
          return employeeCsvSchema.parse(row);
        } catch (error) {
          throw new ApiError(400, `従業員CSVの${index + 2}行目でエラー: ${error instanceof Error ? error.message : String(error)}`);
        }
      });
    }

    const parsedRows = parseCsvRows(buffer, !isRestore).map(row => ({ ...row, ...(row.positionName === undefined && row['職位'] !== undefined ? { positionName: row['職位'] } : {}), ...(row.nameKana === undefined && row['フリガナ'] !== undefined ? { nameKana: row['フリガナ'] } : {}) }));
    const schema = useBackupSchema ? backupRowSchema : employeeCsvSchema;
    return parsedRows.map((row, index) => {
      try {
        return schema.parse(row);
      } catch (error) {
        throw new ApiError(400, `従業員CSVの${index + 2}行目でエラー: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  }

  async import(
    rows: unknown[],
    replaceExisting: boolean,
    logger?: { info: (obj: unknown, msg: string) => void; error: (obj: unknown, msg: string) => void }
  ): Promise<ImportSummary> {
    const employeeRows = rows as EmployeeCsvRow[];

    if (employeeRows.length === 0) {
      return { processed: 0, created: 0, updated: 0 };
    }

    const result: ImportSummary = {
      processed: employeeRows.length,
      created: 0,
      updated: 0
    };

    // CSV内のnfcTagUid重複チェック
    const nfcTagUidMap = new Map<string, string[]>();
    for (const row of employeeRows) {
      if (row.nfcTagUid && row.nfcTagUid.trim()) {
        const uid = row.nfcTagUid.trim();
        if (!nfcTagUidMap.has(uid)) {
          nfcTagUidMap.set(uid, []);
        }
        nfcTagUidMap.get(uid)!.push(row.employeeCode);
      }
    }
    const duplicateNfcTagUids = Array.from(nfcTagUidMap.entries())
      .filter(([, codes]) => codes.length > 1)
      .map(([uid, codes]) => ({ uid, employeeCodes: codes }));
    if (duplicateNfcTagUids.length > 0) {
      const errorMessage = `CSV内でnfcTagUidが重複しています: ${duplicateNfcTagUids.map(({ uid, employeeCodes }) => `nfcTagUid="${uid}" (employeeCode: ${employeeCodes.join(', ')})`).join('; ')}`;
      logger?.error({ duplicateNfcTagUids }, '[EmployeeCsvImporter] CSV内でnfcTagUidが重複');
      throw new ApiError(400, errorMessage);
    }

    const statuses = employeeRows.map(row => normalizeEmployeeStatus(row.status));

    // 各行をループ処理
    await prisma.$transaction(async (tx) => {
      // Replacement recreates unreferenced employees; preserve omitted HR positions across that deletion.
      const missingPositions = employeeRows.filter(row => row.positionName === undefined).map(row => row.employeeCode);
      const preservedPositions = new Map(replaceExisting && missingPositions.length ? (await tx.employee.findMany({
        where: { employeeCode: { in: missingPositions } }, select: { employeeCode: true, positionName: true },
      })).map(row => [row.employeeCode, row.positionName]) : []);
      const missingKana = employeeRows.filter(row => row.nameKana === undefined).map(row => row.employeeCode);
      const preservedKana = new Map(replaceExisting && missingKana.length ? (await tx.employee.findMany({
        where: { employeeCode: { in: missingKana } }, select: { employeeCode: true, nameKana: true },
      })).map(row => [row.employeeCode, row.nameKana]) : []);

      const clearedTags = new Set<string>();
      if (replaceExisting) {
        try {
          await tx.employee.deleteMany({ where: unreferencedEmployeeWhere });
        } catch (error) {
          logger?.error({ err: error }, '[EmployeeCsvImporter] Error in deleteMany');
          throw error;
        }
        await tx.employee.updateMany({
          where: { employeeCode: { notIn: employeeRows.map(row => row.employeeCode) } },
          data: { status: EmployeeStatus.INACTIVE, nfcTagUid: null }
        });

        // 履歴のある社員は削除されない。CSV内で持ち主が変わるタグだけ、割り当て直す前に外す。
        if (nfcTagUidMap.size > 0) {
          const tagged = await tx.employee.findMany({
            where: { employeeCode: { in: employeeRows.map(row => row.employeeCode) }, nfcTagUid: { not: null } },
            select: { employeeCode: true, nfcTagUid: true }
          });
          for (const employee of tagged) {
            const owner = nfcTagUidMap.get(employee.nfcTagUid?.trim() ?? '')?.[0];
            if (owner !== undefined && owner !== employee.employeeCode) clearedTags.add(employee.employeeCode);
          }
          if (clearedTags.size > 0) {
            await tx.employee.updateMany({
              where: { employeeCode: { in: [...clearedTags] } },
              data: { nfcTagUid: null }
            });
          }
        }
      }

      for (const [index, row] of employeeRows.entries()) {
        const displayName = row.displayName || `${row.lastName}${row.firstName}`;
        const updateData = {
          displayName,
          lastName: row.lastName,
          firstName: row.firstName,
          department: row.department || null,
          ...(row.contact !== undefined ? { contact: row.contact || null } : {}),
          section: row.section || null,
          ...(row.positionName !== undefined ? { positionName: row.positionName.trim() || null }
            : preservedPositions.has(row.employeeCode) ? { positionName: preservedPositions.get(row.employeeCode)! } : {}),
          ...(row.nameKana !== undefined ? { nameKana: normalizeNameKana(row.nameKana) }
            : preservedKana.has(row.employeeCode) ? { nameKana: preservedKana.get(row.employeeCode)! } : {}),
          nfcTagUid: row.nfcTagUid || null,
          status: statuses[index]
        };
        const createData = {
          employeeCode: row.employeeCode,
          ...updateData
        };

        try {
          const existing = await tx.employee.findUnique({ where: { employeeCode: row.employeeCode } });
          
          if (existing) {
            // 更新処理
            const nfcTagUidToCheck = row.nfcTagUid ? row.nfcTagUid.trim() : null;
            if (nfcTagUidToCheck) {
              await assertInventoryNfcUidAvailable(nfcTagUidToCheck, tx);
              const otherEmployee = await tx.employee.findFirst({
                where: {
                  nfcTagUid: nfcTagUidToCheck,
                  employeeCode: { not: row.employeeCode }
                }
              });
              if (otherEmployee) {
                const errorMessage = `nfcTagUid="${nfcTagUidToCheck}"は既にemployeeCode="${otherEmployee.employeeCode}"で使用されています。employeeCode="${row.employeeCode}"では使用できません。`;
                logger?.error({ 
                  nfcTagUid: nfcTagUidToCheck,
                  currentEmployeeCode: row.employeeCode,
                  existingEmployeeCode: otherEmployee.employeeCode
                }, '[EmployeeCsvImporter] nfcTagUidの重複エラー');
                throw new ApiError(400, errorMessage);
              }
            }
            
            const diff = buildUpdateDiff(existing, updateData);
            if (!diff.hasChanges) {
              continue;
            }
            await tx.employee.update({
              where: { employeeCode: row.employeeCode },
              data: diff.data
            });
            clearedTags.delete(row.employeeCode);
            result.updated += 1;
          } else {
            // 作成処理
            const nfcTagUidToCheck = row.nfcTagUid ? row.nfcTagUid.trim() : null;
            
            if (nfcTagUidToCheck) {
              await assertInventoryNfcUidAvailable(nfcTagUidToCheck, tx);
              const existingWithSameNfcTag = await tx.employee.findFirst({
                where: {
                  nfcTagUid: nfcTagUidToCheck
                }
              });
              
              if (existingWithSameNfcTag) {
                const errorMessage = `nfcTagUid="${nfcTagUidToCheck}"は既にemployeeCode="${existingWithSameNfcTag.employeeCode}"で使用されています。employeeCode="${row.employeeCode}"では使用できません。`;
                logger?.error({ 
                  nfcTagUid: nfcTagUidToCheck,
                  newEmployeeCode: row.employeeCode,
                  existingEmployeeCode: existingWithSameNfcTag.employeeCode
                }, '[EmployeeCsvImporter] nfcTagUidの重複エラー（新規作成時）');
                throw new ApiError(400, errorMessage);
              }
            }
            
            try {
              await tx.employee.create({
                data: createData
              });
              result.created += 1;
            } catch (createError) {
              if (createError instanceof PrismaClientKnownRequestError && createError.code === 'P2002') {
                const meta = createError.meta as { target?: string[] } | undefined;
                const target = meta?.target || [];
                if (target.includes('nfcTagUid')) {
                  const conflictingEmployee = nfcTagUidToCheck ? await tx.employee.findFirst({
                    where: { nfcTagUid: nfcTagUidToCheck }
                  }) : null;
                  const errorMessage = conflictingEmployee
                    ? `nfcTagUid="${nfcTagUidToCheck}"は既にemployeeCode="${conflictingEmployee.employeeCode}"で使用されています。employeeCode="${row.employeeCode}"では使用できません。`
                    : `nfcTagUid="${nfcTagUidToCheck || '(空)'}"は既に使用されています。employeeCode="${row.employeeCode}"では使用できません。`;
                  logger?.error({ 
                    nfcTagUid: nfcTagUidToCheck,
                    employeeCode: row.employeeCode,
                    errorCode: createError.code,
                    errorMeta: createError.meta,
                    conflictingEmployee: conflictingEmployee ? {
                      id: conflictingEmployee.id,
                      employeeCode: conflictingEmployee.employeeCode,
                      nfcTagUid: conflictingEmployee.nfcTagUid
                    } : null
                  }, '[EmployeeCsvImporter] P2002エラー: nfcTagUidの重複');
                  throw new ApiError(400, errorMessage);
                }
              }
              throw createError;
            }
          }
        } catch (error) {
          const errorWithCode = error as { code?: string; meta?: unknown };
          logger?.error({ 
            err: error,
            employeeCode: row.employeeCode,
            errorCode: errorWithCode?.code,
            errorMeta: errorWithCode?.meta
          }, '[EmployeeCsvImporter] Error processing row');
          throw error;
        }
      }
      // タグを外しただけの社員も更新件数に含める。
      result.updated += clearedTags.size;
    }, {
      timeout: 30000,
      isolationLevel: 'ReadCommitted'
    });

    return result;
  }
}
