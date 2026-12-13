import { BlockList, isIP } from 'node:net';
import type { FastifyInstance } from 'fastify';
import {
  deliverObservabilityAlerts,
  observabilityAlertsSchema
} from '../../services/kiosk-inquiry/observability-alert-notice.js';

const internalAddresses = new BlockList();
internalAddresses.addSubnet('127.0.0.0', 8, 'ipv4');
internalAddresses.addSubnet('10.0.0.0', 8, 'ipv4');
internalAddresses.addSubnet('172.16.0.0', 12, 'ipv4');
internalAddresses.addSubnet('192.168.0.0', 16, 'ipv4');
internalAddresses.addAddress('::1', 'ipv6');
internalAddresses.addSubnet('fc00::', 7, 'ipv6');

// リバースプロキシ(Caddy)経由の要求はこれらのヘッダーが付く。vmalert からの直接の要求には付かない。
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'x-real-ip'];

function isInternalSocketAddress(address: string | undefined): boolean {
  if (!address) return false;
  const ip = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address;
  const family = isIP(ip);
  return family !== 0 && internalAddresses.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

/**
 * vmalert → フローティングチャットの通知窓口(Alertmanager v2 互換)。
 * POST /api/system/observability/alerts/api/v2/alerts
 * Docker 内部ネットワークからの直接の接続だけを受け付け、プロキシ経由の外部要求は 404 にする。
 */
export function registerObservabilityAlertsRoute(app: FastifyInstance): void {
  app.post('/system/observability/alerts/api/v2/alerts', async (request, reply) => {
    if (!isInternalSocketAddress(request.raw.socket.remoteAddress)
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
  });
}
