/**
 * ポータル・端末管理（/admin/clients、/admin/kiosk-settings 相当、キオスクのポータルと開始ページの設定）の操作の組み合わせ点検。
 * 端末の登録と設定の変更、拠点の追加、問い合わせの受け手、上部タブの順、ポータルに出すカード、開始ページ、
 * 通信機器の台帳と電波の割り当て、アラートの確認を混ぜ、毎回の手順のあとに保存された内容と
 * 独立した模型が一致することを確かめる。画面は動かさず、画面が呼ぶ API を直接呼ぶ。
 *
 * 流さない操作: 端末の再起動・電源（実機が要る）、サポート連絡（Slack）、心拍・状態・ログの送信（端末の報告で、人の操作ではない）。
 * 結果の行（OPSEQ_RESULT）は operation-sequence-harness.ts が出す。
 */
import { randomUUID } from 'node:crypto';

import {
  KIOSK_INITIAL_ROUTE_IDS,
  KIOSK_REORDERABLE_HEADER_TAB_IDS,
  KIOSK_HEADER_TAB_ORDER_SCOPE_SHARED,
  normalizeKioskHeaderTabOrder,
} from '@raspi-system/shared-types';
import Fastify from 'fastify';

import { defineOperationSequences, pick, type Kind, type Op, type Out, type World } from './operation-sequence-harness.js';

type Device = {
  apiKey: string;
  name: string;
  location: string | null;
  defaultMode: string | null;
  kioskInitialRoute: string | null;
  haizenEdgeEnabled: boolean;
  haizenScanMode: string;
  shelfLayoutEditEnabled: boolean;
  procedureBoardEnabled: boolean | null;
  selfInspectionNameAuthEnabled: boolean;
  planningBoardOfflineEnabled: boolean;
  localOperationEnabled: boolean;
  siteKey: string | null;
  isSignage: boolean;
  preview: string | null;
  canProxyOtherDevices: boolean;
  statusClientId: string | null;
  hidden: string[];
  inquiry: boolean;
  notice: boolean;
};
type NetFields = { role: string | null; maker: string | null; model: string | null; spec: string | null; included: boolean };
type Model = {
  devices: Device[];
  sites: Array<{ key: string; sortOrder: number }>;
  receivers: Record<string, boolean>;
  tabOrder: string[] | null;
  net: Array<NetFields & { id: string; alive: boolean }>;
  radios: Array<{ bssid: string; alive: boolean; device: string | null }>;
  alerts: boolean[];
};

// 0 と 1 は同じ機械の 2.4GHz と 5GHz（片方を割り当てると、未割当のもう片方も同じ機器になる）。
const RADIOS = [
  { bssid: 'aa:bb:cc:00:00:01', ssid: 'opseq_2G' },
  { bssid: 'aa:bb:cc:00:00:02', ssid: 'opseq_5G' },
  { bssid: 'aa:bb:cc:00:00:09', ssid: null },
];

const byJson = <T>(list: T[]) => list.map((x) => [JSON.stringify(x), x] as const).sort(([a], [b]) => a.localeCompare(b)).map(([, x]) => x);
const defaults = (apiKey: string, name: string, isSignage: boolean): Device => ({
  apiKey, name, location: null, defaultMode: 'TAG', kioskInitialRoute: null, haizenEdgeEnabled: false, haizenScanMode: 'shelf',
  shelfLayoutEditEnabled: false, procedureBoardEnabled: null, selfInspectionNameAuthEnabled: false, planningBoardOfflineEnabled: false,
  localOperationEnabled: false, siteKey: null, isSignage, preview: null, canProxyOtherDevices: false, statusClientId: null,
  hidden: [], inquiry: false, notice: false,
});

async function openWorld() {
  const { prisma: db } = await import('../../lib/prisma.js');
  const { registerErrorHandler } = await import('../../plugins/error-handler.js');
  const { registerClientRoutes } = await import('../clients/index.js');
  const { registerKioskSettingsRoutes } = await import('../kiosk-settings.js');
  const { registerKioskPortalCardsRoute } = await import('../kiosk/portal-cards.js');
  const { registerKioskInitialRoute } = await import('../kiosk/initial-route.js');
  const { DEFAULT_SITE_KEY_FOR_NEW_DEVICE } = await import('../../services/clients/client-telemetry.service.js');
  const { createTestUser } = await import('./helpers.js');
  const app = Fastify();
  registerErrorHandler(app);
  await app.register(async (api) => {
    await registerClientRoutes(api);
    registerKioskSettingsRoutes(api);
    const requireClientDevice = async (key: unknown) => ({ clientDevice: await db.clientDevice.findUniqueOrThrow({ where: { apiKey: String(key) } }) });
    await registerKioskPortalCardsRoute(api, { requireClientDevice });
    await registerKioskInitialRoute(api, { requireClientDevice });
  }, { prefix: '/api' });
  const users = [await createTestUser('ADMIN'), await createTestUser('MANAGER')];
  const prefix = `opseq-cp-${randomUUID().slice(0, 8)}`;
  const employees = [];
  for (const n of [1, 2, 3]) employees.push(await db.employee.create({ data: { employeeCode: `${prefix}-e${n}`, displayName: `点検${n}` } }));
  const defaultSite = (await db.site.findUnique({ where: { key: DEFAULT_SITE_KEY_FOR_NEW_DEVICE } }))?.key ?? null;
  let generation = 0;
  let ids: Record<string, string> = {};

  const send = async (terminal: number, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, clientKey?: string): Promise<Out> => {
    const out = await app.inject({
      method, url: `/api${url}`,
      headers: { authorization: `Bearer ${users[terminal]!.token}`, ...(clientKey ? { 'x-client-key': clientKey } : {}) },
      ...(payload ? { payload } : {}),
    });
    return { status: out.statusCode, body: out.json(), headers: out.headers };
  };

  const alertId = (i: number) => `${prefix}-${generation}-alert${i}`;
  const siteKey = (i: number) => `${prefix}-${generation}-site${i}`;
  const clear = async () => {
    await db.kioskInquiryReceiverEmployee.deleteMany({});
    await db.networkRadio.deleteMany({});
    await db.networkDevice.deleteMany({});
    await db.kioskHeaderTabOrderConfig.deleteMany({ where: { scopeKey: KIOSK_HEADER_TAB_ORDER_SCOPE_SHARED } });
    await db.alert.deleteMany({ where: { id: { startsWith: prefix } } });
    await db.clientDevice.deleteMany({ where: { apiKey: { startsWith: prefix } } });
    await db.site.deleteMany({ where: { key: { startsWith: prefix } } });
    await db.clientDevice.updateMany({ data: { inquiryReceiverEnabled: false, systemNoticeReceiverEnabled: false } });
  };

  const world = {
    db, send, employees, defaultSite, alertId, siteKey,
    prefix: () => `${prefix}-${generation}`,
    id: (apiKey: string) => ids[apiKey],
    /** 登録 API で作られた端末の ID は後から分かるので、送る直前に引く。 */
    lookup: async (apiKey: string) => ids[apiKey] ?? (await db.clientDevice.findUnique({ where: { apiKey }, select: { id: true } }))?.id ?? randomUUID(),
    reset: async (): Promise<Model> => {
      await clear();
      generation += 1;
      ids = {};
      const devices: Device[] = [];
      for (const [i, isSignage] of [true, true, false, false].entries()) {
        const apiKey = `${prefix}-${generation}-base${i}`;
        const name = `${prefix}-${generation}-d${i}`;
        ids[apiKey] = (await db.clientDevice.create({ data: { apiKey, name, isSignage } })).id;
        devices.push(defaults(apiKey, name, isSignage));
      }
      for (const radio of RADIOS) await db.networkRadio.create({ data: radio });
      for (const i of [0, 1]) await db.alert.create({ data: { id: alertId(i), timestamp: new Date() } });
      return {
        devices, sites: [], receivers: {}, tabOrder: null, net: [],
        radios: RADIOS.map(({ bssid }) => ({ bssid, alive: true, device: null })), alerts: [false, false],
      };
    },
    read: async (_model: Model) => {
      const rows = await db.clientDevice.findMany({ where: { apiKey: { startsWith: `${prefix}-${generation}-` } } });
      const listed = await send(0, 'GET', '/clients');
      if (listed.status !== 200) throw new Error(`決まりD[一覧が読めない]: ${listed.status}`);
      const apiKeyOf = (id: string | null) => (id ? (rows.find((r) => r.id === id)?.apiKey ?? id) : null);
      const radios = await db.networkRadio.findMany();
      return {
        devices: byJson(rows.map((r) => ({
          apiKey: r.apiKey, name: r.name, location: r.location, defaultMode: r.defaultMode, kioskInitialRoute: r.kioskInitialRoute,
          haizenEdgeEnabled: r.haizenEdgeEnabled, haizenScanMode: r.haizenScanMode, shelfLayoutEditEnabled: r.shelfLayoutEditEnabled,
          procedureBoardEnabled: r.procedureBoardEnabled, selfInspectionNameAuthEnabled: r.selfInspectionNameAuthEnabled,
          planningBoardOfflineEnabled: r.planningBoardOfflineEnabled, localOperationEnabled: r.localOperationEnabled, siteKey: r.siteKey,
          isSignage: r.isSignage, preview: apiKeyOf(r.signagePreviewTargetDeviceId), canProxyOtherDevices: r.canProxyOtherDevices,
          statusClientId: r.statusClientId, hidden: r.kioskPortalHiddenTabIds, inquiry: r.inquiryReceiverEnabled, notice: r.systemNoticeReceiverEnabled,
        }))),
        legacyPreview: rows.every((r) => r.signagePreviewTargetDeviceId === r.signagePreviewTargetApiKey),
        listed: rows.every((r) => listed.body.clients.some((c: any) => c.id === r.id && c.name === r.name)),
        sites: byJson((await db.site.findMany({ where: { key: { startsWith: prefix } } })).map((s) => ({ key: s.key, sortOrder: s.sortOrder }))),
        receivers: Object.fromEntries((await db.kioskInquiryReceiverEmployee.findMany({ include: { employee: true }, orderBy: { employee: { employeeCode: 'asc' } } }))
          .map((r) => [r.employee.employeeCode, r.canViewScreen])),
        tabOrder: (await db.kioskHeaderTabOrderConfig.findUnique({ where: { scopeKey: KIOSK_HEADER_TAB_ORDER_SCOPE_SHARED } }))?.tabOrder ?? null,
        net: byJson((await db.networkDevice.findMany()).map((n) => ({
          role: n.role, maker: n.maker, model: n.model, spec: n.spec, included: n.included,
          radios: radios.filter((r) => r.deviceId === n.id).map((r) => r.bssid).sort(),
        }))),
        radios: radios.map((r) => r.bssid).sort(),
        alerts: await Promise.all([0, 1].map(async (i) => {
          const alert = await db.alert.findUniqueOrThrow({ where: { id: alertId(i) } });
          return alert.acknowledged && Boolean(alert.acknowledgedAt);
        })),
      };
    },
    expected: (model: Model) => ({
      devices: byJson(model.devices),
      legacyPreview: true,
      listed: true,
      sites: byJson(model.sites),
      receivers: Object.fromEntries(Object.entries(model.receivers).sort(([a], [b]) => a.localeCompare(b))),
      tabOrder: model.tabOrder,
      net: byJson(model.net.filter((n) => n.alive).map((n) => ({
        role: n.role, maker: n.maker, model: n.model, spec: n.spec, included: n.included,
        radios: model.radios.filter((r) => r.alive && r.device === n.id).map((r) => r.bssid).sort(),
      }))),
      radios: model.radios.filter((r) => r.alive).map((r) => r.bssid).sort(),
      alerts: model.alerts,
    }),
    close: async () => {
      await clear();
      await db.employee.deleteMany({ where: { id: { in: employees.map((e) => e.id) } } });
      await db.authSession.deleteMany({ where: { userId: { in: users.map((u) => u.user.id) } } });
      await db.user.deleteMany({ where: { id: { in: users.map((u) => u.user.id) } } });
      await app.close();
      await db.$disconnect();
    },
  };
  return world;
}
type PortalWorld = Awaited<ReturnType<typeof openWorld>> & World<Model>;

const deviceOf = (model: Model, v: number | undefined) => pick(model.devices, v);

const register = (world: PortalWorld, v: number[]) => {
  const slot = (v[0] ?? 0) % 3;
  const apiKey = `${world.prefix()}-${slot === 1 ? 'signage' : 'reg'}${slot}`;
  const name = `${world.prefix()}-new${slot}`;
  const location = pick([null, `${world.siteKey(0)} - new${slot}`], v[1]);
  const statusClientId = pick([undefined, `${apiKey}-status`], v[2]);
  const body = { apiKey, name, location, ...(statusClientId ? { statusClientId } : {}) };
  const apply = (m: Model) => {
    let device = m.devices.find((d) => d.apiKey === apiKey);
    if (!device) {
      device = defaults(apiKey, name, slot === 1);
      device.location = location;
      device.siteKey = location && m.sites.some((s) => s.key === world.siteKey(0)) ? world.siteKey(0) : world.defaultSite;
      m.devices.push(device);
    }
    if (statusClientId) device.statusClientId = statusClientId;
    return 200;
  };
  return { body, apply };
};

const updateDevice = (world: PortalWorld, model: Model, terminal: number, v: number[]): Op<Model> => {
  const target = deviceOf(model, v[0]);
  const n = v[2] ?? 0;
  const flag = n % 2 === 0;
  const previewKey = pick([model.devices[0]!.apiKey, model.devices[1]!.apiKey, null, model.devices[2]!.apiKey], v[2]);
  // [送る欄, 保存されるはずの差分]
  const variants: Array<[Record<string, unknown>, Partial<Device>]> = [
    [{ name: ` ${world.prefix()}-renamed${n % 3} ` }, { name: `${world.prefix()}-renamed${n % 3}` }],
    ...([
      { location: pick([`${world.prefix()}-1F`, null], v[2]) },
      { defaultMode: pick(['PHOTO', 'TAG'] as const, v[2]) },
      { kioskInitialRoute: pick([...KIOSK_INITIAL_ROUTE_IDS, null], v[2]) },
      { haizenEdgeEnabled: flag },
      { haizenScanMode: pick(['shelf', 'grinding_arrival'] as const, v[2]) },
      { shelfLayoutEditEnabled: flag },
      { procedureBoardEnabled: flag },
      { selfInspectionNameAuthEnabled: flag },
      { planningBoardOfflineEnabled: flag },
      { localOperationEnabled: flag },
      { siteKey: pick([world.siteKey(0), world.siteKey(1), null], v[2]) },
      { isSignage: flag },
      { canProxyOtherDevices: flag },
      { statusClientId: `${world.prefix()}-status${n % 3}` },
    ] as Array<Partial<Device>>).map((body) => [body, body] as [Record<string, unknown>, Partial<Device>]),
    [{ signagePreviewTargetDeviceId: previewKey && world.id(previewKey) }, { preview: previewKey }],
  ];
  const [body, data] = pick(variants, v[1]);
  return {
    told: `端末の変更 ${target.name} ${JSON.stringify(data)}`,
    send: async () => world.send(terminal, 'PUT', `/clients/${await world.lookup(target.apiKey)}`, body),
    apply: (m) => {
      const device = m.devices.find((d) => d.apiKey === target.apiKey);
      if (data.canProxyOtherDevices !== undefined && terminal === 1 && device && device.canProxyOtherDevices !== data.canProxyOtherDevices) return 403;
      if (data.preview && !m.devices.find((d) => d.apiKey === data.preview)!.isSignage) return 400;
      if (!device) return 404;
      if (data.siteKey && !m.sites.some((s) => s.key === data.siteKey)) return 400;
      Object.assign(device, data);
      return 200;
    },
  };
};

const netFields = (v: number | undefined): [Record<string, unknown>, Partial<NetFields>] => pick<[Record<string, unknown>, Partial<NetFields>]>([
  [{ role: ' 親機 ' }, { role: '親機' }],
  [{ role: '' }, { role: null }],
  [{ maker: 'メーカーA', model: '型A' }, { maker: 'メーカーA', model: '型A' }],
  [{ spec: 'Wi-Fi 6' }, { spec: 'Wi-Fi 6' }],
  [{ included: false }, { included: false }],
  [{ included: true, model: '' }, { included: true, model: null }],
], v);

const kinds: Record<string, Kind<Model, PortalWorld>> = {
  register: {
    weight: 3,
    op: (world, _model, terminal, v) => {
      const { body, apply } = register(world, v);
      // 端末の登録は管理者だけ。
      return { told: `端末の登録 ${JSON.stringify(body)}`, send: () => world.send(terminal, 'POST', '/clients', body), apply: (m) => (terminal === 1 ? 403 : apply(m)) };
    },
  },
  doubleRegister: {
    weight: 2,
    op: (world, _model, _terminal, v) => {
      const { body, apply } = register(world, v);
      return {
        told: `端末の登録を同時に2回 ${JSON.stringify(body)}`,
        send: async () => {
          const outs = await Promise.all([0, 1].map(() => world.send(0, 'POST', '/clients', body)));
          return outs.find((o) => o.status !== 200) ?? outs[0]!;
        },
        apply,
      };
    },
  },
  update: { weight: 10, op: (world, model, terminal, v) => updateDevice(world, model, terminal, v) },
  site: {
    weight: 3,
    op: (world, model, terminal, v) => {
      const named = deviceOf(model, v[2]);
      const key = pick([world.siteKey(0), world.siteKey(1), world.siteKey(0), named.location ?? named.name, `${world.prefix()} - x`], v[0]);
      const sortOrder = pick([0, 5], v[1]);
      return {
        told: `拠点の追加 ${key}`,
        send: () => world.send(terminal, 'POST', '/sites', { key: ` ${key} `, sortOrder }),
        apply: (m) => {
          if (key.includes(' - ')) return 400;
          if (m.devices.some((d) => (d.location?.trim() || d.name.trim()) === key)) return 409;
          if (m.sites.some((s) => s.key === key)) return 409;
          m.sites.push({ key, sortOrder });
          return 200;
        },
      };
    },
  },
  receivers: {
    weight: 4,
    op: (world, model, terminal, v) => {
      const keys = model.devices.slice(0, 4).map((d) => d.apiKey);
      const subset = (n: number | undefined) => keys.filter((_k, i) => ((n ?? 0) >> i) & 1);
      const receivers = subset(v[0]);
      const notices = subset(v[1]);
      const codes = world.employees.map((e) => e.employeeCode);
      const employees = pick([
        [], [{ employeeCode: codes[0]!, canViewScreen: true }],
        [{ employeeCode: codes[0]!, canViewScreen: false }, { employeeCode: codes[1]!, canViewScreen: true }],
        [{ employeeCode: codes[2]!, canViewScreen: true }, { employeeCode: codes[2]!, canViewScreen: false }],
        [{ employeeCode: `${world.prefix()}-none`, canViewScreen: true }],
      ], v[2]);
      const codesOnly = (v[3] ?? 0) % 4 === 3;
      const unknownDevice = (v[4] ?? 0) % 8 === 7;
      const body = {
        receiverClientDeviceIds: [...receivers.map((k) => world.id(k)!), ...(unknownDevice ? [randomUUID()] : [])],
        systemNoticeReceiverClientDeviceIds: notices.map((k) => world.id(k)!),
        ...(codesOnly ? { employeeCodes: employees.map((e) => e.employeeCode) } : { employees }),
      };
      return {
        told: `問い合わせの受け手 端末${receivers.length} 通知${notices.length} ${JSON.stringify(employees)} codesOnly=${codesOnly}`,
        send: () => world.send(terminal, 'PUT', '/kiosk-settings/inquiry-receivers', body),
        apply: (m) => {
          if (unknownDevice || employees.some((e) => !codes.includes(e.employeeCode))) return 400;
          for (const d of m.devices) {
            d.inquiry = receivers.includes(d.apiKey);
            d.notice = notices.includes(d.apiKey);
          }
          m.receivers = Object.fromEntries(employees.map((e) => [e.employeeCode, codesOnly ? false : e.canViewScreen]));
          return 200;
        },
      };
    },
  },
  tabOrder: {
    weight: 3,
    op: (world, _model, terminal, v) => {
      const all = KIOSK_REORDERABLE_HEADER_TAB_IDS;
      const tabOrder = pick<string[]>([[...all].reverse(), [pick(all, v[1])], [pick(all, v[1]), pick(all, v[2]), pick(all, v[1]), 'unknown'], []], v[0]);
      return {
        told: `上部タブの順 ${tabOrder.slice(0, 4).join(',')}`,
        send: () => world.send(terminal, 'PUT', '/kiosk-settings/nav-tab-order', { tabOrder }),
        apply: (m) => ((m.tabOrder = [...normalizeKioskHeaderTabOrder(tabOrder)]), 200),
      };
    },
  },
  portalCards: {
    weight: 3,
    op: (world, model, _terminal, v) => {
      const target = deviceOf(model, v[0]);
      const a = pick(KIOSK_REORDERABLE_HEADER_TAB_IDS, v[2]);
      const b = pick(KIOSK_REORDERABLE_HEADER_TAB_IDS, v[3]);
      const hiddenTabIds = pick<string[]>([[], [a], [a, b, a]], v[1]);
      return {
        told: `ポータルに出さないカード ${target.name} ${hiddenTabIds.join(',')}`,
        send: () => world.send(0, 'PUT', '/kiosk/portal-cards', { hiddenTabIds }, target.apiKey),
        apply: (m) => {
          m.devices.find((d) => d.apiKey === target.apiKey)!.hidden = [...new Set(hiddenTabIds)];
          return 200;
        },
      };
    },
  },
  initialRoute: {
    weight: 3,
    op: (world, model, _terminal, v) => {
      const target = deviceOf(model, v[0]);
      const initialRoute = pick([...KIOSK_INITIAL_ROUTE_IDS, null], v[1]);
      return {
        told: `開始ページ ${target.name} ${initialRoute}`,
        send: () => world.send(0, 'PUT', '/kiosk/initial-route', { initialRoute }, target.apiKey),
        apply: (m) => {
          m.devices.find((d) => d.apiKey === target.apiKey)!.kioskInitialRoute = initialRoute;
          return 200;
        },
      };
    },
  },
  netCreate: {
    weight: 3,
    op: (world, _model, terminal, v) => {
      const [body, data] = netFields(v[0]);
      return {
        told: `通信機器の追加 ${JSON.stringify(body)}`,
        send: () => world.send(terminal, 'POST', '/clients/network-devices', body),
        apply: () => 200,
        adopt: async (out, m) => {
          if (out.status !== 200) throw new Error(`決まりH[作成の応答が違う]: 通信機器 ${out.status} ${JSON.stringify(out.body)}`);
          m.net.push({ role: null, maker: null, model: null, spec: null, included: true, ...data, id: out.body.id, alive: true });
        },
      };
    },
  },
  netUpdate: {
    weight: 4,
    op: (world, model, terminal, v) => {
      if (!model.net.length) return null;
      const target = pick(model.net, v[0]);
      const [body, data] = netFields(v[1]);
      return {
        told: `通信機器の変更 ${JSON.stringify(body)}`,
        send: () => world.send(terminal, 'PUT', `/clients/network-devices/${target.id}`, body),
        apply: (m) => {
          const row = m.net.find((n) => n.id === target.id)!;
          if (!row.alive) return 404;
          Object.assign(row, data);
          return 200;
        },
      };
    },
  },
  netRemove: {
    weight: 1,
    op: (world, model, terminal, v) => {
      if (!model.net.length) return null;
      const target = pick(model.net, v[0]);
      return {
        told: '通信機器の削除',
        send: () => world.send(terminal, 'DELETE', `/clients/network-devices/${target.id}`),
        apply: (m) => {
          const row = m.net.find((n) => n.id === target.id)!;
          if (!row.alive) return 404;
          row.alive = false;
          for (const radio of m.radios) if (radio.device === target.id) radio.device = null;
          return 200;
        },
      };
    },
  },
  radio: {
    weight: 4,
    op: (world, model, terminal, v) => {
      const index = (v[0] ?? 0) % RADIOS.length;
      const { bssid } = RADIOS[index]!;
      const url = `/clients/network-radios/${bssid.toUpperCase()}`;
      const choice = (v[1] ?? 0) % 6;
      if (choice === 5) {
        return {
          told: `電波の削除 ${bssid}`,
          send: () => world.send(terminal, 'DELETE', url),
          apply: (m) => (m.radios[index]!.alive ? ((m.radios[index]!.alive = false), 200) : 404),
        };
      }
      // 割り当て先を決めたら、同じ機械の未割当の電波も同じ機器になる。
      const assign = (m: Model, device: string | null) => {
        m.radios[index]!.device = device;
        const other = index < 2 ? m.radios[1 - index]! : null;
        if (device && other?.alive && !other.device) other.device = device;
      };
      if (choice === 4) {
        return {
          told: `電波を新しい機器に ${bssid}`,
          send: () => world.send(terminal, 'PUT', url, { newDevice: true }),
          apply: (m) => (m.radios[index]!.alive ? 200 : 404),
          adopt: async (out, m) => {
            const expected = m.radios[index]!.alive ? 200 : 404;
            if (out.status !== expected) throw new Error(`決まりH[電波の割り当ての応答が違う]: ${out.status} ${JSON.stringify(out.body)}`);
            if (expected !== 200) return;
            m.net.push({ role: null, maker: null, model: null, spec: null, included: true, id: out.body.deviceId, alive: true });
            assign(m, out.body.deviceId);
          },
        };
      }
      const target = choice === 0 || !model.net.length ? null : pick(model.net, v[2]).id;
      return {
        told: `電波の割り当て ${bssid} ${target ? '機器' : '解除'}`,
        send: () => world.send(terminal, 'PUT', url, { deviceId: target }),
        apply: (m) => {
          // 消した機器への割り当ても、消した電波への割り当ても 404。
          if (!m.radios[index]!.alive || (target && !m.net.find((n) => n.id === target)!.alive)) return 404;
          assign(m, target);
          return 200;
        },
      };
    },
  },
  alert: {
    weight: 2,
    op: (world, _model, terminal, v) => {
      const index = (v[0] ?? 0) % 3;
      return {
        told: `アラートの確認 ${index}`,
        send: () => world.send(terminal, 'POST', `/clients/alerts/${world.alertId(index)}/acknowledge`),
        apply: (m) => (index < 2 ? ((m.alerts[index] = true), 200) : 404),
      };
    },
  },
  invalid: {
    weight: 1,
    op: (world, model, terminal, v) => {
      const target = deviceOf(model, v[1]);
      const [method, url, body] = pick<['POST' | 'PUT', string, object]>([
        ['PUT', `/clients/${world.id(model.devices[0]!.apiKey)}`, { name: '   ' }],
        ['PUT', `/clients/${world.id(model.devices[0]!.apiKey)}`, { kioskInitialRoute: 'nowhere' }],
        ['POST', '/clients/network-devices', { owner: 'x' }],
        ['PUT', '/kiosk-settings/inquiry-receivers', { receiverClientDeviceIds: [] }],
        ['POST', '/sites', { key: '  ' }],
      ], v[0]);
      return { told: `不正な登録 ${url} ${target.name}`, send: () => world.send(terminal, method, url, body), apply: () => 400 };
    },
  },
};

// values の先頭は端末、2番目以降が各操作の選択。
defineOperationSequences<Model, PortalWorld>({
  title: 'ポータル・端末管理の操作の組み合わせ',
  env: {
    seed: process.env.CLIENT_PORTAL_SEQUENCE_SEED, runs: process.env.CLIENT_PORTAL_SEQUENCE_RUNS,
    maxCommands: process.env.CLIENT_PORTAL_SEQUENCE_MAX_COMMANDS, timeLimit: process.env.CLIENT_PORTAL_SEQUENCE_TIME_LIMIT_MS,
    replay: process.env.CLIENT_PORTAL_SEQUENCE_REPLAY,
  },
  open: openWorld as unknown as () => Promise<PortalWorld>,
  kinds,
  conflict: (out) => (out.status === 503 && out.body.errorCode === 'P2034' && String(out.body.message).includes('networkRadio')
    ? '電波の割り当てを同時に送ると、片方が 503 になる' : null),
  fixed: [
    {
      name: '拠点の追加、端末の登録と2度目、設定の変更',
      steps: [
        ['site', [0, 0, 1]], ['resend', [0]], ['register', [0, 0, 1, 1]], ['resend', [0]], ['doubleRegister', [0, 1, 0, 0]], ['register', [1, 2]],
        ['update', [0, 4, 0, 1]], ['update', [0, 4, 11, 0]], ['update', [0, 2, 13, 1]], ['update', [1, 2, 13, 0]], ['update', [0, 2, 15, 0]],
        ['update', [0, 2, 15, 3]], ['update', [0, 5, 0, 1]], ['update', [0, 2, 1, 0]], ['invalid', [0, 0, 0]], ['invalid', [0, 2, 0]],
      ],
    },
    {
      name: 'キオスクの設定、通信機器と電波、アラート',
      steps: [
        ['receivers', [0, 5, 2, 2, 0, 0]], ['receivers', [1, 3, 8, 3, 3, 0]], ['receivers', [0, 1, 1, 4, 0, 0]], ['tabOrder', [0, 2, 3, 7]], ['resend', [0]],
        ['portalCards', [0, 1, 2, 3, 5]], ['initialRoute', [0, 2, 3]], ['netCreate', [0, 0]], ['netUpdate', [0, 0, 2]], ['radio', [0, 0, 1, 0]],
        ['radio', [0, 2, 4, 0]], ['netRemove', [0, 0]], ['resend', [0]], ['radio', [0, 2, 5, 0]], ['resend', [0]], ['alert', [0, 0]], ['resend', [0]], ['alert', [1, 2]],
      ],
    },
  ],
});
