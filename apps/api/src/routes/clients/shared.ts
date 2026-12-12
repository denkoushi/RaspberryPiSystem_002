import { z } from 'zod';
import { KIOSK_INITIAL_ROUTE_IDS } from '@raspi-system/shared-types';
import { authorizeRoles } from '../../lib/auth.js';
import { normalizeClientKey } from '../../lib/client-key.js';
import { ApiError } from '../../lib/errors.js';
import { TERMINAL_AGENTS } from '../../services/clients/client-telemetry-alert-policy.js';

// deploy-status の識別子検証と同じ制約。空白を自動補正せず、不正な値を拒否する。
const statusClientIdSchema = z.string().min(1).max(255).refine((value) =>
  value === value.trim() && !Array.from(value).some((char) => {
    const code = char.charCodeAt(0);
    return code <= 0x1f || code === 0x7f;
  }), 'Invalid statusClientId');

/** 管理者 POST /clients 用（inventory / register-clients.sh） */
export const registerClientBodySchema = z.object({
  apiKey: z.string().min(8),
  statusClientId: statusClientIdSchema.optional(),
  name: z.string().min(1),
  location: z.string().max(100).optional().nullable(),
});

/** 端末 POST /clients/heartbeat 用（x-client-key 必須・本文は任意） */
export const clientHeartbeatBodySchema = z.object({
  location: z.string().max(100).optional().nullable(),
});

export const metricSchema = z.object({
  clientId: z.string().min(1),
  hostname: z.string().min(1),
  ipAddress: z.string().min(3),
  cpuUsage: z.number().min(0).max(100),
  memoryUsage: z.number().min(0).max(100),
  diskUsage: z.number().min(0).max(100),
  temperature: z.number().min(-50).max(120).optional(),
  uptimeSeconds: z.number().int().min(0).optional(),
  lastBoot: z.coerce.date().optional(),
  osSecurityUpdate: z.unknown().optional(),
  peripherals: z
    .array(
      z.object({
        agent: z.enum(TERMINAL_AGENTS),
        connected: z.boolean().nullable(),
        expected: z.boolean()
      })
    )
    .max(10)
    .refine((items) => new Set(items.map((item) => item.agent)).size === items.length, 'Duplicate peripheral agent')
    .optional(),
  logs: z
    .array(
      z.object({
        level: z.enum(['DEBUG', 'INFO', 'WARN', 'ERROR']).default('INFO'),
        message: z.string().min(1).max(1000),
        context: z.record(z.string(), z.unknown()).optional()
      })
    )
    .max(20)
    .optional()
});

export const logsPayloadSchema = z.object({
  clientId: z.string().min(1),
  logs: z
    .array(
      z.object({
        level: z.enum(['DEBUG', 'INFO', 'WARN', 'ERROR']).default('INFO'),
        message: z.string().min(1).max(1000),
        context: z.record(z.string(), z.unknown()).optional()
      })
    )
    .min(1)
    .max(50)
});

export const logListQuerySchema = z.object({
  category: z.string().min(1).optional(),
  clientId: z.string().min(1).optional(),
  level: z.enum(['DEBUG', 'INFO', 'WARN', 'ERROR']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  since: z.coerce.date().optional()
});

const clientDisplayNameSchema = z
  .string()
  .max(100)
  .transform((value) => value.trim())
  .refine((value) => value.length > 0, 'name is required');

export const updateClientSchema = z.object({
  statusClientId: statusClientIdSchema.optional(),
  name: clientDisplayNameSchema.optional(),
  location: z.string().max(100).optional().nullable(),
  defaultMode: z.enum(['PHOTO', 'TAG']).optional().nullable(),
  kioskInitialRoute: z.enum(KIOSK_INITIAL_ROUTE_IDS).optional().nullable(),
  haizenEdgeEnabled: z.boolean().optional(),
  haizenScanMode: z.enum(['shelf', 'grinding_arrival']).optional(),
  shelfLayoutEditEnabled: z.boolean().optional(),
  procedureBoardEnabled: z.boolean().optional(),
  planningBoardOfflineEnabled: z.boolean().optional(),
  /** 明示拠点（Site.key）。null で未設定（location 文字列からの推測）に戻す */
  siteKey: z.string().trim().min(1).max(50).optional().nullable(),
  isSignage: z.boolean().optional(),
  signagePreviewTargetDeviceId: z.string().guid().nullable().optional(),
  signagePreviewTargetApiKey: z.never().optional(),
  canProxyOtherDevices: z.boolean().optional()
});

export const requireClientKey = (headerValue: unknown): string => {
  const clientKey = normalizeClientKey(headerValue);
  if (!clientKey) {
    throw new ApiError(401, 'クライアントキーが必要です', undefined, 'CLIENT_KEY_REQUIRED');
  }
  return clientKey;
};

export const canManage = authorizeRoles('ADMIN', 'MANAGER');
export const canViewStatus = authorizeRoles('ADMIN', 'MANAGER', 'VIEWER');
