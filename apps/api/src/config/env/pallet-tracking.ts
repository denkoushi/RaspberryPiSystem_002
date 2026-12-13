import { z } from 'zod';

const emptyToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

export const palletTrackingEnvShape = {
  PALLET_TRACKING_ENABLED: z
    .preprocess((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v), z.enum(['true', 'false']).default('false'))
    .transform((v) => v === 'true'),
  PALLET_VISION_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  /** 未設定のときは PHOTO_TOOL_EMBEDDING_API_KEY を使う（同じ gateway の鍵） */
  PALLET_VISION_API_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  PALLET_VISION_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).default(60000),
  /** 32 バイトの base64。未設定のときは JWT_ACCESS_SECRET から導出する */
  PALLET_CAMERA_SECRET_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  PALLET_TRACKING_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  PALLET_TRACKING_MAX_BYTES: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).default(80e9),
  PALLET_TRACKING_MAX_LAG_SEC: z.coerce.number().int().min(10).max(86400).default(600),
};
