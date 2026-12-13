import crypto from 'crypto';
import { AlertSeverity } from '@prisma/client';
import { TERMINAL_AGENTS, type TerminalAgent } from '@raspi-system/shared-types';

export type ClientTelemetryLogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
export type ClientTelemetryLogEntry = {
  level: ClientTelemetryLogLevel;
  message: string;
  context?: Record<string, unknown>;
};

export interface TelemetryAlertDecision {
  type: string;
  severity: AlertSeverity;
  message: string;
  details: Record<string, unknown>;
  source: Record<string, unknown>;
  fingerprint: string;
  timestamp: Date;
  dedupeAcrossAcknowledgedAlerts: boolean;
}

const STORAGE_CATEGORY = 'storage_health';
const TERMINAL_CATEGORY = 'terminal_agent_health';
const OS_UPDATE_CATEGORY = 'os_update_health';
const OS_UPDATE_SIGNALS = new Set(['os_security_update_failed', 'os_security_updates_stale']);
const SIMPLE_SIGNAL = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const EPISODE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export { TERMINAL_AGENTS };
export type { TerminalAgent };
const TERMINAL_AGENT_SET: ReadonlySet<string> = new Set(TERMINAL_AGENTS);

/** 端末の部品の異常の警報の型。旧経路(端末のログ)と Pi5 の機器状態の判定で同じ型を使い、件を引き継ぐ。 */
export function terminalAgentAlertType(agent: string, signal: string): string {
  return `terminal-agent-health-${agent}-${signal}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function timestamp(value: unknown): Date {
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

function terminalContext(
  entry: ClientTelemetryLogEntry,
  context: Record<string, unknown>
): Record<string, unknown> | null {
  const action = context.action;
  const agent = context.agent;
  const signal = context.signal;
  const episodeId = context.episodeId;
  const observedAt = context.observedAt;
  const consecutiveFailures = context.consecutiveFailures;
  const validLevel =
    (action === 'unhealthy' && (entry.level === 'WARN' || entry.level === 'ERROR')) ||
    (action === 'recovery' && entry.level === 'INFO');
  if (
    !validLevel ||
    typeof agent !== 'string' ||
    !TERMINAL_AGENT_SET.has(agent) ||
    typeof signal !== 'string' ||
    !SIMPLE_SIGNAL.test(signal) ||
    typeof episodeId !== 'string' ||
    !EPISODE_ID.test(episodeId) ||
    typeof observedAt !== 'string' ||
    Number.isNaN(new Date(observedAt).getTime()) ||
    typeof consecutiveFailures !== 'number' ||
    !Number.isInteger(consecutiveFailures) ||
    consecutiveFailures < 2
  ) {
    return null;
  }
  const safe: Record<string, unknown> = {
    category: TERMINAL_CATEGORY,
    action,
    agent,
    signal,
    severity: entry.level,
    episodeId,
    observedAt,
    consecutiveFailures
  };
  if (
    signal === 'queue' &&
    typeof context.queueSize === 'number' &&
    Number.isInteger(context.queueSize) &&
    context.queueSize >= 0
  ) {
    safe.queueSize = context.queueSize;
  }
  return safe;
}

function osUpdateContext(
  entry: ClientTelemetryLogEntry,
  context: Record<string, unknown>
): Record<string, unknown> | null {
  const { action, signal, episodeId, observedAt, mode } = context;
  const validLevel =
    (action === 'unhealthy' && (entry.level === 'WARN' || entry.level === 'ERROR')) ||
    (action === 'recovery' && entry.level === 'INFO');
  if (
    !validLevel ||
    typeof signal !== 'string' || !OS_UPDATE_SIGNALS.has(signal) ||
    typeof episodeId !== 'string' || EPISODE_ID.exec(episodeId)?.[0] !== episodeId ||
    typeof observedAt !== 'string' || Number.isNaN(new Date(observedAt).getTime()) ||
    (mode !== 'apply' && mode !== 'dry-run')
  ) return null;
  const safe: Record<string, unknown> = {
    category: OS_UPDATE_CATEGORY, action, signal, episodeId,
    observedAt: new Date(observedAt).toISOString(), mode,
    lastSuccessAt: typeof context.lastSuccessAt === 'string' && !Number.isNaN(new Date(context.lastSuccessAt).getTime())
      ? new Date(context.lastSuccessAt).toISOString() : null
  };
  if (signal === 'os_security_update_failed' && action === 'unhealthy' &&
      typeof context.reason === 'string' && SIMPLE_SIGNAL.exec(context.reason)?.[0] === context.reason) {
    safe.reason = context.reason;
  }
  return safe;
}

export function sanitizeClientTelemetryLogEntry(
  entry: ClientTelemetryLogEntry
): ClientTelemetryLogEntry | null {
  if (isRecord(entry.context) && entry.context.category === OS_UPDATE_CATEGORY) {
    const context = osUpdateContext(entry, entry.context);
    if (!context) return null;
    return {
      level: entry.level,
      message: `OS security update ${context.action === 'recovery' ? 'recovered' : 'unhealthy'}: ${context.signal}`,
      context
    };
  }
  if (!isRecord(entry.context) || entry.context.category !== TERMINAL_CATEGORY) {
    return entry;
  }
  const context = terminalContext(entry, entry.context);
  if (!context) return null;
  const action = context.action;
  const agent = String(context.agent);
  const signal = String(context.signal);
  return {
    level: entry.level,
    message:
      action === 'recovery'
        ? `Terminal agent recovered: ${agent}/${signal}`
        : `Terminal agent unhealthy: ${agent}/${signal}`,
    context
  };
}

function fingerprint(parts: readonly string[]): string {
  return crypto.createHash('sha256').update(parts.join(':')).digest('hex');
}

function storageDecision(
  clientId: string,
  entry: ClientTelemetryLogEntry,
  context: Record<string, unknown>
): TelemetryAlertDecision | null {
  if (entry.level !== 'WARN' && entry.level !== 'ERROR') return null;
  const rawSignal = context.signal;
  const signal =
    typeof rawSignal === 'string' && rawSignal.trim() ? rawSignal.trim() : 'unknown_signal';
  const type = `storage-health-${signal}`;
  return {
    type,
    severity: entry.level === 'ERROR' ? AlertSeverity.ERROR : AlertSeverity.WARNING,
    message: `SDカードヘルス異常: ${clientId}: ${entry.message.slice(0, 500)}`,
    details: {
      clientId,
      level: entry.level,
      signal,
      logMessage: entry.message,
      logContext: context
    },
    source: { service: 'status-agent', clientId, category: STORAGE_CATEGORY },
    fingerprint: fingerprint([type, clientId, signal]),
    timestamp: timestamp(context.observedAt),
    dedupeAcrossAcknowledgedAlerts: false
  };
}

function terminalDecision(
  clientId: string,
  entry: ClientTelemetryLogEntry,
  context: Record<string, unknown>
): TelemetryAlertDecision | null {
  const safeContext = terminalContext(entry, context);
  if (!safeContext || safeContext.action !== 'unhealthy') return null;
  const agent = String(safeContext.agent);
  const signal = String(safeContext.signal);
  const episodeId = String(safeContext.episodeId);
  const consecutiveFailures = Number(safeContext.consecutiveFailures);
  const type = terminalAgentAlertType(agent, signal);
  const safeDetails: Record<string, unknown> = {
    clientId,
    level: entry.level,
    agent,
    signal,
    episodeId,
    consecutiveFailures
  };
  if (
    signal === 'queue' &&
    typeof safeContext.queueSize === 'number' &&
    Number.isInteger(safeContext.queueSize) &&
    safeContext.queueSize >= 0
  ) {
    safeDetails.queueSize = safeContext.queueSize;
  }
  return {
    type,
    severity: entry.level === 'ERROR' ? AlertSeverity.ERROR : AlertSeverity.WARNING,
    message: `端末周辺機器異常: ${clientId}: ${agent}/${signal}`,
    details: safeDetails,
    source: { service: 'status-agent', clientId, category: TERMINAL_CATEGORY },
    fingerprint: fingerprint([type, clientId, agent, signal, episodeId]),
    timestamp: timestamp(safeContext.observedAt),
    dedupeAcrossAcknowledgedAlerts: true
  };
}

function osUpdateDecision(
  clientId: string,
  entry: ClientTelemetryLogEntry,
  context: Record<string, unknown>
): TelemetryAlertDecision | null {
  const safeContext = osUpdateContext(entry, context);
  if (!safeContext || safeContext.action !== 'unhealthy') return null;
  const signal = String(safeContext.signal);
  const type = `os-update-health-${signal}`;
  return {
    type,
    severity: AlertSeverity.WARNING,
    message: `OS更新の異常: ${clientId}: ${signal}`,
    details: { clientId, level: entry.level, ...safeContext },
    source: { service: 'status-agent', clientId, category: OS_UPDATE_CATEGORY },
    fingerprint: fingerprint([type, clientId, signal, String(safeContext.episodeId)]),
    timestamp: timestamp(safeContext.observedAt),
    dedupeAcrossAcknowledgedAlerts: true
  };
}

export const KIOSK_ERROR_WINDOW_MS = 10 * 60 * 1000;
export const KIOSK_ALERT_COOLDOWN_MS = 30 * 60 * 1000;
export const KIOSK_NETWORK_ALERT_COOLDOWN_MS = 12 * 60 * 60 * 1000;
export const KIOSK_ERROR_THRESHOLD = 3;
// 回線は、失敗が回数に達してもこの時間だけ様子を見る。中継器の再起動のように自分で戻る切断では知らせない。
export const KIOSK_NETWORK_WAIT_MS = 10 * 60 * 1000;
export const KIOSK_NETWORK_LOOKBACK_MS = 30 * 60 * 1000;
// Every kiosk reports failed requests right after an API restart (deploy); those must not page anyone.
export const KIOSK_ALERT_STARTUP_GRACE_MS = 3 * 60 * 1000;
export function kioskErrorCountSince(now: Date, apiStartedAt: Date, deployWindowEnd: Date | null = null, windowMs = KIOSK_ERROR_WINDOW_MS): Date | null {
  const graceEnd = Math.max(apiStartedAt.getTime() + KIOSK_ALERT_STARTUP_GRACE_MS, deployWindowEnd?.getTime() ?? -Infinity);
  if (now.getTime() < graceEnd) return null;
  return new Date(Math.max(now.getTime() - windowMs, graceEnd));
}
export function kioskErrorCount(context: Record<string, unknown> | undefined): number {
  const count = context?.count;
  return typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : 1;
}
export const KIOSK_NETWORK_ERROR_KINDS = ['api_timeout', 'api_network'] as const;
export function isKioskNetworkError(kind: unknown): boolean {
  return (KIOSK_NETWORK_ERROR_KINDS as readonly unknown[]).includes(kind);
}
/**
 * 回線の失敗が回数に達し、KIOSK_NETWORK_WAIT_MS 後もまだ続いているときだけ、直近の件数を返す。続いていなければ 0。
 * 端末は切れていた間の失敗を後でまとめて送るので、受信時刻ではなく発生時刻(occurredAt)で数える。
 */
export function sustainedKioskNetworkErrorCount(
  rows: readonly { context: unknown; createdAt: Date }[],
  now: Date,
  since: Date
): number {
  const errors = rows.flatMap((row) => {
    const context = isRecord(row.context) ? row.context : undefined;
    if (!isKioskNetworkError(context?.kind)) return [];
    const occurred = typeof context?.occurredAt === 'string' ? Date.parse(context.occurredAt) : NaN;
    const received = row.createdAt.getTime();
    // 時刻が無い・読めない・受信より後のときは受信時刻を使う。
    return [{ at: occurred <= received ? occurred : received, count: kioskErrorCount(context) }];
  }).filter((error) => error.at >= since.getTime()).sort((a, b) => a.at - b.at);
  const countBetween = (from: number, to: number) =>
    errors.reduce((sum, error) => sum + (error.at >= from && error.at <= to ? error.count : 0), 0);
  const reached = errors.find((error) => countBetween(error.at - KIOSK_ERROR_WINDOW_MS, error.at) >= KIOSK_ERROR_THRESHOLD);
  if (!reached) return 0;
  const recent = countBetween(
    Math.max(reached.at + KIOSK_NETWORK_WAIT_MS, now.getTime() - KIOSK_ERROR_WINDOW_MS), now.getTime());
  return recent >= KIOSK_ERROR_THRESHOLD ? recent : 0;
}
function kioskDecision(clientId: string, entry: ClientTelemetryLogEntry, recentCount: number, now: Date): TelemetryAlertDecision | null {
  const context = entry.context!;
  const network = isKioskNetworkError(context.kind);
  // A crash that the kiosk reloaded away by itself counts like any other error.
  const blockingCrash = context.kind === 'render_crash' && context.recoveryDecision !== 'reload';
  if (entry.level !== 'ERROR' || (!blockingCrash && recentCount < KIOSK_ERROR_THRESHOLD)) return null;
  const type = network ? 'kiosk-network-degraded' : 'kiosk-ui-error';
  const cooldown = network ? KIOSK_NETWORK_ALERT_COOLDOWN_MS : KIOSK_ALERT_COOLDOWN_MS;
  const count = Math.max(recentCount, kioskErrorCount(context));
  return {
    type, severity: network ? AlertSeverity.WARNING : AlertSeverity.ERROR,
    message: network
      ? `キオスクの回線が遅い・つながりにくい: ${context.clientDeviceName ?? clientId} / 件数 ${count} / 例 ${context.urlPath ?? '不明'} / 画面自体の異常を示す通知ではありません`
      : `キオスク画面異常: ${context.clientDeviceName ?? clientId} / 画面 ${context.route ?? '不明'} / 種類 ${context.kind ?? '不明'} / 件数 ${count} / 記録番号 ${context.incidentCode ?? '不明'} / requestId ${context.requestId ?? 'なし'}`,
    details: { clientId, ...context, count },
    source: { service: 'kiosk-web', clientId, clientDeviceId: context.clientDeviceId, category: 'kiosk_ui_error' },
    fingerprint: fingerprint([type, String(context.clientDeviceId ?? clientId), String(Math.floor(now.getTime() / cooldown))]),
    timestamp: now,
    dedupeAcrossAcknowledgedAlerts: true
  };
}

export function resolveTelemetryAlertDecision(
  clientId: string,
  entry: ClientTelemetryLogEntry,
  recentCount = 0,
  now = new Date(),
  deployWindowEnd: Date | null = null
): TelemetryAlertDecision | null {
  if (!isRecord(entry.context)) return null;
  if (entry.context.category === OS_UPDATE_CATEGORY) {
    return osUpdateDecision(clientId, entry, entry.context);
  }
  if (entry.context.category === 'kiosk_ui_error') {
    if (deployWindowEnd && now.getTime() < deployWindowEnd.getTime()) return null;
    return kioskDecision(clientId, entry, recentCount, now);
  }
  if (entry.context.category === STORAGE_CATEGORY) {
    return storageDecision(clientId, entry, entry.context);
  }
  if (entry.context.category === TERMINAL_CATEGORY) {
    return terminalDecision(clientId, entry, entry.context);
  }
  return null;
}
