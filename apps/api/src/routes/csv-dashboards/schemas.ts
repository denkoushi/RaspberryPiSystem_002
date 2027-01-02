import { z } from 'zod';

// 列定義のスキーマ
const columnDefinitionSchema = z.object({
  internalName: z.string().min(1),
  displayName: z.string().min(1),
  csvHeaderCandidates: z.array(z.string().min(1)),
  dataType: z.enum(['string', 'number', 'date', 'boolean']),
  order: z.number().int().min(0),
  required: z.boolean().optional(),
});

// テーブル形式テンプレート設定のスキーマ
const tableTemplateConfigSchema = z.object({
  rowsPerPage: z.number().int().min(1).max(200),
  fontSize: z.number().int().min(10).max(48),
  displayColumns: z.array(z.string().min(1)),
  // px指定（未指定は自動レイアウト）。キーはinternalName想定。
  columnWidths: z.record(z.string(), z.number().int().min(20).max(5000)).optional(),
  headerFixed: z.boolean().optional(),
});

// カードグリッド形式テンプレート設定のスキーマ
const cardGridTemplateConfigSchema = z.object({
  cardsPerPage: z.number().int().min(1).max(200),
  fontSize: z.number().int().min(10).max(48),
  displayFields: z.array(z.string().min(1)),
  gridColumns: z.number().int().positive().optional(),
  gridRows: z.number().int().positive().optional(),
});

// テンプレート設定のユニオン
const templateConfigSchema = z.union([tableTemplateConfigSchema, cardGridTemplateConfigSchema]);

// 作成と更新で共通の項目（既定値は作成だけに付ける）
const csvDashboardFields = z.object({
  name: z.string().min(1),
  description: z.string().optional().nullable(),
  columnDefinitions: z.array(columnDefinitionSchema).min(1),
  dateColumnName: z.string().optional().nullable(),
  displayPeriodDays: z.number().int().positive(),
  emptyMessage: z.string().optional().nullable(),
  ingestMode: z.enum(['APPEND', 'DEDUP']),
  dedupKeyColumns: z.array(z.string().min(1)),
  gmailScheduleId: z.string().guid().optional().nullable(),
  gmailSubjectPattern: z.string().optional().nullable(), // Gmail件名パターン（CSV取得用）
  templateType: z.enum(['TABLE', 'CARD_GRID']),
  templateConfig: templateConfigSchema,
});

// CSVダッシュボード作成スキーマ
export const csvDashboardCreateSchema = csvDashboardFields.extend({
  displayPeriodDays: csvDashboardFields.shape.displayPeriodDays.default(1),
  ingestMode: csvDashboardFields.shape.ingestMode.default('APPEND'),
  dedupKeyColumns: csvDashboardFields.shape.dedupKeyColumns.default([]),
  templateType: csvDashboardFields.shape.templateType.default('TABLE'),
});

// CSVダッシュボード更新スキーマ（送られていない項目は今の値を残すので、既定値を付けない）
export const csvDashboardUpdateSchema = csvDashboardFields.partial().extend({
  enabled: z.boolean().optional(),
});

// パラメータスキーマ
export const csvDashboardParamsSchema = z.object({
  id: z.string().guid(),
});

// CSVアップロードスキーマ（multipart form data用）
export const csvUploadSchema = z.object({
  file: z.unknown(), // Fastifyのmultipart file
});
