import type { FastifyRequest } from 'fastify';

type AuditLogger = {
  info: (obj: object, msg?: string) => void;
  warn: (obj: object, msg?: string) => void;
};

export type AuditActor = {
  userId?: string;
  username?: string;
  role?: string;
  ip?: string;
  requestId?: string;
};

export type AuditEventPayload = {
  action: string;
  outcome: 'success' | 'failure';
  actor?: AuditActor;
  resource: { type: string; id?: string };
  reason?: string;
  metadata?: Record<string, unknown>;
};

const SENSITIVE_KEY = /pass(word|wd)?|token|secret|api[-_]?key|client[-_]?key|authorization|cookie|backup[-_]?code|totp|credential/i;
const MAX_DEPTH = 3;
const MAX_STRING_LENGTH = 300;

function sanitize(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return value.length > MAX_STRING_LENGTH ? `${value.slice(0, MAX_STRING_LENGTH)}…` : value;
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value === undefined) return undefined;
  if (depth >= MAX_DEPTH) return '[TRUNCATED]';
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitize(item, depth + 1));
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        SENSITIVE_KEY.test(key) ? '[REDACTED]' : sanitize(item, depth + 1)
      ])
    );
  }
  return String(value);
}

/** 認証・マスタ更新などの監査イベントを `event: 'audit_event'` の構造化ログとして出す。DB には書かない。 */
export function emitAuditEvent(logger: AuditLogger, payload: AuditEventPayload): void {
  const entry = {
    event: 'audit_event',
    audit: {
      action: payload.action,
      outcome: payload.outcome,
      actor: payload.actor ?? {},
      resource: payload.resource,
      ...(payload.reason !== undefined ? { reason: payload.reason } : {}),
      ...(payload.metadata ? { metadata: sanitize(payload.metadata, 0) } : {})
    }
  };
  if (payload.outcome === 'failure') logger.warn(entry, 'audit_event');
  else logger.info(entry, 'audit_event');
}

/** リクエストから監査ログの actor を組み立てる。認証前は username などを明示的に渡す。 */
export function auditActorFromRequest(request: FastifyRequest, override: Partial<AuditActor> = {}): AuditActor {
  const actor: AuditActor = {
    userId: request.user?.id,
    username: request.user?.username,
    role: request.user?.role,
    ip: request.ip,
    requestId: request.id,
    ...override
  };
  return Object.fromEntries(Object.entries(actor).filter(([, v]) => v !== undefined)) as AuditActor;
}

function failureReason(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  if (typeof code === 'string' && code) return code.slice(0, 120);
  // 生の error.message は入力値などの機微情報を含み得るため記録しない
  if (error instanceof Error && error.name && error.name !== 'Error') return error.name.slice(0, 120);
  return 'UNKNOWN_ERROR';
}

/** 失敗時に監査ログを出してから元のエラーを再スローする。 */
export async function withAuditFailure<T>(
  logger: AuditLogger,
  failure: Omit<AuditEventPayload, 'outcome' | 'reason'>,
  run: () => Promise<T>
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    emitAuditEvent(logger, {
      ...failure,
      outcome: 'failure',
      reason: failureReason(error),
      metadata: {
        ...failure.metadata,
        ...(typeof (error as { statusCode?: unknown })?.statusCode === 'number' ? { statusCode: (error as { statusCode: number }).statusCode } : {})
      }
    });
    throw error;
  }
}
