import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getClientStatusesWithLatestLogs,
  listClientDevices,
  listClientLogs,
  registerClientDeviceAdmin,
  storeClientLogs,
  touchClientHeartbeat,
  upsertClientStatus,
} from '../client-telemetry.service.js';
import { prisma } from '../../../lib/prisma.js';
import { logger } from '../../../lib/logger.js';
import { KIOSK_ALERT_COOLDOWN_MS, KIOSK_ERROR_WINDOW_MS, KIOSK_NETWORK_ALERT_COOLDOWN_MS, KIOSK_NETWORK_LOOKBACK_MS } from '../client-telemetry-alert-policy.js';
import { deployWindowEndedAt } from '../kiosk-deploy-window.js';
import { resolveRouteKey } from '../../alerts/alerts-config.js';

vi.mock('../kiosk-deploy-window.js', () => ({ deployWindowEndedAt: vi.fn(async () => null) }));

const deliverTelemetryNotice = vi.fn();
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60 * 1000);

vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    clientDevice: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
      upsert: vi.fn(),
      update: vi.fn(),
      findMany: vi.fn(),
    },
    clientInventory: { upsert: vi.fn(), findMany: vi.fn(async () => []) },
    networkDevice: { findUnique: vi.fn(async () => null) },
    networkRadio: { upsert: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(async () => []) },
    site: { findUnique: vi.fn() },
    clientStatus: { upsert: vi.fn(), findMany: vi.fn() },
    clientLog: {
      createMany: vi.fn(),
      findMany: vi.fn(),
    },
    alert: { findFirst: vi.fn(), findMany: vi.fn(async () => []) },
    clientPeripheralState: { findMany: vi.fn(async () => []) },
    osSecurityUpdateClientReport: { updateMany: vi.fn(async () => ({ count: 0 })) },
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
  },
}));

vi.mock('../../alerts/alerts-config.js', () => ({
  loadAlertsDispatcherConfig: vi.fn().mockResolvedValue({ routing: { byTypePrefix: { 'terminal-agent-health-': 'ops' }, defaultRoute: 'support' } }),
  resolveRouteKey: vi.fn().mockReturnValue('ops')
}));

beforeEach(() => {
  vi.mocked(prisma.clientDevice.findUnique).mockResolvedValue({ id: 'device-1', statusClientId: null } as never);
  vi.mocked(prisma.clientDevice.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.clientDevice.findMany).mockResolvedValue([]);
  vi.mocked(prisma.clientDevice.updateMany).mockResolvedValue({ count: 1 });
  vi.mocked(prisma.$transaction).mockImplementation(async (fn) => (fn as (tx: unknown) => Promise<unknown>)(prisma));
});

const mockRegisteredSites = (keys: string[]) => {
  vi.mocked(prisma.site.findUnique).mockImplementation((async ({ where }: { where: { key: string } }) =>
    (keys.includes(where.key) ? { key: where.key } : null)) as never);
};

describe('client-telemetry.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('registerClientDeviceAdmin は clientDevice を upsert する', async () => {
    vi.mocked(prisma.clientDevice.upsert).mockResolvedValue({
      id: 'device-1',
      name: 'kiosk-1',
    } as never);

    await registerClientDeviceAdmin({
      apiKey: 'api-key-1',
      name: 'kiosk-1',
      location: null,
    });

    expect(prisma.clientDevice.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.clientDevice.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { apiKey: 'api-key-1' },
        create: expect.objectContaining({ name: 'kiosk-1', apiKey: 'api-key-1', isSignage: false }),
      })
    );
  });

  it('uses the registered site named in the location for a new device', async () => {
    mockRegisteredSites(['第1工場', '第2工場']);
    vi.mocked(prisma.clientDevice.upsert).mockResolvedValue({ id: 'device-3' } as never);
    await registerClientDeviceAdmin({ apiKey: 'client-key-a', name: 'a', location: '第1工場 - A-01' });
    expect(prisma.clientDevice.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ siteKey: '第1工場' }),
    }));
    expect(vi.mocked(prisma.clientDevice.upsert).mock.calls[0]?.[0].update).not.toHaveProperty('siteKey');
  });

  it('uses the registered site when the location is exactly a registered site name', async () => {
    mockRegisteredSites(['第1工場', '第2工場']);
    vi.mocked(prisma.clientDevice.upsert).mockResolvedValue({ id: 'device-6' } as never);
    await registerClientDeviceAdmin({ apiKey: 'client-key-d', name: 'd', location: '第1工場' });
    expect(prisma.clientDevice.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ siteKey: '第1工場' }),
    }));
  });

  it.each([['仙台工場 - Sendai-01'], [null]])('puts a new device whose location names no registered site (%s) in 第2工場', async (location) => {
    mockRegisteredSites(['第2工場']);
    vi.mocked(prisma.clientDevice.upsert).mockResolvedValue({ id: 'device-4' } as never);
    await registerClientDeviceAdmin({ apiKey: 'client-key-b', name: 'b', location });
    expect(prisma.clientDevice.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ siteKey: '第2工場' }),
    }));
  });

  it('uses the registered site when there is no location and the name is a registered site name', async () => {
    mockRegisteredSites(['第1工場', '第2工場']);
    vi.mocked(prisma.clientDevice.upsert).mockResolvedValue({ id: 'device-9' } as never);
    await registerClientDeviceAdmin({ apiKey: 'client-key-g', name: '第1工場', location: null });
    expect(prisma.clientDevice.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ siteKey: '第1工場' }),
    }));
  });

  it('does not take a site from the name prefix when there is no location', async () => {
    mockRegisteredSites(['第1工場', '第2工場']);
    vi.mocked(prisma.clientDevice.upsert).mockResolvedValue({ id: 'device-10' } as never);
    await registerClientDeviceAdmin({ apiKey: 'client-key-h', name: '第1工場 - X', location: null });
    expect(prisma.clientDevice.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ siteKey: '第2工場' }),
    }));
  });

  it('follows the site already set on a device with the same location instead of the default', async () => {
    mockRegisteredSites(['第1工場', '第2工場']);
    vi.mocked(prisma.clientDevice.findMany).mockResolvedValueOnce([
      { name: 'old', location: ' 仙台工場 - Sendai-01 ', siteKey: '第1工場' },
    ] as never);
    vi.mocked(prisma.clientDevice.upsert).mockResolvedValue({ id: 'device-7' } as never);
    await registerClientDeviceAdmin({ apiKey: 'client-key-e', name: 'e', location: '仙台工場 - Sendai-01' });
    expect(prisma.clientDevice.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ siteKey: '第1工場' }),
    }));
  });

  it('uses the default when devices with the same location disagree on the site', async () => {
    mockRegisteredSites(['第1工場', '第2工場', 'トークプラザ']);
    vi.mocked(prisma.clientDevice.findMany).mockResolvedValueOnce([
      { name: 'a', location: '仙台工場 - Sendai-01', siteKey: '第1工場' },
      { name: 'b', location: '仙台工場 - Sendai-01', siteKey: 'トークプラザ' },
    ] as never);
    vi.mocked(prisma.clientDevice.upsert).mockResolvedValue({ id: 'device-8' } as never);
    await registerClientDeviceAdmin({ apiKey: 'client-key-f', name: 'f', location: '仙台工場 - Sendai-01' });
    expect(prisma.clientDevice.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ siteKey: '第2工場' }),
    }));
  });

  it('leaves the site unset when the default site is not registered', async () => {
    vi.mocked(prisma.site.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.clientDevice.upsert).mockResolvedValue({ id: 'device-5' } as never);
    await registerClientDeviceAdmin({ apiKey: 'client-key-c', name: 'c', location: null });
    expect(prisma.clientDevice.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ siteKey: undefined }),
    }));
  });

  it('marks a newly registered device as signage when its key names signage', async () => {
    vi.mocked(prisma.clientDevice.upsert).mockResolvedValue({ id: 'device-2' } as never);
    await registerClientDeviceAdmin({ apiKey: 'client-key-Signage-01', name: 'signage-1', location: null });
    expect(prisma.clientDevice.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ isSignage: true }),
      update: expect.not.objectContaining({ isSignage: expect.anything() }),
    }));
  });

  it('links a status-only report to the device authenticated by its client key', async () => {
    vi.mocked(prisma.clientDevice.update).mockResolvedValue({ id: 'device-1' } as never);
    vi.mocked(prisma.clientStatus.upsert).mockResolvedValue({ id: 'status-1' } as never);
    await upsertClientStatus({ clientKey: 'registered-key', requestId: 'req-status-only', deliverNotice: deliverTelemetryNotice, metrics: {
      clientId: 'raspi4-status-only', hostname: 'pi4', ipAddress: '192.0.2.1',
      cpuUsage: 0, memoryUsage: 0, diskUsage: 0
    } });
    expect(prisma.clientInventory.upsert).not.toHaveBeenCalled();
    expect(prisma.networkRadio.upsert).not.toHaveBeenCalled();
    expect(prisma.clientDevice.update).toHaveBeenCalledWith({
      where: { apiKey: 'registered-key' },
      data: { lastSeenAt: expect.any(Date) }
    });
  });

  describe('機器台帳の状態報告', () => {
    const report = (inventory: unknown) => upsertClientStatus({
      clientKey: 'key', requestId: 'r', deliverNotice: deliverTelemetryNotice,
      metrics: { clientId: 'pi', hostname: 'pi', ipAddress: '192.0.2.1', cpuUsage: 0, memoryUsage: 0, diskUsage: 0, inventory }
    });
    beforeEach(() => {
      vi.mocked(prisma.clientDevice.findUnique).mockResolvedValue({ id: 'device', statusClientId: 'pi' } as never);
      vi.mocked(prisma.clientDevice.update).mockResolvedValue({ id: 'device' } as never);
      vi.mocked(prisma.clientStatus.upsert).mockResolvedValue({ id: 'status' } as never);
    });

    it('接続先を BSSID で集約し、端末と同じ受信時刻で保存する', async () => {
      const bssid = 'aa:bb:cc:dd:ee:ff';
      const { receivedAt } = await report({
        body: 'Raspberry Pi 4 Model B', memory: '4GB', storageType: 'microSD',
        wifi: { bssid: bssid.toUpperCase(), maker: 'TP-Link', model: 'Archer AX55', spec: 'Wi-Fi 6 AX3000', frequency: 5180 }
      });
      expect(prisma.networkRadio.upsert).toHaveBeenCalledWith(expect.objectContaining({
        where: { bssid }, create: expect.objectContaining({ bssid, deviceId: null, frequency: 5180 }),
        update: { frequency: 5180, autoMaker: 'TP-Link', autoModel: 'Archer AX55', autoSpec: 'Wi-Fi 6 AX3000', lastSeenAt: receivedAt }
      }));
      expect(prisma.clientInventory.upsert).toHaveBeenCalledWith(expect.objectContaining({
        where: { clientId: 'pi' }, update: { body: 'Raspberry Pi 4 Model B', cpu: null, memory: '4GB', storage: null, storageType: 'microSD', capacity: null, manfid: null, radioBssid: bssid, frequency: 5180, receivedAt }
      }));
    });

    it('初回だけ既存の機械を探し、再報告では手動で解除された割当にも触れない', async () => {
      const wifi = { bssid: '02:10:20:30:40:02', ssid: 'Shop' };
      vi.mocked(prisma.networkRadio.findUnique).mockResolvedValueOnce(null).mockResolvedValueOnce({ ...wifi, deviceId: null } as never);
      vi.mocked(prisma.networkRadio.findMany).mockResolvedValueOnce([{
        bssid: '02:10:20:30:40:01', ssid: 'Shop_5G', deviceId: 'ax55'
      }] as never);
      await report({ wifi });
      expect(prisma.networkRadio.upsert).toHaveBeenCalledWith(expect.objectContaining({
        create: expect.objectContaining({ ...wifi, deviceId: 'ax55' })
      }));
      await report({ wifi });
      expect(prisma.networkRadio.findMany).toHaveBeenCalledOnce();
      for (const [args] of vi.mocked(prisma.networkRadio.upsert).mock.calls) {
        expect(args.update).not.toHaveProperty('deviceId');
      }
    });

    it.each([['ax55', 'ax55'], ['other', null]])('一致した2本の電波が機械 ax55 と %s に属するときは %s にする', async (otherId, expected) => {
      const ssid = 'test';
      vi.mocked(prisma.networkRadio.findUnique).mockResolvedValueOnce(null);
      vi.mocked(prisma.networkRadio.findMany).mockResolvedValueOnce([
        { bssid: 'aa:bb:cc:dd:ee:fa', ssid, deviceId: 'ax55' },
        { bssid: 'aa:bb:cc:dd:ee:fb', ssid, deviceId: otherId }
      ] as never);
      await report({ wifi: { bssid: 'aa:bb:cc:dd:ee:ff', ssid } });
      expect(prisma.networkRadio.upsert).toHaveBeenCalledWith(expect.objectContaining({
        create: expect.objectContaining({ deviceId: expected })
      }));
    });

    it('一致する電波がなければ未割当にする', async () => {
      await report({ wifi: { bssid: 'aa:bb:cc:dd:ee:ff', ssid: 'other' } });
      expect(prisma.networkRadio.upsert).toHaveBeenCalledWith(expect.objectContaining({
        create: expect.objectContaining({ deviceId: null })
      }));
    });

    it('無線の取得失敗では紐付けを維持する', async () => {
      await report({ memory: '8GB' });
      expect(prisma.clientInventory.upsert).toHaveBeenCalledWith(expect.objectContaining({
        update: expect.objectContaining({ radioBssid: undefined, frequency: undefined })
      }));
    });

    it('無線未接続の報告で紐付けを解除する', async () => {
      await report({ wifi: null });
      expect(prisma.networkRadio.upsert).not.toHaveBeenCalled();
      expect(prisma.clientInventory.upsert).toHaveBeenCalledWith(expect.objectContaining({
        update: expect.objectContaining({ radioBssid: null, frequency: null })
      }));
      const { update } = vi.mocked(prisma.clientInventory.upsert).mock.calls.at(-1)![0] as { update: object };
      expect(update).not.toHaveProperty('body');
      expect(update).not.toHaveProperty('memory');
    });

    it('不正な報告や台帳の障害で状態報告を止めない', async () => {
      await report({ wifi: { bssid: 'invalid' } });
      expect(prisma.clientInventory.upsert).not.toHaveBeenCalled();
      vi.mocked(prisma.clientInventory.upsert).mockRejectedValueOnce(new Error('failed'));
      expect((await report({ memory: '8GB' })).response.statusId).toBe('status');
      expect(prisma.clientInventory.upsert).toHaveBeenCalledOnce();
    });
  });

  it.each(['stored-monitor', 'different-monitor'])('uses the stored monitoring ID for payload %s', async (payloadId) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.mocked(prisma.clientDevice.findUnique).mockResolvedValue({ id: 'device-1', statusClientId: 'stored-monitor' } as never);
    vi.mocked(prisma.clientDevice.update).mockResolvedValue({ id: 'device-1' } as never);
    vi.mocked(prisma.clientStatus.upsert).mockResolvedValue({ id: 'status-1' } as never);
    await upsertClientStatus({ clientKey: 'key', requestId: 'req', deliverNotice: deliverTelemetryNotice, metrics: {
      clientId: payloadId, hostname: 'pi', ipAddress: '192.0.2.1', cpuUsage: 0, memoryUsage: 0, diskUsage: 0,
      logs: [{ level: 'INFO', message: 'status' }]
    } });
    expect(prisma.clientStatus.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { clientId: 'stored-monitor' } }));
    if (payloadId !== 'stored-monitor') {
      expect(warn).toHaveBeenCalledWith({ storedClientId: 'stored-monitor', payloadClientId: payloadId }, expect.any(String));
    } else {
      expect(warn).not.toHaveBeenCalled();
    }
    warn.mockRestore();
    expect(prisma.clientDevice.update).toHaveBeenCalledWith({ where: { apiKey: 'key' }, data: { lastSeenAt: expect.any(Date) } });
    expect(prisma.clientLog.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ clientId: 'stored-monitor' })] });
  });

  it.each(['kiosk_ui_error', 'kiosk_net_stats', 'sessaku-pieces'])('overwrites status log device identity for %s', async category => {
    vi.mocked(prisma.clientDevice.update).mockResolvedValue({ id: 'device-1', name: 'real device' } as never);
    vi.mocked(prisma.clientStatus.upsert).mockResolvedValue({ id: 'status-1' } as never);
    await upsertClientStatus({ clientKey: 'key', requestId: 'req', deliverNotice: deliverTelemetryNotice, metrics: {
      clientId: 'monitor', hostname: 'pi', ipAddress: '192.0.2.1', cpuUsage: 0, memoryUsage: 0, diskUsage: 0,
      logs: [{ level: 'INFO', message: 'ok', context: { category, clientDeviceId: 'spoof', clientDeviceName: 'spoof' } }]
    } });
    expect(prisma.clientLog.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ context: { category, clientDeviceId: 'device-1', clientDeviceName: 'real device' } })] });
  });

  it('refuses a monitoring ID already registered to another device', async () => {
    vi.mocked(prisma.clientDevice.findFirst).mockResolvedValueOnce({ id: 'other-device' } as never);
    await expect(upsertClientStatus({ clientKey: 'key', requestId: 'req', deliverNotice: deliverTelemetryNotice, metrics: {
      clientId: 'existing-monitor', hostname: 'pi', ipAddress: '192.0.2.1', cpuUsage: 0, memoryUsage: 0, diskUsage: 0
    } })).rejects.toMatchObject({ statusCode: 409 });
    expect(prisma.clientStatus.upsert).not.toHaveBeenCalled();
    expect(prisma.clientDevice.update).not.toHaveBeenCalled();
  });

  it('touchClientHeartbeat は既存キーの lastSeen だけを更新する', async () => {
    vi.mocked(prisma.clientDevice.update).mockResolvedValue({
      id: 'device-1',
      name: 'kiosk-1',
      location: 'B',
    } as never);

    const row = await touchClientHeartbeat({ clientKey: 'ck-1' });

    expect(row.location).toBe('B');
    expect(prisma.clientDevice.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { apiKey: 'ck-1' },
        data: { lastSeenAt: expect.any(Date) },
      })
    );
  });

  it.each([
    [null, 'device-1'],
    ['monitor-1', 'monitor-1'],
  ])('touchClientHeartbeat は statusClientId=%s の端末の台帳を %s に保存する', async (statusClientId, key) => {
    vi.mocked(prisma.clientDevice.update).mockResolvedValue({ id: 'device-1', statusClientId } as never);

    await touchClientHeartbeat({ clientKey: 'ck-1', inventory: { body: 'Test Tablet' } });

    expect(prisma.clientInventory.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { clientId: key } }));
  });

  it('touchClientHeartbeat は台帳の保存の失敗を端末に返す', async () => {
    vi.mocked(prisma.clientDevice.update).mockResolvedValue({ id: 'device-1', statusClientId: null } as never);
    vi.mocked(prisma.clientInventory.upsert).mockRejectedValueOnce(new Error('db'));

    await expect(touchClientHeartbeat({ clientKey: 'ck-1', inventory: { body: 'Test Tablet' } }))
      .rejects.toThrow('db');
  });

  it('clientDevice一覧をname昇順で取得する', async () => {
    vi.mocked(prisma.clientDevice.findMany).mockResolvedValue([
      { id: 'device-a', name: 'A' },
      { id: 'device-b', name: 'B' },
    ] as never);

    const result = await listClientDevices();

    expect(result).toHaveLength(2);
    expect(prisma.clientDevice.findMany).toHaveBeenCalledWith({ orderBy: { name: 'asc' } });
  });

  it('storeClientLogsはmessageを1000文字に切り詰めて保存する', async () => {
    vi.mocked(prisma.clientDevice.update).mockResolvedValue({ id: 'device-1' } as never);
    vi.mocked(prisma.clientLog.createMany).mockResolvedValue({ count: 1 } as never);
    const longMessage = 'x'.repeat(1500);

    const result = await storeClientLogs({
      clientKey: 'client-key-1',
      clientId: 'client-1',
      requestId: 'req-logs', deliverNotice: deliverTelemetryNotice,
      logs: [{ level: 'ERROR', message: longMessage }],
    });

    expect(result).toEqual({ requestId: 'req-logs', logsStored: 1 });
    expect(prisma.clientLog.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          clientId: 'client-1',
          level: 'ERROR',
          message: 'x'.repeat(1000),
        }),
      ],
    });
  });
});


describe('client status stale threshold', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it.each([
    [undefined, [false, false, true]],
    ['20', [false, false, false]],
    ['5', [true, true, true]],
  ])('follows CLIENT_HEARTBEAT_STALE_MINUTES=%s', async (minutes, expected) => {
    vi.stubEnv('CLIENT_HEARTBEAT_STALE_MINUTES', minutes);
    vi.useFakeTimers();
    const now = new Date('2026-11-03T00:00:00Z');
    vi.setSystemTime(now);
    vi.mocked(prisma.clientStatus.findMany).mockResolvedValue(
      [9, 10, 11].map((silentMinutes) => ({
        clientId: `client-${silentMinutes}`,
        lastSeen: new Date(now.getTime() - silentMinutes * 60_000),
      })) as never
    );
    vi.mocked(prisma.clientLog.findMany).mockResolvedValue([]);

    const result = await getClientStatusesWithLatestLogs('req-threshold');

    expect(result.clients.map((client) => client.stale)).toEqual(expected);
  });

  it('attaches the reported hardware inventory, or null when none was reported', async () => {
    vi.mocked(prisma.clientStatus.findMany).mockResolvedValue(
      ['pi4', 'mac'].map((clientId) => ({ clientId, lastSeen: new Date() })) as never
    );
    vi.mocked(prisma.clientLog.findMany).mockResolvedValue([]);
    const inventory = { body: 'Raspberry Pi 4 Model B', cpu: 'Cortex-A72', memory: '4GB', storage: 'SD32G', storageType: 'microSD', capacity: '32GB' };
    vi.mocked(prisma.clientInventory.findMany).mockResolvedValueOnce([{ clientId: 'pi4', ...inventory }] as never);

    const result = await getClientStatusesWithLatestLogs('req-inventory');

    expect(result.clients.map((client) => client.inventory)).toEqual([inventory, null]);
  });
});


describe('OS update health delivery', () => {
  const context = {
    category: 'os_update_health', action: 'unhealthy', signal: 'os_security_update_failed', mode: 'apply',
    episodeId: '3d594650-3436-4a9f-bf51-2524200ea34e', observedAt: '2026-10-25T00:00:00Z', lastSuccessAt: null
  };
  const alertCreate = vi.fn();
  const deliveryCreate = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.clientDevice.update).mockResolvedValue({ id: 'device-1' } as never);
    vi.mocked(prisma.clientStatus.upsert).mockResolvedValue({ id: 'status-1' } as never);
    vi.mocked(prisma.alert.findFirst).mockResolvedValue(null);
    alertCreate.mockResolvedValue({ id: 'alert-1' });
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
      return (callback as (tx: unknown) => Promise<unknown>)({ $executeRaw: prisma.$executeRaw, clientDevice: prisma.clientDevice, alert: { findFirst: prisma.alert.findFirst, create: alertCreate }, alertDelivery: { create: deliveryCreate } });
    });
  });
  async function report(level: 'WARN' | 'INFO', extra: Record<string, unknown> = {}) {
    return upsertClientStatus({ clientKey: 'key', requestId: 'req', deliverNotice: deliverTelemetryNotice, metrics: {
      clientId: 'raspi5-server', hostname: 'pi5', ipAddress: '192.0.2.1', cpuUsage: 0, memoryUsage: 0, diskUsage: 0,
      logs: [{ level, message: 'do-not-store', context: { ...context, installed: ['do-not-store'], ...extra } }]
    } });
  }
  it('stores a sanitized alert and delivers Chat without queuing Slack', async () => {
    await report('WARN');
    expect(alertCreate).toHaveBeenCalledOnce();
    expect(alertCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ type: 'os-update-health-os_security_update_failed' }) });
    expect(deliveryCreate).not.toHaveBeenCalled();
    expect(deliverTelemetryNotice).toHaveBeenCalledWith('raspi5-server', expect.objectContaining({ level: 'WARN' }));
    expect(JSON.stringify(vi.mocked(prisma.clientLog.createMany).mock.calls)).not.toContain('do-not-store');
    expect(JSON.stringify(alertCreate.mock.calls)).not.toContain('do-not-store');
  });
  it('routes sanitized INFO recovery to Chat without creating an alert', async () => {
    await report('INFO', { action: 'recovery' });
    expect(deliverTelemetryNotice).toHaveBeenCalledWith('raspi5-server', expect.objectContaining({
      level: 'INFO', context: expect.objectContaining({ action: 'recovery', category: 'os_update_health' })
    }));
    expect(prisma.alert.findFirst).not.toHaveBeenCalled();
    expect(alertCreate).not.toHaveBeenCalled();
    expect(deliveryCreate).not.toHaveBeenCalled();
  });
  it('retries Chat for an already stored alert without duplicating it', async () => {
    vi.mocked(prisma.alert.findFirst).mockResolvedValue({ id: 'existing' } as never);
    await report('WARN');
    expect(deliverTelemetryNotice).toHaveBeenCalledOnce();
    expect(alertCreate).not.toHaveBeenCalled();
    expect(deliveryCreate).not.toHaveBeenCalled();
  });
  it('does not route malformed recovery', async () => {
    const result = await report('INFO', { action: 'recovery', signal: 'unknown' });
    expect(result.response.logsStored).toBe(0);
    expect(deliverTelemetryNotice).not.toHaveBeenCalled();
    expect(deliveryCreate).not.toHaveBeenCalled();
  });
});

describe('kiosk UI logs', () => {
  it.each(['api_network', 'render_crash'])('suppresses %s without creating an Alert row during deploy', async (kind) => {
    vi.mocked(deployWindowEndedAt).mockResolvedValueOnce(new Date(Date.now() + 60_000));
    await storeClientLogs({ clientKey: 'key', clientId: 'placeholder', requestId: 'req', deliverNotice: deliverTelemetryNotice, logs: [
      { level: 'ERROR', message: 'failed', context: { category: 'kiosk_ui_error', kind, count: 99 } }
    ] });
    expect(deployWindowEndedAt).toHaveBeenCalledWith('pi4-real', expect.any(Date));
    expect(prisma.clientLog.createMany).toHaveBeenCalled();
    expect(prisma.clientLog.findMany).not.toHaveBeenCalled();
    expect(prisma.alert.findFirst).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('counts only errors after the deploy grace ends and resumes alerting', async () => {
    vi.useFakeTimers();
    const now = new Date('2026-10-30T00:00:00Z');
    vi.setSystemTime(now);
    vi.spyOn(process, 'uptime').mockReturnValue(3600);
    const end = minutesAgo(15);
    vi.mocked(deployWindowEndedAt).mockResolvedValueOnce(end);
    vi.mocked(prisma.clientLog.findMany).mockResolvedValue([
      { createdAt: minutesAgo(12), context: { kind: 'api_network', count: 3 } }, { createdAt: now, context: { kind: 'api_network', count: 3 } }
    ] as never);
    vi.mocked(prisma.alert.findFirst).mockResolvedValue({ id: 'existing' } as never);
    await storeClientLogs({ clientKey: 'key', clientId: 'placeholder', requestId: 'req', deliverNotice: deliverTelemetryNotice, logs: [
      { level: 'ERROR', message: 'failed', context: { category: 'kiosk_ui_error', kind: 'api_network' } }
    ] });
    expect(prisma.clientLog.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ createdAt: { gte: end } })
    }));
    expect(prisma.alert.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ type: 'kiosk-network-degraded' })
    }));
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.clientDevice.update).mockResolvedValue({ id: 'device-1', name: '組立端末', statusClientId: 'pi4-real' } as never);
    vi.mocked(prisma.clientLog.findMany).mockResolvedValue([]);
    vi.mocked(prisma.alert.findFirst).mockResolvedValue(null);
  });
  it('attributes all logs to the device and adds context for kiosk_ui_error', async () => {
    await storeClientLogs({ clientKey: 'key', clientId: 'placeholder', requestId: 'req', deliverNotice: deliverTelemetryNotice, logs: [
      { level: 'WARN', message: 'kiosk', context: { category: 'kiosk_ui_error', kind: 'api_4xx' } },
      { level: 'ERROR', message: 'legacy', context: { category: 'legacy' } }
    ] });
    expect(prisma.clientLog.createMany).toHaveBeenCalledWith({ data: [
      expect.objectContaining({ clientId: 'pi4-real', context: { category: 'kiosk_ui_error', kind: 'api_4xx', clientDeviceId: 'device-1', clientDeviceName: '組立端末' } }),
      expect.objectContaining({ clientId: 'pi4-real', context: { category: 'legacy' } })
    ] });
  });
  it('uses the sent clientId while statusClientId is missing', async () => {
    vi.mocked(prisma.clientDevice.update).mockResolvedValue({ id: 'device-1', name: '端末', statusClientId: null } as never);
    vi.mocked(prisma.clientDevice.findFirst).mockResolvedValue(null);
    await storeClientLogs({ clientKey: 'key', clientId: 'pi4-new', requestId: 'req', deliverNotice: deliverTelemetryNotice, logs: [{ level: 'WARN', message: 'kiosk', context: { category: 'kiosk_ui_error' } }] });
    expect(prisma.clientLog.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ clientId: 'pi4-new' })] });
  });

  it('rejects logs for a clientId registered to another device while statusClientId is missing', async () => {
    vi.mocked(prisma.clientDevice.update).mockResolvedValue({ id: 'device-1', name: '端末', statusClientId: null } as never);
    vi.mocked(prisma.clientDevice.findFirst).mockResolvedValue({ id: 'device-2' } as never);
    await expect(storeClientLogs({ clientKey: 'key', clientId: 'pi4-other', requestId: 'req', deliverNotice: deliverTelemetryNotice, logs: [{ level: 'WARN', message: 'kiosk' }] }))
      .rejects.toMatchObject({ statusCode: 409 });
    expect(prisma.clientLog.createMany).not.toHaveBeenCalled();
  });
  it('filters category with JSON path and preserves default querying', async () => {
    const { logListQuerySchema } = await import('../../../routes/clients/shared.js');
    expect(logListQuerySchema.parse({ category: 'kiosk_ui_error' }).category).toBe('kiosk_ui_error');
    await listClientLogs({ requestId: 'req', limit: 50, category: 'kiosk_ui_error' });
    expect(prisma.clientLog.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: expect.objectContaining({ context: { path: ['category'], equals: 'kiosk_ui_error' } }) }));
    await listClientLogs({ requestId: 'req', limit: 50 });
    expect(prisma.clientLog.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: expect.objectContaining({ context: undefined }) }));
  });
  it.each([
    ['api_5xx', 'kiosk-ui-error', KIOSK_ALERT_COOLDOWN_MS, KIOSK_ERROR_WINDOW_MS],
    ['api_timeout', 'kiosk-network-degraded', KIOSK_NETWORK_ALERT_COOLDOWN_MS, KIOSK_NETWORK_LOOKBACK_MS],
    ['api_network', 'kiosk-network-degraded', KIOSK_NETWORK_ALERT_COOLDOWN_MS, KIOSK_NETWORK_LOOKBACK_MS]
  ] as const)('sums %s counts and respects the per-device acknowledged cooldown', async (kind, type, cooldown, lookback) => {
    vi.useFakeTimers();
    const now = new Date('2026-10-08T12:01:00Z'); vi.setSystemTime(now);
    const uptime = vi.spyOn(process, 'uptime').mockReturnValue(3600);
    vi.mocked(prisma.clientLog.findMany).mockResolvedValue([
      { createdAt: minutesAgo(12), context: { kind, count: 3 } },
      { createdAt: now, context: { kind, count: 2 } }, { createdAt: now, context: { kind, count: 1 } }
    ] as never);
    vi.mocked(prisma.alert.findFirst).mockResolvedValue({ id: 'already-sent' } as never);
    await storeClientLogs({ clientKey: 'key', clientId: 'placeholder', requestId: 'req', deliverNotice: deliverTelemetryNotice, logs: [{ level: 'ERROR', message: 'kiosk', context: { category: 'kiosk_ui_error', kind, count: 1 } }] });
    expect(prisma.clientLog.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ level: 'ERROR', createdAt: { gte: new Date(now.getTime() - lookback) }, AND: [
      { context: { path: ['category'], equals: 'kiosk_ui_error' } }, { context: { path: ['clientDeviceId'], equals: 'device-1' } }
    ] }) }));
    expect(prisma.alert.findFirst).toHaveBeenCalledWith({ where: { type, timestamp: { gt: new Date(now.getTime() - cooldown) }, source: { path: ['clientDeviceId'], equals: 'device-1' } }, select: { id: true } });
    expect(prisma.$transaction).toHaveBeenCalledOnce();
    expect(resolveRouteKey).not.toHaveBeenCalled();
    uptime.mockRestore();
  });
  it.each(['api_5xx', 'api_timeout', 'api_network'])('does not inflate %s counts with the other error class', async (kind) => {
    vi.spyOn(process, 'uptime').mockReturnValue(3600);
    const otherKind = kind === 'api_5xx' ? 'api_network' : 'api_5xx';
    vi.mocked(prisma.clientLog.findMany).mockResolvedValue([
      { createdAt: minutesAgo(12), context: { kind, count: 2 } }, { createdAt: minutesAgo(12), context: { kind: otherKind, count: 50 } },
      { createdAt: minutesAgo(0), context: { kind: otherKind, count: 50 } }
    ] as never);
    await storeClientLogs({ clientKey: 'key', clientId: 'placeholder', requestId: 'req', deliverNotice: deliverTelemetryNotice, logs: [{ level: 'ERROR', message: 'kiosk', context: { category: 'kiosk_ui_error', kind } }] });
    expect(prisma.alert.findFirst).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('delivers screen and network alerts with separate counts through the existing route and channel', async () => {
    vi.spyOn(process, 'uptime').mockReturnValue(3600);
    vi.mocked(prisma.clientLog.findMany).mockResolvedValue([
      { createdAt: minutesAgo(12), context: { kind: 'api_network', count: 3 } },
      { createdAt: minutesAgo(0), context: { kind: 'api_timeout', count: 2 } }, { createdAt: minutesAgo(0), context: { kind: 'api_network', count: 1 } },
      { createdAt: minutesAgo(0), context: { kind: 'api_5xx', count: 2 } }, { createdAt: minutesAgo(0), context: { kind: 'window_error', count: 2 } }
    ] as never);
    const createAlert = vi.fn().mockResolvedValue({ id: 'alert-1' });
    const createDelivery = vi.fn().mockResolvedValue({});
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
      if (typeof callback !== 'function') throw new Error('Expected transaction callback');
      return callback({ $executeRaw: prisma.$executeRaw, alert: { findFirst: prisma.alert.findFirst, create: createAlert }, alertDelivery: { create: createDelivery } } as never);
    });
    await storeClientLogs({ clientKey: 'key', clientId: 'placeholder', requestId: 'req', deliverNotice: deliverTelemetryNotice, logs: ['api_timeout', 'api_5xx'].map((kind) => ({
      level: 'ERROR', message: 'kiosk', context: { category: 'kiosk_ui_error', kind, count: 1, urlPath: '/kiosk/config' }
    })) });
    expect(createAlert.mock.calls.map(([{ data }]) => ({ type: data.type, severity: data.severity, count: data.details.count }))).toEqual([
      { type: 'kiosk-network-degraded', severity: 'WARNING', count: 3 }, { type: 'kiosk-ui-error', severity: 'ERROR', count: 4 }
    ]);
    expect(resolveRouteKey).toHaveBeenCalledTimes(2);
    expect(resolveRouteKey).toHaveBeenCalledWith('terminal-agent-health-kiosk-ui', expect.any(Object));
    expect(createDelivery).toHaveBeenCalledTimes(2);
    expect(createDelivery).toHaveBeenCalledWith({ data: { alertId: 'alert-1', channel: 'SLACK', routeKey: 'ops', status: 'PENDING', attemptCount: 0 } });
  });
  it.each(['api_5xx', 'api_timeout', 'api_network'])('does not count or alert on %s errors stored right after API start', async (kind) => {
    const uptime = vi.spyOn(process, 'uptime').mockReturnValue(30);
    vi.mocked(prisma.clientLog.findMany).mockClear();
    vi.mocked(prisma.alert.findFirst).mockClear();
    await storeClientLogs({ clientKey: 'key', clientId: 'placeholder', requestId: 'req', deliverNotice: deliverTelemetryNotice, logs: [{ level: 'ERROR', message: 'kiosk', context: { category: 'kiosk_ui_error', kind, count: 9 } }] });
    expect(prisma.clientLog.createMany).toHaveBeenCalled();
    expect(prisma.clientLog.findMany).not.toHaveBeenCalled();
    expect(prisma.alert.findFirst).not.toHaveBeenCalled();
    uptime.mockRestore();
  });
  it.each(['kiosk_net_stats', 'sessaku-pieces'])('identifies %s by the registered device and never alerts', async (category) => {
    await storeClientLogs({ clientKey: 'key', clientId: 'kiosk-web', requestId: 'req', deliverNotice: deliverTelemetryNotice, logs: [
      { level: 'ERROR', message: 'stats', context: { category, requests: 100, failures: 90, clientDeviceId: 'spoof', clientDeviceName: 'spoof' } },
      { level: 'WARN', message: 'weak wifi', context: { category: 'network_health', signalDbm: -90 } }
    ] });
    expect(prisma.clientLog.createMany).toHaveBeenCalledWith({ data: [
      expect.objectContaining({ clientId: 'pi4-real', context: { category, requests: 100, failures: 90, clientDeviceId: 'device-1', clientDeviceName: '組立端末' } }),
      expect.objectContaining({ clientId: 'pi4-real', context: { category: 'network_health', signalDbm: -90 } })
    ] });
    expect(prisma.alert.findFirst).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('stores network_health through the existing status metrics path without Slack', async () => {
    vi.mocked(prisma.clientStatus.upsert).mockResolvedValue({ id: 'status-1' } as never);
    const result = await upsertClientStatus({ clientKey: 'key', requestId: 'req', deliverNotice: deliverTelemetryNotice, metrics: {
      clientId: 'pi4-actual', hostname: 'pi4', ipAddress: '192.0.2.1', cpuUsage: 0, memoryUsage: 0, diskUsage: 0,
      logs: [{ level: 'WARN', message: 'weak wifi', context: { category: 'network_health', signalDbm: -90, statusPostOk: false } }]
    } });
    expect(result.response.logsStored).toBe(1);
    expect(prisma.clientLog.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({
      clientId: 'pi4-actual', level: 'WARN', context: { category: 'network_health', signalDbm: -90, statusPostOk: false }
    })] });
    expect(prisma.alert.findFirst).not.toHaveBeenCalled();
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

});
