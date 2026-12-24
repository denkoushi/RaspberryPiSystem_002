import { z } from 'zod';

export const ingestTuningEnvShape = {
  CSV_FKOBAINO_AGE_PRUNE_ENABLED: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
    z.enum(['true', 'false']).default('true')
  ).transform((v) => v === 'true'),
  CSV_APPEND_RAW_ROW_PRUNE_ENABLED: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
    z.enum(['true', 'false']).default('true')
  ).transform((v) => v === 'true'),
  D_SCHEDULE_MINUTES_MIN_SEIBAN_RATIO: z.coerce.number().min(0).max(1).default(0.5),
  D_SCHEDULE_MINUTES_LARGE_CHANGE_DAYS: z.coerce.number().int().min(1).max(3650).default(60),
  D_SCHEDULE_MINUTES_MAX_LARGE_CHANGE_RATIO: z.coerce.number().min(0).max(1).default(0.3),
  D_SCHEDULE_MINUTES_MIN_COMPARED: z.coerce.number().int().min(1).max(100000).default(10),
  GRINDING_PLANNING_BOARD_LOAD_SOURCE_CACHE_ENABLED: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
    z.enum(['true', 'false']).default('true')
  ).transform((v) => v === 'true'),
  GRINDING_PLANNING_BOARD_STARTUP_WARMUP_ENABLED: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
    z.enum(['true', 'false']).default('true')
  ).transform((v) => v === 'true'),
  GRINDING_PLANNING_BOARD_STARTUP_WARMUP_DELAY_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(45_000),
  // Gmail trash cleanup (processed label in trash -> hard delete)
  GMAIL_TRASH_CLEANUP_ENABLED: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
    z.enum(['true', 'false']).default('true')
  ),
  GMAIL_TRASH_CLEANUP_CRON: z.string().default('0 3 * * *'),
  GMAIL_TRASH_CLEANUP_LABEL: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim() : v),
    z.string().min(1).default('rps_processed')
  ),
  // FKOJUNST_Status mail raw の上書き済み旧行を32バケットに分け、1回あたり上限まで削除する。
  // 削除後の全件同期は省略。本番 dry-run（2026-11-14: 候補 91,380、maxBucketScanned 32,656、65 秒）を確認して既定 ON。
  FKOJUNST_MAIL_PRUNE_ENABLED: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
    z.enum(['true', 'false']).default('true')
  ).transform((v) => v === 'true'),
  FKOJUNST_MAIL_PRUNE_CRON: z.string().default('40 3 * * *'),
  FKOJUNST_MAIL_PRUNE_MAX_DELETE: z.coerce.number().int().min(1).default(20_000),
  DUE_MGMT_TUNING_ENABLED: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
    z.enum(['true', 'false']).default('true')
  ).transform((v) => v === 'true'),
  DUE_MGMT_TUNING_CRON: z.string().default('15 2 * * *'),
  DUE_MGMT_TUNING_LOCATIONS: z.string().default('shared-global-rank'),
  DUE_MGMT_TUNING_IMPROVEMENT_STREAK_REQUIRED: z.coerce.number().int().min(1).max(14).default(2),
  DUE_MGMT_TUNING_MAX_WEIGHT_DELTA: z.coerce.number().min(0.01).max(0.5).default(0.08),
  DUE_MGMT_TUNING_EXCLUDED_DATES: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().optional()
  ),
  DUE_MGMT_TUNING_EXCLUDE_WEEKENDS: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
    z.enum(['true', 'false']).default('true')
  ).transform((v) => v === 'true'),
} as const;
