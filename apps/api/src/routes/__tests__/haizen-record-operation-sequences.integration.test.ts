/**
 * 配膳の場所（配膳の記録・閲覧タブレット。/kiosk/inventory/haizen、/kiosk/viewer）が見せる記録の操作の組み合わせ点検。
 * 資源CDと棚の紐付け、棚と目安の追加・削除・メモ・写真・並べ替え、Zero2W の担当棚と読み取り、
 * 配膳の記録の「消す」、照合の記録の保存を混ぜ、毎回の手順のあとに保存された内容と独立した模型が
 * 一致することを確かめる。画面は動かさず、画面と端末が呼ぶ API を直接呼ぶ。
 *
 * 流さない操作: 配膳スマホの「置く」「移す」「消す」の分配の記録（配膳の試験で流す）、閲覧タブレットの
 * 棚卸の「対象」（棚卸の試験で流す）、開始ページ（端末内だけに保存）、伝票の写真・文字読み取り・音声・
 * 読み取り画像（カメラと DGX が要る）、棚読み取り端末の edge-scans（実機が要る）。
 * 未確認: 日程の完了で記録が消える動き、研削の着荷の読み取り。
 * 結果の行（OPSEQ_RESULT）は operation-sequence-harness.ts が出す。
 */
import { randomUUID } from 'node:crypto';

import { SHELF_DIRECTIONS, composeArea } from '@raspi-system/shelf-layout-core';
import Fastify from 'fastify';

import { defineOperationSequences, pick, type Kind, type Op, type Out, type World } from './operation-sequence-harness.js';

const SCAN_ON_REMOVED_SHELF = 'Zero2W の読み取りと棚の削除が同時だと、消した棚に配膳の記録が残る';
const PRESET_ON_REMOVED_SHELF = '担当棚の設定と棚の削除が同時だと、消した棚が担当棚に残る';

const ORDER_WITH_REMOVED_SHELF = '棚の削除と並べ替えが同時だと、並べ替え全体が 404 で保存されない';

type Shelf = { memo: string | null; photo: string | null; order: number | null };
type Placed = { shelf: string; device: number; dist: number | null };
type Verify = { device: number; link: string | null; outcome: string };
type Model = {
  landmarks: string[];
  shelves: Record<string, Shelf>;
  links: Record<string, string[]>;
  preset: Array<string | null>;
  current: Record<string, Placed>;
  events: string[];
  verify: Record<string, Verify>;
  /** 本体が2回に分けて確定する操作の、1回目で読んだ値。 */
  pending: Record<string, string | null>;
};

const PHOTOS = [
  ['image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64')],
  ['image/png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 4]).toString('base64')],
  ['image/webp', Buffer.from('RIFF0000WEBPx').toString('base64')],
  ['image/png', Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64')],
] as const;

const byKey = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));

async function openWorld() {
  const { prisma: db } = await import('../../lib/prisma.js');
  const { registerErrorHandler } = await import('../../plugins/error-handler.js');
  const { registerMobilePlacementRoutes } = await import('../mobile-placement/index.js');
  const app = Fastify();
  registerErrorHandler(app);
  await app.register(registerMobilePlacementRoutes, { prefix: '/api' });

  const prefix = `点検${randomUUID().slice(0, 6)}`;
  let generation = 0;
  let tag = 0;
  // 0,1: 配膳スマホ（画面の端末）、2,3: Zero2W。
  let devices: Array<{ id: string; apiKey: string }> = [];

  const send = async (terminal: number, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object): Promise<Out> => {
    for (let attempt = 0; ; attempt += 1) {
      const out = await app.inject({
        method, url: `/api/mobile-placement${url}`,
        headers: { 'x-client-key': devices[terminal]!.apiKey },
        ...(payload ? { payload } : {}),
      });
      const body = out.json();
      // 「もう一度お試しください」は、人と同じように送り直す。
      if (out.statusCode === 409 && String(body.message).includes('もう一度') && attempt < 5) continue;
      return { status: out.statusCode, body, headers: out.headers };
    }
  };

  const base = () => `${prefix}g${generation}`;
  const landmark = (i: number) => `${base()}目安${i}`;
  const shelfCodes = () => [landmark(0), composeArea(landmark(0), SHELF_DIRECTIONS[1]), composeArea(landmark(1), SHELF_DIRECTIONS[4]), landmark(1)];
  // 資源CDは20文字以内。
  const resourceCd = (i: number) => `R${prefix.slice(2)}-${generation}-${i}`;
  const order = (i: number) => `${base()}-order${i}`;

  const clear = async () => {
    const ids = devices.map((d) => d.id);
    await db.haizenCurrentPlacement.deleteMany({ where: { clientDeviceId: { in: ids } } });
    await db.haizenScanEvent.deleteMany({ where: { clientDeviceId: { in: ids } } });
    await db.mobileSlipVerifyRecord.deleteMany({ where: { clientDeviceId: { in: ids } } });
    await db.mobilePlacementResourceShelf.deleteMany({ where: { resourceCd: { startsWith: `R${prefix.slice(2)}-` } } });
    await db.productionScheduleResourceMaster.deleteMany({ where: { resourceCd: { startsWith: `R${prefix.slice(2)}-` } } });
    await db.mobilePlacementShelf.deleteMany({ where: { shelfCodeRaw: { startsWith: prefix } } });
    await db.mobilePlacementShelfLandmark.deleteMany({ where: { name: { startsWith: prefix } } });
    await db.clientDevice.deleteMany({ where: { id: { in: ids } } });
  };

  const world = {
    db, send, landmark, shelfCodes, resourceCd, order,
    device: (i: number) => devices[i]!,
    nextTag: () => `tag${(tag += 1)}`,
    verifyId: (i: number) => `00000000-0000-4000-8000-${String(generation).padStart(8, '0')}${String(i).padStart(4, '0')}`,
    reset: async (): Promise<Model> => {
      await clear();
      generation += 1;
      devices = [];
      for (const i of [0, 1, 2, 3]) {
        const apiKey = `opseq-hr-${randomUUID()}`;
        const row = await db.clientDevice.create({ data: { apiKey, name: `${base()}-d${i}`, haizenEdgeEnabled: i >= 2 } });
        devices.push({ id: row.id, apiKey });
      }
      for (const i of [0, 1]) {
        await db.productionScheduleResourceMaster.create({ data: { resourceCd: resourceCd(i), resourceName: `${base()}資源${i}`, resourceClassCd: 'R', resourceGroupCd: 'R' } });
      }
      // 棚がない時の拒否ばかりにならないよう、目安1と棚1つは最初から置く。
      await db.mobilePlacementShelfLandmark.create({ data: { name: landmark(1) } });
      await db.mobilePlacementShelf.create({ data: { shelfCodeRaw: shelfCodes()[2]! } });
      return {
        landmarks: [landmark(1)], shelves: { [shelfCodes()[2]!]: { memo: null, photo: null, order: null } }, links: {},
        preset: [null, null, null, null], current: {}, events: [], verify: {}, pending: {},
      };
    },
    read: async (_model: Model) => {
      const ids = devices.map((d) => d.id);
      const indexOf = (id: string) => ids.indexOf(id);
      const shelves = await db.mobilePlacementShelf.findMany({ where: { shelfCodeRaw: { startsWith: base() } }, include: { photo: true } });
      const links = await db.mobilePlacementResourceShelf.findMany({
        where: { resourceCd: { in: [resourceCd(0), resourceCd(1)] } }, include: { shelf: true },
      });
      const current = await db.haizenCurrentPlacement.findMany({ where: { clientDeviceId: { in: ids } } });
      const events = await db.haizenScanEvent.findMany({ where: { clientDeviceId: { in: ids } } });
      const verify = await db.mobileSlipVerifyRecord.findMany({ where: { clientDeviceId: { in: ids } } });
      const rows = await db.clientDevice.findMany({ where: { id: { in: ids } } });
      // タブレットが読む一覧も、保存した内容と同じであること。
      const [shownLinks, shownCurrent, shownVerify] = [
        await send(0, 'GET', '/resource-shelves'), await send(0, 'GET', '/haizen-current?limit=200'), await send(0, 'GET', '/verify-records?days=1'),
      ];
      for (const out of [shownLinks, shownCurrent, shownVerify]) {
        if (out.status !== 200) throw new Error(`決まりD[一覧が読めない]: ${out.status} ${JSON.stringify(out.body)}`);
      }
      const linked: Record<string, string[]> = {};
      for (const link of links) {
        const codes = (linked[link.resourceCd] ??= []);
        if (link.shelf) codes.push(link.shelf.shelfCodeRaw);
        codes.sort();
      }
      const shown = (shownLinks.body.resources as Array<{ resourceCd: string; shelfCodes: string[] }>)
        .filter((r) => r.resourceCd === resourceCd(0) || r.resourceCd === resourceCd(1));
      return {
        landmarks: (await db.mobilePlacementShelfLandmark.findMany({ where: { name: { startsWith: base() } } })).map((l) => l.name).sort(),
        shelves: byKey(Object.fromEntries(shelves.map((s) => [s.shelfCodeRaw, {
          memo: s.displayLabel, photo: s.photo ? `${s.photo.contentType}:${Buffer.from(s.photo.bytes).toString('base64')}` : null, order: s.sortOrder,
        }]))),
        links: byKey(linked),
        shownLinks: byKey(Object.fromEntries(shown.map((r) => [r.resourceCd, r.shelfCodes]))),
        preset: devices.map((d) => rows.find((r) => r.id === d.id)!.haizenPresetShelfCodeRaw),
        current: byKey(Object.fromEntries(current.map((c) => [c.manufacturingOrderBarcodeRaw, {
          shelf: c.shelfCodeRaw, device: indexOf(c.clientDeviceId), dist: c.distributionNumber,
        }]))),
        shownCurrent: byKey(Object.fromEntries((shownCurrent.body.rows as any[])
          .filter((c) => ids.includes(c.clientDeviceId))
          .map((c) => [c.manufacturingOrderBarcodeRaw, { shelf: c.shelfCodeRaw, device: indexOf(c.clientDeviceId), dist: c.distributionNumber }]))),
        events: events.map((e) => [e.rawBarcode, e.manufacturingOrderBarcodeRaw, e.presetShelfCodeRaw, indexOf(e.clientDeviceId), e.distributionNumber].join('|')).sort(),
        verify: byKey(Object.fromEntries(verify.map((r) => [r.clientVerifyId, { device: indexOf(r.clientDeviceId), link: r.clientRecordId, outcome: r.outcome }]))),
        shownVerify: verify.every((r) => shownVerify.body.records.some((x: any) => x.id === r.id && x.result === r.outcome)),
      };
    },
    expected: (model: Model) => ({
      landmarks: [...model.landmarks].sort(),
      shelves: byKey(model.shelves),
      links: byKey(model.links),
      shownLinks: byKey(Object.fromEntries([0, 1].map((i) => [resourceCd(i), model.links[resourceCd(i)] ?? []]))),
      preset: model.preset,
      current: byKey(model.current),
      shownCurrent: byKey(model.current),
      events: [...model.events].sort(),
      verify: byKey(model.verify),
      shownVerify: true,
    }),
    close: async () => {
      await clear();
      await app.close();
      await db.$disconnect();
    },
  };
  return world;
}
type RecordWorld = Awaited<ReturnType<typeof openWorld>> & World<Model>;

const enc = encodeURIComponent;

const landmarkAdd = (world: RecordWorld, terminal: number, v: number[]): Op<Model> => {
  const name = world.landmark((v[0] ?? 0) % 2);
  return {
    told: `目安の追加 ${name}`,
    send: () => world.send(terminal, 'POST', '/shelf-landmarks', { name: ` ${name} ` }),
    apply: (m) => (m.landmarks.includes(name) ? 409 : (m.landmarks.push(name), 200)),
  };
};

const shelfAdd = (world: RecordWorld, terminal: number, v: number[]): Op<Model> => {
  const index = (v[0] ?? 0) % 4;
  const code = world.shelfCodes()[index]!;
  const name = world.landmark(index < 2 ? 0 : 1);
  const memo = pick([undefined, ' 上の段 ', '', 'あ'.repeat(61)], v[1]);
  return {
    told: `棚の追加 ${code} メモ=${memo?.slice(0, 6)}`,
    send: () => world.send(terminal, 'POST', '/shelves', { shelfCodeRaw: code, ...(memo === undefined ? {} : { displayLabel: memo }) }),
    apply: (m) => {
      if ((memo?.trim().length ?? 0) > 60 || !m.landmarks.includes(name)) return 400;
      if (m.shelves[code]) return 409;
      m.shelves[code] = { memo: memo?.trim() || null, photo: null, order: null };
      return 200;
    },
  };
};

const shelfRemove = (world: RecordWorld, terminal: number, v: number[]): Op<Model> => {
  const code = pick(world.shelfCodes(), v[0]);
  return {
    told: `棚の削除 ${code}`,
    send: () => world.send(terminal, 'DELETE', `/shelves/${enc(code)}`),
    apply: (m) => {
      if (!m.shelves[code]) return 404;
      if (Object.values(m.current).some((c) => c.shelf === code)) return 409;
      delete m.shelves[code];
      m.preset = m.preset.map((p) => (p === code ? null : p));
      for (const key of Object.keys(m.links)) m.links[key] = m.links[key]!.filter((c) => c !== code);
      return 200;
    },
  };
};

const scan = (world: RecordWorld, v: number[]): Op<Model> => {
  const device = 2 + ((v[0] ?? 0) % 2);
  const order = world.order((v[1] ?? 0) % 3);
  const dist = pick([null, 1, 999, 7, 1000], v[2]);
  const raw = world.nextTag();
  const invalid = dist === 1000;
  const write = (m: Model, shelf: string | null) => {
    if (invalid || !shelf) return 400;
    m.current[order] = { shelf, device, dist };
    m.events.push([raw, order, shelf, device, dist].join('|'));
    return 200;
  };
  return {
    told: `Zero2W の読み取り 端末${device} ${order} 分配=${dist}`,
    send: () => world.send(device, 'POST', '/haizen-scans', { manufacturingOrderBarcodeRaw: order, distributionNumber: dist, rawBarcode: raw }),
    apply: (m) => write(m, m.preset[device]!),
    // 担当棚を読んでから記録を書くまでの間に、棚の削除が入れる。
    split: {
      rule: SCAN_ON_REMOVED_SHELF,
      phases: [(m) => ((m.pending[raw] = m.preset[device]!), 0), (m) => {
        const shelf = m.pending[raw]!;
        delete m.pending[raw];
        return write(m, shelf);
      }],
    },
  };
};

const preset = (world: RecordWorld, terminal: number, v: number[]): Op<Model> => {
  // 0: Zero2W 自身が設定、1: 画面の端末が対象を指定して設定。
  const byTablet = (v[0] ?? 0) % 2 === 1;
  const index = pick([2, 3, 2, 3, 0, -1], v[1]);
  const device = byTablet ? index : 2 + (Math.abs(index) % 2);
  const code = pick([...world.shelfCodes(), null], v[2]);
  const target = device < 0 ? randomUUID() : undefined;
  const raw = world.nextTag();
  const status = (m: Model) => (device < 0 ? 404 : device < 2 ? 400 : code && !m.shelves[code] ? 400 : 200);
  const write = (m: Model) => {
    if (code) m.preset = m.preset.map((p) => (p === code ? null : p));
    m.preset[device] = code;
    return 200;
  };
  return {
    told: `担当棚の設定 ${byTablet ? '画面から' : 'Zero2W から'} 端末${device} ${code}`,
    send: () => (byTablet
      ? world.send(terminal, 'PUT', `/haizen-target-devices/${target ?? world.device(device).id}/preset-shelf`, { shelfCodeRaw: code })
      : world.send(device, 'PATCH', '/haizen-preset-shelf', { shelfCodeRaw: code })),
    apply: (m) => (status(m) === 200 ? write(m) : status(m)),
    // 棚があることを確かめてから保存するまでの間に、棚の削除が入れる。
    split: {
      rule: PRESET_ON_REMOVED_SHELF,
      phases: [(m) => ((m.pending[raw] = String(status(m))), 0), (m) => {
        const seen = Number(m.pending[raw]);
        delete m.pending[raw];
        return seen === 200 ? write(m) : seen;
      }],
    },
  };
};

const currentRemove = (world: RecordWorld, terminal: number, v: number[]): Op<Model> => {
  const order = world.order((v[0] ?? 0) % 3);
  // 0: 条件なし、1: 見た時のまま、2: 画面を開いた後に変わった。
  const mode = (v[1] ?? 0) % 3;
  return {
    told: `配膳の記録を消す ${order} ${['条件なし', '見たまま', '古い'][mode]}`,
    send: async () => {
      const row = await world.db.haizenCurrentPlacement.findUnique({ where: { manufacturingOrderBarcodeRaw: order } });
      const seen = mode === 1 ? row?.updatedAt.toISOString() : mode === 2 ? '2000-01-01T00:00:00.000Z' : undefined;
      return world.send(terminal, 'DELETE', `/haizen-current/${row?.id ?? randomUUID()}${seen ? `?expectedUpdatedAt=${enc(seen)}` : ''}`);
    },
    apply: (m) => {
      if (!m.current[order]) return 404;
      if (mode === 2) return 409;
      delete m.current[order];
      return 200;
    },
    // 見た時の値は送る直前に読むので、他の操作と同時にすると模型と合わせられない。
    solo: mode !== 0,
  };
};

const kinds: Record<string, Kind<Model, RecordWorld>> = {
  landmarkAdd: { weight: 4, op: (world, _m, terminal, v) => landmarkAdd(world, terminal, v) },
  landmarkRemove: {
    weight: 1,
    op: (world, _model, terminal, v) => {
      const name = world.landmark((v[0] ?? 0) % 2);
      return {
        told: `目安の削除 ${name}`,
        send: () => world.send(terminal, 'DELETE', `/shelf-landmarks/${enc(name)}`),
        apply: (m) => {
          if (Object.keys(m.shelves).some((code) => code === name || code.startsWith(`${name} `))) return 409;
          if (!m.landmarks.includes(name)) return 404;
          m.landmarks = m.landmarks.filter((n) => n !== name);
          return 200;
        },
      };
    },
  },
  shelfAdd: { weight: 7, op: (world, _m, terminal, v) => shelfAdd(world, terminal, v) },
  shelfRemove: { weight: 3, op: (world, _m, terminal, v) => shelfRemove(world, terminal, v) },
  memo: {
    weight: 2,
    op: (world, _model, terminal, v) => {
      const code = pick(world.shelfCodes(), v[0]);
      const memo = pick([' 下の段 ', null, '', 'あ'.repeat(61)], v[1]);
      return {
        told: `棚のメモ ${code} ${memo?.slice(0, 6)}`,
        send: () => world.send(terminal, 'PATCH', `/shelves/${enc(code)}`, { displayLabel: memo }),
        apply: (m) => {
          if ((memo?.trim().length ?? 0) > 60) return 400;
          if (!m.shelves[code]) return 404;
          m.shelves[code]!.memo = memo?.trim() || null;
          return 200;
        },
      };
    },
  },
  photo: {
    weight: 2,
    op: (world, _model, terminal, v) => {
      const code = pick(world.shelfCodes(), v[0]);
      const kind = (v[1] ?? 0) % PHOTOS.length;
      const [contentType, dataBase64] = PHOTOS[kind]!;
      return {
        told: `棚の写真 ${code} ${contentType}`,
        send: () => world.send(terminal, 'PUT', `/shelves/${enc(code)}/photo`, { contentType, dataBase64 }),
        apply: (m) => {
          if (kind === 3) return 400;
          if (!m.shelves[code]) return 404;
          m.shelves[code]!.photo = `${contentType}:${dataBase64}`;
          return 200;
        },
      };
    },
  },
  shelfOrder: {
    weight: 2,
    op: (world, _model, terminal, v) => {
      const all = world.shelfCodes();
      const codes = pick([[...all].reverse(), all, [pick(all, v[1]), pick(all, v[2]), pick(all, v[1])], [], ['なし', pick(all, v[1])]], v[0]);
      const raw = world.nextTag();
      const known = (m: Model) => [...new Set(codes)].filter((code) => m.shelves[code]);
      const write = (m: Model, ordered: string[]) => {
        if (ordered.some((code) => !m.shelves[code])) return 404;
        for (const [code, shelf] of Object.entries(m.shelves)) {
          const at = ordered.indexOf(code);
          shelf.order = at < 0 ? null : at;
        }
        return 200;
      };
      return {
        told: `棚の並べ替え ${codes.join(',')}`,
        send: () => world.send(terminal, 'PUT', '/shelf-order', { shelfCodes: codes }),
        apply: (m) => write(m, known(m)),
        // 棚を読んでから順番を書くまでの間に、棚の削除が入れる。
        split: {
          rule: ORDER_WITH_REMOVED_SHELF,
          phases: [(m) => ((m.pending[raw] = JSON.stringify(known(m))), 0), (m) => {
            const seen = JSON.parse(m.pending[raw]!) as string[];
            delete m.pending[raw];
            return write(m, seen);
          }],
        },
      };
    },
  },
  resourceShelves: {
    weight: 5,
    op: (world, _model, terminal, v) => {
      const index = (v[0] ?? 0) % 3;
      const cd = world.resourceCd(index);
      const all = world.shelfCodes();
      const codes = pick([[], [pick(all, v[2])], [pick(all, v[2]), pick(all, v[3]), pick(all, v[2])], ['なし']], v[1]);
      return {
        told: `資源CDの棚 ${cd} ${codes.join(',')}`,
        send: () => world.send(terminal, 'PUT', `/resource-shelves/${enc(cd)}`, { shelfCodes: codes }),
        apply: (m) => {
          if (index === 2) return 404;
          const unique = [...new Set(codes)].sort();
          if (unique.some((code) => !m.shelves[code])) return 400;
          m.links[cd] = unique;
          return 200;
        },
      };
    },
  },
  preset: { weight: 6, op: (world, _m, terminal, v) => preset(world, terminal, v) },
  scan: { weight: 7, op: (world, _m, _terminal, v) => scan(world, v) },
  currentRemove: { weight: 4, op: (world, _m, terminal, v) => currentRemove(world, terminal, v) },
  verify: {
    weight: 4,
    op: (world, _model, terminal, v) => {
      const id = world.verifyId((v[0] ?? 0) % 3);
      const link = pick([undefined, '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'], v[1]);
      const outcome = pick(['match', 'mismatch', 'not_found', 'error'] as const, v[2]);
      return {
        told: `照合の記録 端末${terminal} ${id.slice(-1)} ${outcome} ${link ? '配置と結ぶ' : ''}`,
        send: () => world.send(terminal, 'POST', '/verify-records', {
          clientVerifyId: id, verifiedAt: new Date().toISOString(), transferOrderBarcodeRaw: '0000000001',
          actualOrderBarcodeRaw: '0000000002', actualFseibanRaw: 'TEST01', outcome, ...(link ? { clientRecordId: link } : {}),
        }),
        apply: (m) => {
          const saved = m.verify[id];
          if (!saved) {
            m.verify[id] = { device: terminal, link: link ?? null, outcome };
            return 201;
          }
          if (link && saved.device === terminal && saved.link === null) {
            saved.link = link;
            return 200;
          }
          return 409;
        },
      };
    },
  },
};

// values の先頭は端末、2番目以降が各操作の選択。
defineOperationSequences<Model, RecordWorld>({
  title: '配膳の場所（記録と閲覧タブレット）の操作の組み合わせ',
  env: {
    seed: process.env.HAIZEN_RECORD_SEQUENCE_SEED, runs: process.env.HAIZEN_RECORD_SEQUENCE_RUNS,
    maxCommands: process.env.HAIZEN_RECORD_SEQUENCE_MAX_COMMANDS, timeLimit: process.env.HAIZEN_RECORD_SEQUENCE_TIME_LIMIT_MS,
    replay: process.env.HAIZEN_RECORD_SEQUENCE_REPLAY,
  },
  open: openWorld as unknown as () => Promise<RecordWorld>,
  kinds,
  conflict: (out) => (out.status === 503 && out.body.errorCode === 'P2034' && String(out.body.message).includes('mobilePlacementShelf')
    ? '棚の削除と、並べ替えや紐付けの保存が同時だと、片方が 503 になる' : null),
  fixed: [
    {
      name: '目安と棚を作り、紐付け・担当棚・読み取り・消す',
      steps: [
        ['landmarkAdd', [0, 0]], ['resend', [0]], ['shelfAdd', [0, 0, 1]], ['resend', [0]], ['shelfAdd', [1, 1, 0]], ['landmarkRemove', [0, 0]],
        ['memo', [0, 0, 0]], ['photo', [0, 0, 0]], ['photo', [1, 0, 1]], ['shelfOrder', [0, 0]], ['resourceShelves', [0, 0, 2, 0, 1]],
        ['scan', [0, 0, 0, 1]], ['preset', [0, 0, 0, 0]], ['preset', [0, 1, 1, 0]], ['preset', [1, 0, 1, 1]], ['scan', [0, 0, 0, 1]],
        ['resend', [0]], ['scan', [0, 1, 0, 3]], ['shelfRemove', [0, 1]], ['currentRemove', [0, 0, 2]], ['currentRemove', [0, 0, 1]],
        ['resend', [0]], ['shelfRemove', [0, 1]], ['shelfRemove', [0, 0]], ['resend', [0]],
      ],
    },
    {
      name: '担当棚への読み取りと、その棚の削除を同時に送る',
      // 混み合うと順に処理される回があるので、消した棚を作り直して繰り返す。
      steps: Array.from({ length: 5 }, (): Array<[string, number[]]> => [
        ['preset', [0, 0, 0, 2]], ['together', [0, 9, 0, 0, 15, 2]], ['currentRemove', [0, 0, 0]], ['shelfAdd', [0, 2, 0]],
      ]).flat(),
      maybe: [SCAN_ON_REMOVED_SHELF],
    },
    {
      name: '照合の記録を送り直し、後から配置と結ぶ',
      steps: [
        ['verify', [0, 0, 0, 0]], ['resend', [0]], ['verify', [0, 0, 1, 0]], ['resend', [0]], ['verify', [1, 0, 2, 0]], ['verify', [1, 1, 2, 1]],
      ],
    },
  ],
});
