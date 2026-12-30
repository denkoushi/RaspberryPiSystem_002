import { claimStatusClientId } from './status-client-id-claim.js';
import type { ClientDevice } from '@prisma/client';
import { resolveSignagePreviewTargetInput } from './signage-preview-target.service.js';
import { Prisma } from '@prisma/client';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/client';

import { lockByTextKey } from '../../lib/advisory-lock.js';
import { prisma } from '../../lib/prisma.js';
import { ApiError } from '../../lib/errors.js';
import { isForeignKeyViolation } from '../../lib/prisma-errors.js';
import { inventoryKey, loadClientInventories, saveInventory } from './network-device.service.js';
import { logger } from '../../lib/logger.js';
import { buildExplicitSiteMap, invalidateSiteDirectory } from '../../lib/site-directory.js';
import { resolveDeviceScopeKey, resolveSiteKeyFromScopeKey } from '../../lib/location-scope-resolver.js';
import { loadAlertsDispatcherConfig, resolveRouteKey } from '../alerts/alerts-config.js';
import {
  resolveTelemetryAlertDecision,
  kioskErrorCount,
  kioskErrorCountSince,
  isKioskNetworkError,
  KIOSK_ERROR_WINDOW_MS,
  KIOSK_NETWORK_LOOKBACK_MS,
  sustainedKioskNetworkErrorCount,
  KIOSK_ALERT_COOLDOWN_MS,
  KIOSK_NETWORK_ALERT_COOLDOWN_MS,
  sanitizeClientTelemetryLogEntry,
  TERMINAL_AGENTS,
  type ClientTelemetryLogEntry
} from './client-telemetry-alert-policy.js';

import { createAlertWithSlackDelivery } from './client-telemetry-alert-store.js';
import { deployWindowEndedAt } from './kiosk-deploy-window.js';
import { loadHeartbeatAlertConfig } from './client-heartbeat-alert-policy.js';

const isKioskLog = (entry: ClientTelemetryLogEntry) =>
  entry.context?.category === 'kiosk_ui_error' || entry.context?.category === 'kiosk_net_stats' || entry.context?.category === 'sessaku-pieces';

/** tx を渡したときは通知もそのトランザクションに入れ、失敗は投げ返す(状態の保存と一緒に戻すため)。 */
export type DeliverTelemetryNotice = (
  clientId: string,
  entry: ClientTelemetryLogEntry,
  tx?: Prisma.TransactionClient
) => Promise<void>;

async function createTelemetrySlackAlerts(params: {
  clientId: string;
  logs: ClientTelemetryLogEntry[];
  requestId: string;
  deliverNotice: DeliverTelemetryNotice;
}): Promise<void> {
  try {
    const config = await loadAlertsDispatcherConfig();

    for (const entry of params.logs) {
      const kiosk = entry.context?.category === 'kiosk_ui_error';
      const network = kiosk && isKioskNetworkError(entry.context?.kind);
      const now = new Date();
      const deployWindowEnd = kiosk ? await deployWindowEndedAt(params.clientId, now) : null;
      if (entry.level === 'ERROR' && deployWindowEnd && now.getTime() < deployWindowEnd.getTime()) {
        logger.info({ clientId: params.clientId, reason: 'kiosk-deploy-window' }, '[ClientTelemetry] suppressed kiosk alert');
      }
      let recentCount = 0;
      const deviceId = entry.context?.clientDeviceId;
      const countSince = kioskErrorCountSince(now, new Date(now.getTime() - process.uptime() * 1000), deployWindowEnd,
        network ? KIOSK_NETWORK_LOOKBACK_MS : KIOSK_ERROR_WINDOW_MS);
      if (kiosk && entry.level === 'ERROR' && countSince) {
        const recentLogs = await prisma.clientLog.findMany({
          where: {
            ...(typeof deviceId === 'string' ? {} : { clientId: params.clientId }),
            level: 'ERROR', createdAt: { gte: countSince },
            AND: [
              { context: { path: ['category'], equals: 'kiosk_ui_error' } },
              ...(typeof deviceId === 'string' ? [{ context: { path: ['clientDeviceId'], equals: deviceId } }] : [])
            ]
          }, select: { context: true, createdAt: true }
        });
        recentCount = network ? sustainedKioskNetworkErrorCount(recentLogs, now, countSince) : recentLogs.reduce((sum, row) => {
          const context = row.context as Record<string, unknown> | undefined;
          return sum + (!isKioskNetworkError(context?.kind) ? kioskErrorCount(context) : 0);
        }, 0);
      }
      const decision = resolveTelemetryAlertDecision(params.clientId, entry, recentCount, now, deployWindowEnd);
      const osUpdate = entry.context?.category === 'os_update_health';
      if ((entry.context?.category === 'terminal_agent_health' || osUpdate) && entry.context?.action === 'recovery') {
        await params.deliverNotice(params.clientId, entry);
      }
      if (!decision) continue;

      // 画面の通知は時刻の区切りをまたいでも同じ端末・種類で判定する。
      const alertKey = kiosk ? JSON.stringify([decision.type, deviceId ?? params.clientId]) : decision.fingerprint;
      await prisma.$transaction(async tx => {
        await lockByTextKey(tx, 'telemetry-alert:' + alertKey);
        const existingOpenAlert = await tx.alert.findFirst({
          where: {
            ...(kiosk ? {
              type: decision.type,
              timestamp: { gt: new Date(now.getTime() - (decision.type === 'kiosk-network-degraded' ? KIOSK_NETWORK_ALERT_COOLDOWN_MS : KIOSK_ALERT_COOLDOWN_MS)) },
              source: { path: [typeof deviceId === 'string' ? 'clientDeviceId' : 'clientId'], equals: deviceId ?? params.clientId }
            } : { fingerprint: decision.fingerprint }),
            ...(decision.dedupeAcrossAcknowledgedAlerts ? {} : { acknowledged: false })
          },
          select: { id: true }
        });
        if (existingOpenAlert) return;

        const routeKey = resolveRouteKey(kiosk ? 'terminal-agent-health-kiosk-ui' : decision.type, config.routing);
        await createAlertWithSlackDelivery({
          alert: decision,
          routeKey,
          requestId: params.requestId,
          skipDelivery: osUpdate,
          tx
        });
      });
      await params.deliverNotice(params.clientId, entry);
    }
  } catch (error) {
    logger.warn({ err: error, clientId: params.clientId }, '[ClientTelemetry] failed to create telemetry alert');
  }
}

/**
 * 管理者のみ: 端末を inventory 等から登録・再同期する（create + update の upsert）。
 * update では表示名を上書きしない（管理画面の手動編集と競合させない）。
 */
/** 空文字・空白だけの location は「指定なし」とし、既存値を消さない。 */
function normalizeOptionalLocation(location: string | null | undefined): string | undefined {
  const trimmed = location?.trim();
  return trimmed ? trimmed : undefined;
}

/** 拠点を決められない新しい端末に入れる拠点。端末はすべて同じ拠点で使い、三島/仙台は画面の切り替えで分ける。 */
export const DEFAULT_SITE_KEY_FOR_NEW_DEVICE = '第2工場';

async function findRegisteredSiteKey(key: string): Promise<string | undefined> {
  const site = await prisma.site.findUnique({ where: { key }, select: { key: true } });
  return site?.key;
}

/**
 * 新規登録時だけ、明示拠点を決めて保存する。location の「拠点 - 端末」の拠点部分（区切りが無ければ場所全体）が登録済み拠点ならそれを使い、
 * そうでなければ既定の拠点（登録済みのときだけ）にする。実行時には推測しないため、ここで一度だけ明示値にして
 * 管理画面で見える・直せる形にする。
 */
async function resolveRegisteredSiteKeyForNewDevice(location: string | undefined, name: string): Promise<string | undefined> {
  // 場所があれば「拠点 - 端末」の拠点部分（区切りが無ければ場所全体）。場所が無ければ、端末名が拠点名そのものの
  // ときだけ（実行時の拠点の解決が端末名の完全一致だけを拠点とみなすのと同じ扱い）。
  const scopeKey = resolveDeviceScopeKey({ location, name });
  const fromLocation = await findRegisteredSiteKey(location ? resolveSiteKeyFromScopeKey(location) : scopeKey);
  if (fromLocation) return fromLocation;
  // 同じ場所の端末に拠点が一意に決まっていれば、それに合わせる（実行時の拠点の解決と同じ対応表で判定する。
  // 食い違うと、その場所の端末がすべて拠点を決められなくなる）。
  const rows = await prisma.clientDevice.findMany({
    where: { siteKey: { not: null } },
    select: { name: true, location: true, siteKey: true },
  });
  const sameScope = buildExplicitSiteMap(rows).get(scopeKey);
  if (sameScope) return sameScope;
  return findRegisteredSiteKey(DEFAULT_SITE_KEY_FOR_NEW_DEVICE);
}

export async function registerClientDeviceAdmin(params: {
  apiKey: string;
  statusClientId?: string;
  name: string;
  location?: string | null;
}) {
  const now = new Date();
  const location = normalizeOptionalLocation(params.location);
  const siteKeyForNewDevice = await resolveRegisteredSiteKeyForNewDevice(location, params.name);
  const device = await prisma.clientDevice.upsert({
    where: { apiKey: params.apiKey },
    update: {
      ...(params.statusClientId !== undefined ? { statusClientId: params.statusClientId } : {}),
      lastSeenAt: now,
    },
    create: {
      ...(params.statusClientId !== undefined ? { statusClientId: params.statusClientId } : {}),
      name: params.name,
      location,
      siteKey: siteKeyForNewDevice,
      apiKey: params.apiKey,
      isSignage: params.apiKey.toLowerCase().includes('signage'),
      lastSeenAt: now,
    },
  });
  // location が変わると端末スコープキーが変わるため、拠点の対応表を読み直させる。
  invalidateSiteDirectory();
  return device;
}

/**
 * 登録済み端末のみ: x-client-key 相当のキーで生存通知（lastSeen）。
 * 未登録キーは 404。
 */
export async function touchClientHeartbeat(params: { clientKey: string; inventory?: unknown }) {
  const now = new Date();
  try {
    const device = await prisma.clientDevice.update({
      where: { apiKey: params.clientKey },
      data: {
        lastSeenAt: now,
      },
    });
    if (params.inventory !== undefined) {
      // 保存の失敗はそのまま返し、端末に送り直させる。
      await saveInventory(inventoryKey(device), params.inventory, now);
    }
    return device;
  } catch (error) {
    if (error instanceof PrismaClientKnownRequestError && error.code === 'P2025') {
      throw new ApiError(404, 'クライアントデバイスが見つかりません', undefined, 'CLIENT_DEVICE_NOT_FOUND');
    }
    throw error;
  }
}

async function requireRegisteredClientDevice(clientKey: string, data: {
  lastSeenAt: Date;
  statusClientId?: string;
}) {
  try {
    return await prisma.clientDevice.update({
      where: { apiKey: clientKey },
      data,
    });
  } catch (error) {
    if (error instanceof PrismaClientKnownRequestError && error.code === 'P2025') {
      throw new ApiError(404, 'クライアントデバイスが見つかりません', undefined, 'CLIENT_DEVICE_NOT_FOUND');
    }
    throw error;
  }
}

export function listClientDevices(options: { omitApiKey: true }): Promise<Omit<ClientDevice, 'apiKey'>[]>;
export function listClientDevices(): Promise<ClientDevice[]>;
export async function listClientDevices(options?: { omitApiKey: true }) {
  return prisma.clientDevice.findMany({
    orderBy: { name: 'asc' },
    ...(options?.omitApiKey ? { omit: { apiKey: true } } : {})
  });
}

export async function updateClientDevice(params: {
  id: string;
  statusClientId?: string;
  name?: string;
  location?: string | null;
  defaultMode?: 'PHOTO' | 'TAG' | null;
  kioskInitialRoute?: string | null;
  haizenEdgeEnabled?: boolean;
  haizenScanMode?: 'shelf' | 'grinding_arrival';
  shelfLayoutEditEnabled?: boolean;
  procedureBoardEnabled?: boolean;
  selfInspectionNameAuthEnabled?: boolean;
  planningBoardOfflineEnabled?: boolean;
  localOperationEnabled?: boolean;
  siteKey?: string | null;
  canProxyOtherDevices?: boolean;
  isSignage?: boolean;
  signagePreviewTargetDeviceId?: string | null;
}) {
  try {
    const previewTarget = params.signagePreviewTargetDeviceId !== undefined
      ? await resolveSignagePreviewTargetInput(params)
      : {};
    const updated = await prisma.clientDevice.update({
      where: { id: params.id },
      data: {
        ...(params.statusClientId !== undefined ? { statusClientId: params.statusClientId } : {}),
        ...previewTarget,
        ...(params.isSignage !== undefined ? { isSignage: params.isSignage } : {}),
        name: params.name ?? undefined,
        ...(params.location !== undefined ? { location: params.location } : {}),
        defaultMode: params.defaultMode ?? undefined,
        ...(params.kioskInitialRoute !== undefined ? { kioskInitialRoute: params.kioskInitialRoute } : {}),
        ...(params.haizenScanMode !== undefined ? { haizenScanMode: params.haizenScanMode } : {}),
        ...(params.haizenEdgeEnabled !== undefined ? { haizenEdgeEnabled: params.haizenEdgeEnabled } : {}),
        ...(params.procedureBoardEnabled !== undefined ? { procedureBoardEnabled: params.procedureBoardEnabled } : {}),
        ...(params.selfInspectionNameAuthEnabled !== undefined ? { selfInspectionNameAuthEnabled: params.selfInspectionNameAuthEnabled } : {}),
        ...(params.planningBoardOfflineEnabled !== undefined ? { planningBoardOfflineEnabled: params.planningBoardOfflineEnabled } : {}),
        ...(params.localOperationEnabled !== undefined ? { localOperationEnabled: params.localOperationEnabled } : {}),
        ...(params.shelfLayoutEditEnabled !== undefined
          ? { shelfLayoutEditEnabled: params.shelfLayoutEditEnabled }
          : {}),
        ...(params.siteKey !== undefined ? { siteKey: params.siteKey } : {}),
        ...(params.canProxyOtherDevices !== undefined
          ? { canProxyOtherDevices: params.canProxyOtherDevices }
          : {})
      }
    });
    // 拠点・端末名（location 未設定時の端末スコープキー）の変更を、次のリクエストから反映する。
    if (params.siteKey !== undefined || params.name !== undefined || params.location !== undefined) {
      invalidateSiteDirectory();
    }
    return updated;
  } catch (error) {
    if (error instanceof PrismaClientKnownRequestError && error.code === 'P2025') {
      throw new ApiError(404, 'クライアントデバイスが見つかりません');
    }
    if (isForeignKeyViolation(error)) {
      throw new ApiError(400, '指定された拠点は登録されていません', undefined, 'UNKNOWN_SITE');
    }
    throw error;
  }
}

export async function upsertClientStatus(params: {
  clientKey: string;
  metrics: {
    clientId: string;
    hostname: string;
    ipAddress: string;
    cpuUsage: number;
    memoryUsage: number;
    diskUsage: number;
    temperature?: number;
    uptimeSeconds?: number;
    lastBoot?: Date;
    inventory?: unknown;
    logs?: ClientTelemetryLogEntry[];
  };
  requestId: string;
  deliverNotice: DeliverTelemetryNotice;
}) {
  const { clientKey, metrics, requestId } = params;
  const now = new Date();

  const registeredDevice = await prisma.clientDevice.findUnique({ where: { apiKey: clientKey } });
  if (!registeredDevice) {
    throw new ApiError(404, 'クライアントデバイスが見つかりません', undefined, 'CLIENT_DEVICE_NOT_FOUND');
  }
  const statusClientId = registeredDevice.statusClientId ?? metrics.clientId;
  if (registeredDevice.statusClientId != null && registeredDevice.statusClientId !== metrics.clientId) {
    logger.warn({ storedClientId: registeredDevice.statusClientId, payloadClientId: metrics.clientId },
      '[ClientTelemetry] status client ID differs from registered value');
  }
  if (registeredDevice.statusClientId == null) {
    await claimStatusClientId(registeredDevice.id, statusClientId);
  }
  const clientDevice = await requireRegisteredClientDevice(clientKey, {
    lastSeenAt: now
  });

  const status = await prisma.clientStatus.upsert({
    where: { clientId: statusClientId },
    create: {
      clientId: statusClientId,
      hostname: metrics.hostname,
      ipAddress: metrics.ipAddress,
      cpuUsage: metrics.cpuUsage,
      memoryUsage: metrics.memoryUsage,
      diskUsage: metrics.diskUsage,
      temperature: metrics.temperature,
      uptimeSeconds: metrics.uptimeSeconds,
      lastBoot: metrics.lastBoot,
      lastSeen: now
    },
    update: {
      hostname: metrics.hostname,
      ipAddress: metrics.ipAddress,
      cpuUsage: metrics.cpuUsage,
      memoryUsage: metrics.memoryUsage,
      diskUsage: metrics.diskUsage,
      temperature: metrics.temperature,
      uptimeSeconds: metrics.uptimeSeconds,
      lastBoot: metrics.lastBoot,
      lastSeen: now
    }
  });

  if (metrics.inventory !== undefined) {
    try {
      await saveInventory(statusClientId, metrics.inventory, now);
    } catch {
      logger.warn({ clientId: statusClientId, requestId }, '[ClientTelemetry] 機器台帳の保存に失敗しました');
    }
  }

  const logEntries = (metrics.logs ?? [])
    .map(sanitizeClientTelemetryLogEntry)
    .filter((entry): entry is ClientTelemetryLogEntry => entry !== null);
  for (const entry of logEntries) {
    if (isKioskLog(entry)) {
      entry.context = { ...entry.context, clientDeviceId: clientDevice.id, clientDeviceName: clientDevice.name };
    }
  }
  if (logEntries.length > 0) {
    await prisma.clientLog.createMany({
      data: logEntries.map((entry) => ({
        clientId: statusClientId,
        level: entry.level,
        message: entry.message.slice(0, 1000),
        context: entry.context ? (entry.context as Prisma.InputJsonValue) : undefined
      }))
    });
    await createTelemetrySlackAlerts({
      clientId: statusClientId,
      logs: logEntries,
      requestId,
      deliverNotice: params.deliverNotice
    });
  }

  return {
    response: {
      requestId,
      statusId: status.id,
      clientDeviceId: clientDevice.id,
      logsStored: logEntries.length
    },
    statusClientId,
    receivedAt: now
  };
}

export async function storeClientLogs(params: {
  clientKey: string;
  clientId: string;
  logs: ClientTelemetryLogEntry[];
  requestId: string;
  deliverNotice: DeliverTelemetryNotice;
}) {
  const { clientKey, requestId } = params;
  const logs = params.logs
    .map(sanitizeClientTelemetryLogEntry)
    .filter((entry): entry is ClientTelemetryLogEntry => entry !== null);
  const clientDevice = await requireRegisteredClientDevice(clientKey, { lastSeenAt: new Date() });
  let clientId = clientDevice.statusClientId;
  if (clientId == null) {
    const existing = await prisma.clientDevice.findFirst({ where: { statusClientId: params.clientId, id: { not: clientDevice.id } } });
    if (existing) throw new ApiError(409, '監視端末IDはすでに登録されています');
    clientId = params.clientId;
  }
  for (const entry of logs) {
    if (isKioskLog(entry)) {
      entry.context = { ...entry.context, clientDeviceId: clientDevice.id, clientDeviceName: clientDevice.name };
    }
  }

  await prisma.clientLog.createMany({
    data: logs.map((entry) => ({
      clientId,
      level: entry.level,
      message: entry.message.slice(0, 1000),
      context: entry.context ? (entry.context as Prisma.InputJsonValue) : undefined
    }))
  });
  await createTelemetrySlackAlerts({ clientId, logs: logs.filter((entry) => entry.context?.category !== 'kiosk_ui_error'), requestId, deliverNotice: params.deliverNotice });
  await createTelemetrySlackAlerts({ clientId, logs: logs.filter((entry) => entry.context?.category === 'kiosk_ui_error'), requestId, deliverNotice: params.deliverNotice });

  return { requestId, logsStored: logs.length };
}

export async function getClientStatusesWithLatestLogs(requestId: string) {
  const statuses = await prisma.clientStatus.findMany({
    orderBy: { hostname: 'asc' }
  });

  const staleThresholdMs = loadHeartbeatAlertConfig().staleAfterMs;
  const clientIds = statuses.map((status) => status.clientId);
  let groupedLogs = new Map<string, { level: string; message: string; createdAt: Date }[]>();
  if (clientIds.length > 0) {
    const logs = await prisma.clientLog.findMany({
      where: { clientId: { in: clientIds } },
      orderBy: { createdAt: 'desc' },
      take: clientIds.length * 5
    });
    groupedLogs = logs.reduce((map, log) => {
      const existing = map.get(log.clientId) ?? [];
      if (existing.length < 5) {
        existing.push({
          level: log.level,
          message: log.message,
          createdAt: log.createdAt
        });
        map.set(log.clientId, existing);
      }
      return map;
    }, new Map<string, { level: string; message: string; createdAt: Date }[]>());
  }

  const peripheralRows = clientIds.length > 0
    ? await prisma.clientPeripheralState.findMany({ where: { clientId: { in: clientIds } } })
    : [];
  const alertIds = peripheralRows.flatMap((row) => (row.alertId ? [row.alertId] : []));
  const openAlerts = alertIds.length > 0
    ? await prisma.alert.findMany({ where: { id: { in: alertIds }, acknowledged: false }, select: { id: true } })
    : [];
  const openAlertIds = new Set(openAlerts.map((alert) => alert.id));
  const inventoryByClientId = clientIds.length > 0 ? await loadClientInventories(clientIds) : new Map();

  return {
    requestId,
    clients: statuses.map((status) => {
      const lastSeen = status.lastSeen ?? status.updatedAt;
      const stale = Date.now() - lastSeen.getTime() > staleThresholdMs;
      const peripherals = peripheralRows
        .filter((row) => row.clientId === status.clientId)
        .sort((a, b) => TERMINAL_AGENTS.indexOf(a.agent as never) - TERMINAL_AGENTS.indexOf(b.agent as never))
        .map((row) => ({
          agent: row.agent,
          state: row.state,
          alertOpen: row.alertId !== null && openAlertIds.has(row.alertId),
          acknowledged: row.alertId !== null && !openAlertIds.has(row.alertId),
          // 端末の報告が止まったか、機器の応答が取れない間は、最後の状態を今の状態として見せない。
          stale: stale || Date.now() - row.observedAt.getTime() > staleThresholdMs
        }));
      return {
        clientId: status.clientId,
        hostname: status.hostname,
        ipAddress: status.ipAddress,
        cpuUsage: status.cpuUsage,
        memoryUsage: status.memoryUsage,
        diskUsage: status.diskUsage,
        temperature: status.temperature,
        uptimeSeconds: status.uptimeSeconds,
        lastBoot: status.lastBoot,
        lastSeen,
        stale,
        latestLogs: groupedLogs.get(status.clientId) ?? [],
        peripherals,
        inventory: inventoryByClientId.get(status.clientId) ?? null
      };
    })
  };
}

export async function listClientLogs(params: {
  requestId: string;
  clientId?: string;
  level?: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
  category?: string;
  limit: number;
  since?: Date;
}) {
  const logs = await prisma.clientLog.findMany({
    where: {
      clientId: params.clientId ?? undefined,
      level: params.level ?? undefined,
      context: params.category ? { path: ['category'], equals: params.category } : undefined,
      createdAt: params.since ? { gte: params.since } : undefined
    },
    orderBy: { createdAt: 'desc' },
    take: params.limit
  });
  return { requestId: params.requestId, logs };
}
