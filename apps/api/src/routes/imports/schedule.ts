import type { FastifyInstance } from 'fastify';
import { validate as validateCron } from 'node-cron';
import { z } from 'zod';

import { authorizeRoles } from '../../lib/auth.js';
import { ImportScheduleAdminService } from '../../services/imports/import-schedule-admin.service.js';
import { getDScheduleMinutesGmailIngestionService } from '../../services/production-schedule/d-schedule-minutes/d-schedule-minutes-gmail-ingestion.service.js';
import {
  csvImportNightSchema,
  extractIntervalMinutes,
  MIN_CSV_IMPORT_INTERVAL_MINUTES,
} from '../../services/imports/import-schedule-policy.js';
import {
  ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS,
  PROCEDURE_MATERIAL_GMAIL_SUBJECT_TOKENS,
  MACHINE_SIGNAL_GMAIL_SUBJECT,
  D_SCHEDULE_MINUTES_GMAIL_SUBJECT,
} from '../../services/gmail/gmail-subject-reservation.policy.js';

const csvImportTargetSchema = z.object({
  type: z.enum(['employees', 'items', 'measuringInstruments', 'riggingGears', 'machines', 'csvDashboards', 'productionActualHours', 'itemInventoryGmail', 'machineSignalGmail', 'procedureMaterialGmail', 'dScheduleMinutesGmail']),
  source: z.string().min(1, 'sourceは必須です'),
}).superRefine((target, ctx) => {
  if (target.type === 'dScheduleMinutesGmail' && target.source !== D_SCHEDULE_MINUTES_GMAIL_SUBJECT) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['source'], message: `件名は${D_SCHEDULE_MINUTES_GMAIL_SUBJECT}で固定です` });
  }
  if (target.type === 'itemInventoryGmail' && !ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS.some(token => token === target.source.trim())) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['source'],
      message: `Raspberry Pi在庫写真メールの件名は${ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS.join(' または ')}です`,
    });
  }
  if (target.type === 'procedureMaterialGmail' && target.source !== PROCEDURE_MATERIAL_GMAIL_SUBJECT_TOKENS[0]) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['source'], message: `要領書の素材の件名は${PROCEDURE_MATERIAL_GMAIL_SUBJECT_TOKENS[0]}で固定です` });
  }
  if (target.type === 'machineSignalGmail' && target.source !== MACHINE_SIGNAL_GMAIL_SUBJECT) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['source'],
      message: `設備稼働ログの件名は${MACHINE_SIGNAL_GMAIL_SUBJECT}で固定です`,
    });
  }
});

const csvImportScheduleSchema = z.object({
  id: z.string().min(1, 'IDは必須です'),
  name: z.string().optional(),
  provider: z.enum(['dropbox', 'gmail']).optional(), // プロバイダーを選択可能に（オプション、デフォルト: storage.provider）
  // 新形式: targets配列
  targets: z.array(csvImportTargetSchema).optional(),
  // 旧形式: 後方互換のため残す
  employeesPath: z.string().optional(), // Gmailの場合は件名パターン、Dropboxの場合はパス
  itemsPath: z.string().optional(), // Gmailの場合は件名パターン、Dropboxの場合はパス
  schedule: z.string().min(1, 'スケジュール（cron形式）は必須です'),
  night: csvImportNightSchema.optional(),
  enabled: z.boolean().optional().default(true),
  replaceExisting: z.boolean().optional().default(false),
  autoBackupAfterImport: z.object({
    enabled: z.boolean().default(false),
    targets: z.array(z.enum(['csv', 'database', 'all'])).default(['csv']),
  }).prefault({ enabled: false, targets: ['csv'] }),
  retryConfig: z.object({
    maxRetries: z.number().min(0).default(3),
    retryInterval: z.number().min(1).default(60), // 秒
    exponentialBackoff: z.boolean().default(true),
  }).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
}).refine((data) => {
  // 新形式または旧形式のいずれかが必須
  if (data.targets && data.targets.length > 0) {
    return true;
  }
  return data.employeesPath || data.itemsPath;
}, {
  message: 'targets または employeesPath/itemsPath のいずれかを指定してください',
}).refine((data) => {
  // 新形式の場合はバリデーション不要（各インポータで処理）
  if (data.targets && data.targets.length > 0) {
    return true;
  }
  // 旧形式のバリデーション
  // Gmailの場合は.csvで終わる必要がない、Dropboxの場合は.csvで終わる必要がある
  if (data.provider === 'gmail') {
    return true;
  }
  const isDropbox = data.provider === 'dropbox' || !data.provider;
  if (isDropbox) {
    if (data.employeesPath && !data.employeesPath.match(/\.csv$/i)) {
      return false;
    }
    if (data.itemsPath && !data.itemsPath.match(/\.csv$/i)) {
      return false;
    }
  }
  return true;
}, {
  message: 'Dropboxの場合、employeesPathとitemsPathは.csvで終わる必要があります',
}).superRefine((data, ctx) => {
  if (!validateCron(data.schedule)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['schedule'],
      message: 'スケジュール（cron形式）が不正です',
    });
    return;
  }
  const interval = extractIntervalMinutes(data.schedule);
  if (interval !== null && interval < MIN_CSV_IMPORT_INTERVAL_MINUTES) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['schedule'],
      message: `スケジュール間隔は${MIN_CSV_IMPORT_INTERVAL_MINUTES}分以上で指定してください`,
    });
  }
});

// スケジュール更新用スキーマ（すべてのフィールドをオプショナルに）
const csvImportScheduleUpdateSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().optional(),
  provider: z.enum(['dropbox', 'gmail']).optional(),
  // 新形式: targets配列
  targets: z.array(csvImportTargetSchema).optional(),
  // 旧形式: 後方互換のため残す
  employeesPath: z.string().optional(),
  itemsPath: z.string().optional(),
  schedule: z.string().min(1).optional(),
  night: csvImportNightSchema.nullish(),
  enabled: z.boolean().optional(),
  replaceExisting: z.boolean().optional(),
  autoBackupAfterImport: z.object({
    enabled: z.boolean().default(false),
    targets: z.array(z.enum(['csv', 'database', 'all'])).default(['csv']),
  }).optional(),
  retryConfig: z.object({
    maxRetries: z.number().min(0).default(3),
    retryInterval: z.number().min(1).default(60),
    exponentialBackoff: z.boolean().default(true),
  }).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
}).refine((data) => {
  // 更新時は既存の値が保持されるため、新形式または旧形式のいずれかが存在すればOK
  if (data.targets && data.targets.length > 0) {
    return true;
  }
  if (data.employeesPath || data.itemsPath) {
    return true;
  }
  // どちらも指定されていない場合は、既存の値が保持されるためOK
  return true;
}, {
  message: 'targets または employeesPath/itemsPath のいずれかを指定してください',
}).refine((data) => {
  // 新形式の場合はバリデーション不要
  if (data.targets && data.targets.length > 0) {
    return true;
  }
  // 旧形式のバリデーション
  if (data.provider === 'gmail') {
    return true;
  }
  const isDropbox = data.provider === 'dropbox' || !data.provider;
  if (isDropbox) {
    if (data.employeesPath && !data.employeesPath.match(/\.csv$/i)) {
      return false;
    }
    if (data.itemsPath && !data.itemsPath.match(/\.csv$/i)) {
      return false;
    }
  }
  return true;
}, {
  message: 'Dropboxの場合、employeesPathとitemsPathは.csvで終わる必要があります',
}).superRefine((data, ctx) => {
  if (!data.schedule) {
    return;
  }
  if (!validateCron(data.schedule)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['schedule'],
      message: 'スケジュール（cron形式）が不正です',
    });
    return;
  }
  const interval = extractIntervalMinutes(data.schedule);
  if (interval !== null && interval < MIN_CSV_IMPORT_INTERVAL_MINUTES) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['schedule'],
      message: `スケジュール間隔は${MIN_CSV_IMPORT_INTERVAL_MINUTES}分以上で指定してください`,
    });
  }
});

export async function registerImportScheduleRoutes(app: FastifyInstance): Promise<void> {
  const mustBeAdmin = authorizeRoles('ADMIN');
  const scheduleRouteRateLimit = { max: 60, timeWindow: '1 minute' };
  const scheduleAdminService = new ImportScheduleAdminService();

  // === CSVインポートスケジュール管理API ===
  // スケジュール一覧取得
  app.get('/imports/schedule', { preHandler: mustBeAdmin, config: { rateLimit: scheduleRouteRateLimit } }, async () => {
    return await scheduleAdminService.listSchedules();
  });

  app.get('/imports/d-schedule-minutes/runs', { preHandler: mustBeAdmin, config: { rateLimit: scheduleRouteRateLimit } }, async () => {
    const runs = await getDScheduleMinutesGmailIngestionService().listRecentRuns();
    return { runs };
  });

  app.post('/imports/d-schedule-minutes/runs/:id/reimport', { preHandler: mustBeAdmin, config: { rateLimit: scheduleRouteRateLimit } }, async (request) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    return await getDScheduleMinutesGmailIngestionService().reimportOriginal(id);
  });

  // スケジュール追加
  app.post('/imports/schedule', { preHandler: mustBeAdmin, config: { rateLimit: scheduleRouteRateLimit } }, async (request) => {
    const body = csvImportScheduleSchema.parse(request.body ?? {});
    const { schedule, warnings } = await scheduleAdminService.createSchedule(body);

    request.log.info({ scheduleId: body.id }, '[CSV Import Schedule] Schedule added');
    return { schedule, warnings };
  });

  // スケジュール更新
  app.put('/imports/schedule/:id', { preHandler: mustBeAdmin, config: { rateLimit: scheduleRouteRateLimit } }, async (request) => {
    const { id } = request.params as { id: string };
    const body = csvImportScheduleUpdateSchema.parse(request.body ?? {});
    const { schedule, warnings } = await scheduleAdminService.updateSchedule(id, body);

    request.log.info({ scheduleId: id }, '[CSV Import Schedule] Schedule updated');
    return { schedule, warnings };
  });

  // スケジュール削除
  app.delete('/imports/schedule/:id', { preHandler: mustBeAdmin, config: { rateLimit: scheduleRouteRateLimit } }, async (request) => {
    const { id } = request.params as { id: string };
    await scheduleAdminService.deleteSchedule(id);

    request.log.info({ scheduleId: id }, '[CSV Import Schedule] Schedule deleted');
    return { message: 'スケジュールを削除しました' };
  });

  // 手動実行
  app.post('/imports/schedule/:id/run', { preHandler: mustBeAdmin, config: { rateLimit: scheduleRouteRateLimit } }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const { response, completion } = await scheduleAdminService.runScheduleInBackground(id, {
        requestId: request.id ?? null,
      });
      void completion
        .then(() => {
          request.log.info({ scheduleId: id }, '[CSV Import Schedule] Manual import completed');
        })
        .catch((error) => {
          request.log.error({ err: error, scheduleId: id }, '[CSV Import Schedule] Manual import failed');
        });
      request.log.info({ scheduleId: id }, '[CSV Import Schedule] Manual import accepted');
      return reply.code(202).send(response);
    } catch (error) {
      request.log.error({ err: error, scheduleId: id }, '[CSV Import Schedule] Manual import was not accepted');
      throw error;
    }
  });
}
