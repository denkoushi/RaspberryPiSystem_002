import { z } from 'zod';

import { authorizeRoles } from '../../lib/auth.js';
import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import type { FastifyInstance } from 'fastify';

import {
  assignNetworkRadio,
  bssidSchema,
  listNetworkDevices,
  networkEditSchema,
  updateNetworkDevice
} from '../../services/clients/network-device.service.js';
import { applyPeripheralReports } from '../../services/clients/client-peripheral-state.service.js';
import { parsePeripheralReports } from '../../services/clients/client-peripheral-state-policy.js';
import { deliverTelemetryNotice } from '../../services/kiosk-inquiry/system-notice-sources.js';
import { processOsSecurityUpdateStatus } from '../../services/advisory-check/os-security-early-update.js';
import {
  getClientStatusesWithLatestLogs,
  listClientDevices,
  listClientLogs,
  registerClientDeviceAdmin,
  storeClientLogs,
  touchClientHeartbeat,
  updateClientDevice,
  upsertClientStatus
} from '../../services/clients/client-telemetry.service.js';
import {
  canManage,
  canViewStatus,
  clientHeartbeatBodySchema,
  logListQuerySchema,
  logsPayloadSchema,
  metricSchema,
  registerClientBodySchema,
  requireClientKey,
  updateClientSchema
} from './shared.js';

export async function registerClientCoreRoutes(app: FastifyInstance): Promise<void> {
  app.post('/clients', { preHandler: authorizeRoles('ADMIN') }, async (request) => {
    const body = registerClientBodySchema.parse(request.body);
    const client = await registerClientDeviceAdmin(body);
    return { client };
  });

  app.post('/clients/heartbeat', async (request) => {
    const clientKey = requireClientKey(request.headers['x-client-key']);
    clientHeartbeatBodySchema.parse(request.body ?? {});
    const client = await touchClientHeartbeat({
      clientKey,
    });
    return { client };
  });

  app.get('/clients', { preHandler: canManage }, async () => {
    const clients = await listClientDevices({ omitApiKey: true });
    return { clients };
  });

  app.get('/clients/:id/api-key', { preHandler: authorizeRoles('ADMIN') }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const client = await prisma.clientDevice.findUnique({ where: { id }, select: { apiKey: true } });
    if (!client) {
      throw new ApiError(404, 'クライアントデバイスが見つかりません');
    }
    return { apiKey: client.apiKey };
  });

  app.put('/clients/:id', { preHandler: canManage }, async (request) => {
    const { id } = request.params as { id: string };
    const body = updateClientSchema.parse(request.body);
    if (body.canProxyOtherDevices !== undefined && request.user?.role !== 'ADMIN') {
      const current = await prisma.clientDevice.findUnique({ where: { id }, select: { canProxyOtherDevices: true } });
      if (current && current.canProxyOtherDevices !== body.canProxyOtherDevices) {
        throw new ApiError(403, '管理者権限が必要です');
      }
    }
    const client = await updateClientDevice({
      id,
      statusClientId: body.statusClientId,
      name: body.name,
      location: body.location,
      defaultMode: body.defaultMode ?? undefined,
      kioskInitialRoute: body.kioskInitialRoute,
      haizenEdgeEnabled: body.haizenEdgeEnabled,
      haizenScanMode: body.haizenScanMode,
      shelfLayoutEditEnabled: body.shelfLayoutEditEnabled,
      procedureBoardEnabled: body.procedureBoardEnabled,
      planningBoardOfflineEnabled: body.planningBoardOfflineEnabled,
      siteKey: body.siteKey,
      isSignage: body.isSignage,
      signagePreviewTargetDeviceId: body.signagePreviewTargetDeviceId,
      canProxyOtherDevices: body.canProxyOtherDevices
    });
    const { apiKey, ...publicClient } = client;
    void apiKey;
    return { client: publicClient };
  });

  const networkId = z.object({ id: z.string().uuid() });
  app.get('/clients/network-machines', { preHandler: canManage }, async () => listNetworkDevices());

  // 旧画面用の GET は後の PR で消す。
  app.get('/clients/network-devices', { preHandler: canManage }, async () => {
    const { devices } = await listNetworkDevices();
    return {
      devices: devices.map(({ id, role, maker, model, spec, auto, radios, included, clients }) => ({
        id, role, maker: maker || auto.maker, model: model || auto.model, spec: spec || auto.spec,
        ssid: radios[0]?.ssid ?? null, automatic: false, included,
        readOnly: { maker: false, model: false, spec: false }, clients
      }))
    };
  });

  const radioParams = z.object({ bssid: bssidSchema });
  app.put('/clients/network-radios/:bssid', { preHandler: canManage }, async request => {
    const { bssid } = radioParams.parse(request.params);
    const body = z.union([
      z.object({ newDevice: z.literal(true) }).strict(),
      z.object({ deviceId: z.string().uuid().nullable() }).strict()
    ]).parse(request.body);
    return assignNetworkRadio(bssid, body);
  });

  app.delete('/clients/network-radios/:bssid', { preHandler: canManage }, async request => {
    const { bssid } = radioParams.parse(request.params);
    const result = await prisma.networkRadio.deleteMany({ where: { bssid } });
    if (!result.count) throw new ApiError(404, '電波が見つかりません。');
    return { bssid };
  });

  app.post('/clients/network-devices', { preHandler: canManage }, async request => {
    const data = networkEditSchema.parse(request.body);
    return prisma.networkDevice.create({ data, select: { id: true } });
  });

  app.put('/clients/network-devices/:id', { preHandler: canManage }, async request => {
    const { id } = networkId.parse(request.params);
    return updateNetworkDevice(id, networkEditSchema.parse(request.body));
  });

  app.delete('/clients/network-devices/:id', { preHandler: canManage }, async request => {
    const { id } = networkId.parse(request.params);
    const result = await prisma.networkDevice.deleteMany({ where: { id } });
    if (!result.count) throw new ApiError(404, '機器が見つかりません。');
    return { id };
  });

  app.post('/clients/status', async (request) => {
    const clientKey = requireClientKey(request.headers['x-client-key']);
    const { osSecurityUpdate, peripherals, ...metrics } = metricSchema.parse(request.body);
    const { response, statusClientId, receivedAt } = await upsertClientStatus({
      clientKey,
      metrics,
      requestId: request.id,
      deliverNotice: deliverTelemetryNotice
    });
    const peripheralReports = parsePeripheralReports(peripherals);
    if (peripheralReports !== undefined) {
      await applyPeripheralReports(statusClientId, peripheralReports, receivedAt, request.id, deliverTelemetryNotice);
    }
    const osSecurityUpdateRequests = await processOsSecurityUpdateStatus(statusClientId, osSecurityUpdate, receivedAt);
    return {
      ...(osSecurityUpdateRequests !== undefined ? { osSecurityUpdateRequests } : {}),
      ...response
    };
  });

  app.post('/clients/logs', async (request) => {
    const clientKey = requireClientKey(request.headers['x-client-key']);
    const payload = logsPayloadSchema.parse(request.body);
    return storeClientLogs({
      clientKey,
      clientId: payload.clientId,
      logs: payload.logs,
      requestId: request.id,
      deliverNotice: deliverTelemetryNotice
    });
  });

  app.get('/clients/status', { preHandler: canViewStatus }, async (request) => {
    return getClientStatusesWithLatestLogs(request.id);
  });

  app.get('/clients/logs', { preHandler: canViewStatus }, async (request) => {
    const query = logListQuerySchema.parse(request.query);
    return listClientLogs({
      requestId: request.id,
      clientId: query.clientId,
      level: query.level,
      category: query.category,
      limit: query.limit,
      since: query.since
    });
  });
}
