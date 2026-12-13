import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { env } from '../config/env.js';
import { redactUrlForLog } from '../lib/log-url.js';
import { recordHttpResponse } from '../services/system/http-metrics-counter.js';

const isProdLeanLogging = env.NODE_ENV === 'production';
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const QUIET_MUTATION_ROUTES = new Set([
  '/api/clients/heartbeat',
  '/api/clients/status',
  '/api/clients/logs'
]);
const SLOW_RESPONSE_MS = 1000;

export type RequestLogLevel = 'error' | 'warn' | 'info' | 'debug';

export function resolveRequestLogLevel(
  method: string,
  statusCode: number,
  durationMs: number,
  prodLean: boolean = isProdLeanLogging,
  route?: string
): RequestLogLevel {
  if (statusCode >= 500) return 'error';
  if (statusCode >= 400 || durationMs >= SLOW_RESPONSE_MS) return 'warn';
  if (!prodLean) return 'info';
  if (route && QUIET_MUTATION_ROUTES.has(route)) return 'debug';
  return MUTATING_METHODS.has(method.toUpperCase()) ? 'info' : 'debug';
}

export function buildRequestCompletedPayload(
  request: FastifyRequest,
  statusCode: number,
  durationMs: number
): Record<string, unknown> {
  const includeClientDetail = statusCode === 429 || statusCode === 404;
  // Fastify 標準の req/res シリアライザに食われないよう http キーに出す
  const payload: Record<string, unknown> = {
    event: 'http_request_completed',
    http: {
      requestId: request.id,
      method: request.method,
      url: redactUrlForLog(request.url),
      route: request.routeOptions?.url,
      ip: request.ip,
      statusCode,
      durationMs,
      ...(includeClientDetail
        ? {
            userAgent: request.headers['user-agent'],
            xForwardedFor: request.headers['x-forwarded-for'],
            hostname: request.hostname
          }
        : {})
    }
  };
  if (request.user) {
    payload['actor'] = { userId: request.user.id, role: request.user.role };
  }
  return payload;
}

/**
 * リクエスト完了時に 1 行の構造化ログ(Wide Event)を出すプラグイン
 */
export function registerRequestLogger(app: FastifyInstance): void {
  app.addHook('onRequest', async (request: FastifyRequest) => {
    request.log.debug(
      { http: { requestId: request.id, method: request.method, url: redactUrlForLog(request.url) } },
      'incoming request'
    );
  });

  app.addHook('onResponse', async (request: FastifyRequest, reply: FastifyReply) => {
    const statusCode = reply.statusCode;
    const durationMs = reply.elapsedTime;
    recordHttpResponse(statusCode, durationMs, SLOW_RESPONSE_MS);
    const route = request.routeOptions?.url ?? request.url.split('?')[0];
    const level = resolveRequestLogLevel(request.method, statusCode, durationMs, isProdLeanLogging, route);
    request.log[level](buildRequestCompletedPayload(request, statusCode, durationMs), 'request completed');
  });
}
