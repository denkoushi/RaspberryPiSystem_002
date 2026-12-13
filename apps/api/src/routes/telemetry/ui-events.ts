import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { authenticate } from '../../lib/auth.js';
import { requireDeviceKeyOrViewer } from '../../lib/device-or-viewer.js';
import { ApiError } from '../../lib/errors.js';

const MAX_EVENTS_PER_REQUEST = 50;
const MAX_META_KEYS = 8;
const MAX_BODY_BYTES = 16 * 1024;

const metaValueSchema = z.union([z.string().max(120), z.number(), z.boolean(), z.null()]);

const uiEventSchema = z
  .object({
    type: z.enum(['page_view', 'ui_action', 'ui_error']),
    screen: z.string().min(1).max(120).regex(/^[^?#]*$/, 'screen must not contain a query string'),
    action: z.string().min(1).max(80).optional(),
    ts: z.union([z.string().datetime({ offset: true }), z.number().int().nonnegative()]).optional(),
    meta: z
      .record(z.string().min(1).max(40), metaValueSchema)
      .refine((meta) => Object.keys(meta).length <= MAX_META_KEYS, `meta must have at most ${MAX_META_KEYS} keys`)
      .optional()
  })
  .strict();

const uiEventsBodySchema = z.object({ events: z.array(uiEventSchema).min(1).max(MAX_EVENTS_PER_REQUEST) }).strict();

async function authenticateUiTelemetry(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (typeof request.headers.authorization === 'string' && request.headers.authorization.trim().length > 0) {
    try {
      await authenticate(request, reply);
      return;
    } catch {
      // Bearer が無効でも有効な x-client-key があれば端末認証へフォールバックする
    }
  }
  await requireDeviceKeyOrViewer(request, reply);
}

/** UI 操作テレメトリ。DB には書かず、構造化ログ(event: 'ui_activity')として出すだけ。 */
export function registerUiEventsRoutes(app: FastifyInstance): void {
  app.post(
    '/telemetry/ui-events',
    { bodyLimit: MAX_BODY_BYTES, config: { rateLimit: { max: 30, timeWindow: '1 minute' } }, preHandler: authenticateUiTelemetry },
    async (request, reply) => {
      const rawEvents = (request.body as { events?: unknown } | null | undefined)?.events;
      if (
        typeof request.body !== 'object' || request.body === null ||
        !Array.isArray(rawEvents) || rawEvents.length < 1 || rawEvents.length > MAX_EVENTS_PER_REQUEST
      ) {
        throw new ApiError(400, 'Invalid telemetry batch', undefined, 'INVALID_TELEMETRY_BATCH');
      }
      const body = uiEventsBodySchema.parse(request.body);
      for (const event of body.events) {
        request.log.info(
          {
            event: 'ui_activity',
            ui: {
              type: event.type,
              screen: event.screen,
              ...(event.action !== undefined ? { action: event.action } : {}),
              ...(event.ts !== undefined ? { clientTs: event.ts } : {}),
              ...(event.meta !== undefined ? { meta: event.meta } : {})
            },
            actor: {
              ...(request.user
                ? { authType: 'user', userId: request.user.id, username: request.user.username, role: request.user.role }
                : { authType: 'client_key' }),
              ip: request.ip,
              requestId: request.id
            }
          },
          'ui_activity'
        );
      }
      return reply.code(202).send({ accepted: body.events.length });
    }
  );
}
