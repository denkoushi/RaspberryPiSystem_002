/**
 * 通話（キオスクの呼び出し先一覧と呼び出しの合図）の操作の組み合わせ点検。
 * 端末の登録・名前と場所の変更・生存の合図・状態の報告・一覧から外す設定・削除と、合図の接続・切断・呼び出しを混ぜ、
 * 毎回の手順のあとに2台の端末が見る呼び出し先一覧と独立した模型が一致することを確かめる。
 *
 * 流さない操作: 実際の音声・映像（WebRTC の中継は実機が要る）、WebSocket の通信そのもの（登録された受け口を直接呼ぶ）。
 * 端末を消す操作は画面にも API にも無いので、DB から直接消す。12時間の経過は最後に見た時刻を昔へ書き換える。
 * 結果の行（OPSEQ_RESULT）は operation-sequence-harness.ts が出す。
 */
import { randomUUID } from 'node:crypto';

import Fastify from 'fastify';
import { expect } from 'vitest';

import { defineOperationSequences, pick, type Kind, type Op, type Out, type World } from './operation-sequence-harness.js';

type Device = {
  alive: boolean;
  name: string;
  location: string | null;
  excluded: boolean;
  stale: boolean;
  host: string | null;
  ip: string | null;
  connected: boolean;
};
type Model = { devices: Device[] };

const VIEWERS = [0, 1];
const COUNT = 4;
const NAMES = ['加工セル', '組立場', '検査室', '事務所'];
const PLACES = ['第1工場', '第2工場', null];

type Socket = {
  readyState: number;
  inbox: Array<Record<string, any>>;
  handlers: Record<string, (arg?: unknown) => unknown>;
  on: (event: string, handler: (arg?: unknown) => unknown) => void;
  send: (data: string) => void;
  close: (code?: number) => void;
};
const newSocket = (): Socket => {
  const socket: Socket = {
    readyState: 1, inbox: [], handlers: {},
    on: (event, handler) => { socket.handlers[event] = handler; },
    send: (data) => { socket.inbox.push(JSON.parse(data)); },
    close: () => { socket.readyState = 3; },
  };
  return socket;
};

async function openWorld() {
  const originalEnv = { enabled: process.env.WEBRTC_ENABLED, exclude: process.env.WEBRTC_CALL_EXCLUDE_CLIENT_IDS };
  process.env.WEBRTC_ENABLED = 'true';
  process.env.WEBRTC_CALL_EXCLUDE_CLIENT_IDS = '';
  const { prisma: db } = await import('../../lib/prisma.js');
  const { registerErrorHandler } = await import('../../plugins/error-handler.js');
  const { registerClientRoutes } = await import('../clients/index.js');
  const { registerKioskCallTargetsRoute } = await import('../kiosk/call-targets.js');
  const { normalizeClientKey, getWebRTCCallExcludeClientIds } = await import('../kiosk/shared.js');
  const { registerWebRTCRoutes } = await import('../webrtc/index.js');
  const { createTestUser } = await import('./helpers.js');

  const app = Fastify();
  registerErrorHandler(app);
  await app.register(async (api) => {
    await registerClientRoutes(api);
    await registerKioskCallTargetsRoute(api, { normalizeClientKey, getWebRTCCallExcludeClientIds });
  }, { prefix: '/api' });

  // 合図の受け口は WebSocket なので、本物の登録関数に受け口を控える偽の app を渡す。
  let signaling: ((socket: Socket, req: object) => Promise<void>) | undefined;
  const sub = { log: app.log, get: (_path: string, _options: object, handler: typeof signaling) => { signaling = handler; } };
  await registerWebRTCRoutes({ log: app.log, register: async (plugin: (instance: unknown) => Promise<void>) => plugin(sub) } as never);

  const admin = await createTestUser('ADMIN');
  const prefix = `opseq-call-${randomUUID().slice(0, 8)}`;
  let generation = 0;
  let ids: string[] = [];
  /** 消した端末の ID も覚え、一覧に残っていたら見えるようにする。 */
  const owner = new Map<string, string>();
  const sockets: Array<Socket | undefined> = [];

  const apiKey = (i: number) => `${prefix}-${generation}-d${i}`;
  const statusClientId = (i: number) => `${prefix}-${generation}-s${i}`;
  const send = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, clientKey?: string): Promise<Out> => {
    const out = await app.inject({
      method, url: `/api${url}`,
      headers: { authorization: `Bearer ${admin.token}`, ...(clientKey ? { 'x-client-key': clientKey } : {}) },
      ...(payload ? { payload } : {}),
    });
    return { status: out.statusCode, body: out.json(), headers: out.headers };
  };
  const syncExcluded = (excluded: Set<string>) => { process.env.WEBRTC_CALL_EXCLUDE_CLIENT_IDS = [...excluded].join(','); };
  const disconnect = async (i: number) => {
    const socket = sockets[i];
    if (!socket) return;
    sockets[i] = undefined;
    socket.readyState = 3;
    await socket.handlers.close?.();
  };
  const clear = async () => {
    for (let i = 0; i < COUNT; i += 1) await disconnect(i);
    await db.clientStatus.deleteMany({ where: { clientId: { startsWith: prefix } } });
    await db.clientDevice.deleteMany({ where: { apiKey: { startsWith: prefix } } });
  };
  const register = async (i: number, name: string, location: string | null) => {
    const out = await send('POST', '/clients', { apiKey: apiKey(i), name, location });
    if (out.status === 200) {
      ids[i] = out.body.client.id;
      owner.set(ids[i]!, `d${i}`);
    }
    return out;
  };

  const world = {
    db, send, apiKey, statusClientId, register, disconnect, sockets,
    id: (i: number) => ids[i]!,
    connect: async (i: number): Promise<Socket> => {
      const socket = newSocket();
      await signaling!(socket, { headers: { 'x-client-key': apiKey(i) }, url: '/webrtc/signaling', query: {} });
      // 置き換えられた前の接続の切断は、本物の close と同じく後から届く。
      const previous = sockets[i];
      if (socket.readyState === 1) {
        sockets[i] = socket;
        if (previous) await previous.handlers.close?.();
      }
      return socket;
    },
    setExcluded: (i: number, excluded: boolean) => {
      const current = new Set(getWebRTCCallExcludeClientIds());
      if (excluded) current.add(ids[i]!);
      else current.delete(ids[i]!);
      syncExcluded(current);
    },
    reset: async (): Promise<Model> => {
      await clear();
      generation += 1;
      ids = [];
      owner.clear();
      syncExcluded(new Set());
      const devices: Device[] = [];
      for (let i = 0; i < COUNT; i += 1) {
        await register(i, NAMES[i]!, PLACES[0]!);
        devices.push({ alive: true, name: NAMES[i]!, location: PLACES[0]!, excluded: false, stale: false, host: null, ip: null, connected: false });
      }
      return { devices };
    },
    // 外した端末の中身は一覧に出ず、同時の送信の順が見分けられないので、除外を一時的に空にした一覧も読む。
    read: async () => {
      const views = [];
      const excluded = process.env.WEBRTC_CALL_EXCLUDE_CLIENT_IDS ?? '';
      for (const [viewer, all] of [false, true].flatMap((flag) => VIEWERS.map((v) => [v, flag] as const))) {
        process.env.WEBRTC_CALL_EXCLUDE_CLIENT_IDS = all ? '' : excluded;
        const out = await send('GET', '/kiosk/call/targets', undefined, apiKey(viewer));
        views.push({
          status: out.status,
          self: owner.get(out.body.selfClientId) ?? out.body.selfClientId,
          targets: (out.body.targets ?? [])
            .filter((t: any) => owner.has(t.clientId))
            .map((t: any) => ({ id: owner.get(t.clientId), name: t.name, location: t.location, stale: t.stale, hostname: t.hostname, ipAddress: t.ipAddress }))
            .sort((a: any, b: any) => a.id.localeCompare(b.id)),
        });
      }
      process.env.WEBRTC_CALL_EXCLUDE_CLIENT_IDS = excluded;
      return views;
    },
    expected: (model: Model) =>
      [false, true].flatMap((all) => VIEWERS.map((viewer) => ({
        status: 200,
        self: `d${viewer}`,
        targets: model.devices.flatMap((d, i) =>
          i === viewer || !d.alive || (d.excluded && !all)
            ? []
            : [{ id: `d${i}`, name: d.name, location: d.location, stale: d.stale, hostname: d.host ?? d.name, ipAddress: d.ip ?? 'unknown' }]),
      }))),
    close: async () => {
      await clear();
      await db.authSession.deleteMany({ where: { userId: admin.user.id } }).catch(() => undefined);
      await db.user.delete({ where: { id: admin.user.id } }).catch(() => undefined);
      await app.close();
      await db.$disconnect();
      if (originalEnv.enabled === undefined) delete process.env.WEBRTC_ENABLED;
      else process.env.WEBRTC_ENABLED = originalEnv.enabled;
      if (originalEnv.exclude === undefined) delete process.env.WEBRTC_CALL_EXCLUDE_CLIENT_IDS;
      else process.env.WEBRTC_CALL_EXCLUDE_CLIENT_IDS = originalEnv.exclude;
    },
  };
  return world;
}

type CallWorld = Awaited<ReturnType<typeof openWorld>> & World<Model>;

const ok = (body: unknown = {}): Out => ({ status: 200, body, headers: {} });
const op = (told: string, send: Op<Model>['send'], apply: Op<Model>['apply'], extra: Partial<Op<Model>> = {}): Op<Model> => ({ told, send, apply, ...extra });

const kinds: Record<string, Kind<Model, CallWorld>> = {
  rename: {
    weight: 3,
    op: (world, model, _terminal, v) => {
      const i = v[0]! % COUNT;
      if (!model.devices[i]!.alive) return null;
      const name = `${pick(NAMES, v[1])}${v[2]! % 3}`;
      const location = pick(PLACES, v[3]);
      return op(`端末${i}の名前と場所を ${name}/${location} に`, () => world.send('PUT', `/clients/${world.id(i)}`, { name, location }), (m) => {
        Object.assign(m.devices[i]!, { name, location });
        return 200;
      });
    },
  },
  heartbeat: {
    weight: 3,
    op: (world, model, _terminal, v) => {
      const i = v[0]! % COUNT;
      return op(`端末${i}の生存の合図`, () => world.send('POST', '/clients/heartbeat', {}, world.apiKey(i)), (m) => {
        if (!m.devices[i]!.alive) return 404;
        m.devices[i]!.stale = false;
        return 200;
      });
    },
  },
  report: {
    weight: 3,
    op: (world, _model, _terminal, v) => {
      const i = v[0]! % COUNT;
      const host = `host-${v[1]! % 4}`;
      const ip = `10.0.0.${v[2]! % 5 + 1}`;
      const body = { clientId: world.statusClientId(i), hostname: host, ipAddress: ip, cpuUsage: 1, memoryUsage: 1, diskUsage: 1 };
      return op(`端末${i}の状態報告 ${host} ${ip}`, () => world.send('POST', '/clients/status', body, world.apiKey(i)), (m) => {
        const d = m.devices[i]!;
        if (!d.alive) return 404;
        Object.assign(d, { host, ip, stale: false });
        return 200;
      });
    },
  },
  age: {
    weight: 2,
    op: (world, model, _terminal, v) => {
      const i = v[0]! % COUNT;
      if (!model.devices[i]!.alive) return null;
      return op(`端末${i}が13時間音沙汰なし`, async () => {
        await world.db.clientDevice.update({ where: { id: world.id(i) }, data: { lastSeenAt: new Date(Date.now() - 13 * 3600_000) } });
        return ok();
      }, (m) => {
        m.devices[i]!.stale = true;
        return 200;
      });
    },
  },
  exclude: {
    weight: 3,
    op: (world, model, _terminal, v) => {
      const i = v[0]! % COUNT;
      if (!model.devices[i]!.alive) return null;
      const excluded = v[1]! % 2 === 0;
      return op(`端末${i}を通話の相手から${excluded ? '外す' : '戻す'}`, async () => {
        world.setExcluded(i, excluded);
        return ok();
      }, (m) => {
        m.devices[i]!.excluded = excluded;
        return 200;
      });
    },
  },
  remove: {
    weight: 2,
    op: (world, model, _terminal, v) => {
      const i = 2 + (v[0]! % (COUNT - 2));
      if (!model.devices[i]!.alive) return null;
      return op(`端末${i}を消す`, async () => {
        await world.db.clientDevice.deleteMany({ where: { apiKey: world.apiKey(i) } });
        return ok();
      }, (m) => {
        Object.assign(m.devices[i]!, { alive: false });
        return 200;
      }, { once: true, solo: true });
    },
  },
  register: {
    weight: 2,
    op: (world, model, _terminal, v) => {
      const i = v[0]! % COUNT;
      const name = `${pick(NAMES, v[1])}新`;
      const location = pick(PLACES, v[2]);
      return op(`端末${i}の登録 ${name}`, () => world.register(i, name, location), (m) => {
        const d = m.devices[i]!;
        // 登録済みなら名前と場所は変わらず、生存だけ更新する。消した端末の再登録は別の端末になる。
        if (d.alive) d.stale = false;
        else Object.assign(d, { alive: true, name, location, excluded: false, stale: false, host: null, ip: null, connected: false });
        return 200;
      }, { solo: true });
    },
  },
  connect: {
    weight: 3,
    op: (world, model, _terminal, v) => {
      const i = v[0]! % COUNT;
      return op(`端末${i}が合図につなぐ`, async () => ok({ open: (await world.connect(i)).readyState === 1 }), () => 200, {
        solo: true,
        adopt: async (out, m) => {
          expect(out.body.open, `決まりS[合図の接続の可否が違う]: 端末${i}`).toBe(m.devices[i]!.alive);
          if (out.body.open) m.devices[i]!.connected = true;
        },
      });
    },
  },
  disconnect: {
    weight: 1,
    op: (world, model, _terminal, v) => {
      const i = v[0]! % COUNT;
      if (!model.devices[i]!.connected) return null;
      return op(`端末${i}が合図を切る`, async () => {
        await world.disconnect(i);
        return ok();
      }, (m) => {
        m.devices[i]!.connected = false;
        return 200;
      }, { once: true, solo: true });
    },
  },
  call: {
    weight: 4,
    op: (world, model, _terminal, v) => {
      const callers = model.devices.flatMap((d, i) => (d.connected && d.alive ? [i] : []));
      if (!callers.length) return null;
      const from = pick(callers, v[0]);
      const to = (from + 1 + (v[1]! % (COUNT - 1))) % COUNT;
      return op(`端末${from}が端末${to}を呼んで取り消す`, async () => {
        const caller = world.sockets[from]!;
        const callee = world.sockets[to];
        caller.inbox.length = 0;
        if (callee) callee.inbox.length = 0;
        const message = (body: object) => caller.handlers.message!(Buffer.from(JSON.stringify(body)));
        await message({ type: 'invite', to: world.id(to) });
        const incoming = callee?.inbox.find((item) => item.type === 'incoming');
        const result = {
          incoming: incoming ? { fromCaller: incoming.from === world.id(from), name: incoming.payload.callerName } : null,
          error: caller.inbox.find((item) => item.type === 'error')?.payload.message.replace(world.id(to), '相手') ?? null,
        };
        if (incoming) await message({ type: 'cancel', callId: incoming.callId });
        return ok(result);
      }, () => 200, {
        solo: true,
        adopt: async (out, m) => {
          const target = m.devices[to]!;
          expect(out.body, `決まりC[呼び出しの結果が違う]: 端末${from}から端末${to}`).toEqual(
            !target.alive ? { incoming: null, error: 'Client 相手 not found' }
              : target.connected ? { incoming: { fromCaller: true, name: m.devices[from]!.name }, error: null }
                : { incoming: null, error: 'Callee is not connected' });
        },
      });
    },
  },
};

defineOperationSequences<Model, CallWorld>({
  title: '通話の呼び出し先の操作の組み合わせ',
  env: {
    seed: process.env.CALL_SEQUENCE_SEED, runs: process.env.CALL_SEQUENCE_RUNS,
    maxCommands: process.env.CALL_SEQUENCE_MAX_COMMANDS, timeLimit: process.env.CALL_SEQUENCE_TIME_LIMIT_MS,
    replay: process.env.CALL_SEQUENCE_REPLAY,
  },
  open: openWorld as unknown as () => Promise<CallWorld>,
  kinds,
  fixed: [
    {
      name: '名前と場所の変更、状態の報告、音沙汰なし、外す・戻す',
      steps: [
        ['rename', [0, 2, 1, 1, 1]], ['report', [0, 2, 1, 2]], ['age', [0, 2]], ['heartbeat', [0, 2]], ['age', [0, 3]], ['report', [0, 3, 2, 3]],
        ['exclude', [0, 2, 0]], ['resend', [0]], ['rename', [1, 2, 0, 2, 2]], ['exclude', [0, 2, 1]], ['exclude', [0, 0, 0]], ['together', [0, 0, 2, 0, 1, 2, 1, 1]],
      ],
    },
    {
      name: '合図の接続と呼び出し、端末の削除と登録し直し',
      steps: [
        ['connect', [0, 0]], ['call', [0, 0, 1]], ['connect', [0, 2]], ['call', [0, 0, 1]], ['connect', [0, 2]], ['call', [0, 0, 1]],
        ['remove', [0, 0]], ['call', [0, 0, 1]], ['heartbeat', [0, 2]], ['report', [0, 2, 1, 1]], ['disconnect', [0, 2]], ['connect', [0, 2]],
        ['register', [0, 2, 1, 1]], ['resend', [0]], ['call', [0, 0, 1]], ['connect', [0, 2]], ['call', [0, 0, 1]],
      ],
    },
  ],
});
