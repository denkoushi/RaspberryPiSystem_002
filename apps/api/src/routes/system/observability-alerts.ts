import type { FastifyInstance } from 'fastify';
import { isPrivateNetworkAddress } from '../../lib/loopback-address.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../../lib/terminal-route-rate-limit.js';
import {
  deliverObservabilityAlerts,
  observabilityAlertsSchema
} from '../../services/kiosk-inquiry/observability-alert-notice.js';

// リバースプロキシ(Caddy)経由の要求はこれらのヘッダーが付く。vmalert からの直接の要求には付かない。
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'x-real-ip'];

/**
 * vmalert → フローティングチャットの通知窓口(Alertmanager v2 互換)。
 * POST /api/system/observability/alerts/api/v2/alerts
 * Docker 内部ネットワークからの直接の接続だけを受け付け、プロキシ経由の外部要求は 404 にする。
 */
export function registerObservabilityAlertsRoute(app: FastifyInstance): void {
  app.post(
    '/system/observability/alerts/api/v2/alerts',
    { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } },
    async (request, reply) => {
      if (!isPrivateNetworkAddress(request.raw.socket.remoteAddress)
        || PROXY_HEADERS.some((header) => request.headers[header] !== undefined)) {
        return reply.status(404).send();
      }
      const parsed = observabilityAlertsSchema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Invalid alert payload' });
      try {
        await deliverObservabilityAlerts(parsed.data);
      } catch (error) {
        request.log.error({ err: error }, 'Failed to deliver observability alerts');
        return reply.status(500).send({ error: 'Failed to deliver alerts' });
      }
      return reply.status(200).send({ status: 'success' });
    }
  );
}
