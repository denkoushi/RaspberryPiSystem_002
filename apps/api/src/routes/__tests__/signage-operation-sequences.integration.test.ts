/**
 * サイネージ・データボード（/admin/signage/*、/admin/visualization-dashboards、/admin/csv-dashboards、
 * キオスクのサイネージプレビューの選択）の操作の組み合わせ点検。
 * 予定の作成・変更・削除、PDF の取り込み・変更・削除、緊急表示、表示の一括切り替え、撮影する画面の登録、
 * 可視化と CSV ダッシュボードの設定、プレビュー先の選択を混ぜ、毎回の手順のあとに保存された内容と
 * 独立した模型が一致することを確かめる。画面は動かさず、画面が呼ぶ API を直接呼ぶ。
 *
 * 流さない操作: 撮影（ブラウザが要る）、画像の描画、CSV の取り込みと Gmail（外の物が要る）。
 * 未確認: 予定で使っている撮影画面の削除の拒否、期限つきの緊急表示、画像の中身。
 * 結果の行（OPSEQ_RESULT）は operation-sequence-harness.ts が出す。
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';

import fastifyMultipart from '@fastify/multipart';
import Fastify from 'fastify';

import { defineOperationSequences, pick, countKnown, type Kind, type Op, type Out, type World } from './operation-sequence-harness.js';
import { signageSwitchSchema } from '../../services/signage/signage-switch.service.js';

const EMERGENCY_TWICE = '緊急表示の設定を同時に送ると、有効な緊急表示が2件残る';
const CSV_ENABLED = 'CSVダッシュボードの画面の保存で、有効・無効の切り替えが保存されない';
const CSV_DEFAULTS = 'CSVダッシュボードの画面の保存で、送っていない取り込み方式・重複判定の列・表示形式が既定値に戻る';

type SwitchSeconds = ReturnType<typeof signageSwitchSchema.parse>['displaySeconds'];
type EntityName = 'pdf' | 'capture' | 'visualization' | 'csv';
type Row = { id: string; alive: boolean; data: Record<string, any> };
type Schedule = {
  id?: string; alive: boolean; name: string; priority: number; enabled: boolean; targets: string[]; pdfId: string | null;
  startTime: string; endTime: string; dayOfWeek: number[]; displaySeconds: number | null; startsOn: string | null; endsOn: string | null;
};
type Model = Record<EntityName, Row[]> & {
  schedules: Schedule[];
  emergencies: Array<{ message: string; enabled: boolean }>;
  preview: string | null;
};

const SWITCH_CONFLICT = '表示の切り替えを同時に送ると、片方が 500 になる';
// 名前が同じ設定が2件あっても模型と保存の並びが揃うように、欄の順によらない文字列で並べる。
const sortedJson = (x: unknown) => JSON.stringify(x, (_key, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));
const byJson = <T>(list: T[]) => list.map((x) => [sortedJson(x), x] as const).sort(([a], [b]) => a.localeCompare(b)).map(([, x]) => x);
const day = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;

async function openWorld() {
  const { prisma: db } = await import('../../lib/prisma.js');
  const { PdfStorage } = await import('../../lib/pdf-storage.js');
  const { registerErrorHandler } = await import('../../plugins/error-handler.js');
  const { registerSignageRoutes } = await import('../signage/index.js');
  const { registerVisualizationRoutes } = await import('../visualizations/index.js');
  const { registerCsvDashboardRoutes } = await import('../csv-dashboards/index.js');
  const { registerKioskSignagePreviewRoutes } = await import('../kiosk/signage-preview.js');
  const { createTestUser } = await import('./helpers.js');
  await PdfStorage.initialize();
  const app = Fastify();
  registerErrorHandler(app);
  await app.register(fastifyMultipart);
  await app.register(async (api) => {
    await registerSignageRoutes(api);
    registerVisualizationRoutes(api);
    registerCsvDashboardRoutes(api);
    await registerKioskSignagePreviewRoutes(api, {
      requireClientDevice: async (key) => ({ clientKey: String(key), clientDevice: await db.clientDevice.findUniqueOrThrow({ where: { apiKey: String(key) } }) }),
    });
  }, { prefix: '/api' });
  const users = [await createTestUser('ADMIN'), await createTestUser('MANAGER')];
  const prefix = `opseq-sig-${randomUUID().slice(0, 8)}`;
  // 一括切り替えはサイネージ端末と予定の全体を読むので、このDBの他の端末は対象から外す。
  await db.clientDevice.updateMany({ where: { isSignage: true }, data: { isSignage: false } });
  const signage = [];
  for (const name of ['sigA', 'sigB']) signage.push(await db.clientDevice.create({ data: { name: `${prefix}-${name}`, apiKey: `${prefix}-${name}`, isSignage: true } }));
  const plain = await db.clientDevice.create({ data: { name: `${prefix}-plain`, apiKey: `${prefix}-plain` } });
  const devices = [...signage, plain];
  let generation = 0;
  let serial = 0;

  const send = async (terminal: number, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object): Promise<Out> => {
    const out = await app.inject({
      method, url: `/api${url}`,
      headers: { authorization: `Bearer ${users[terminal]!.token}`, 'x-client-key': plain.apiKey },
      ...(payload ? { payload } : {}),
    });
    return { status: out.statusCode, body: out.json(), headers: out.headers };
  };
  const upload = async (terminal: number, name: string, content: string, fields: Record<string, string>): Promise<Out> => {
    const boundary = `----${prefix}`;
    const head = Object.entries({ name, ...fields }).map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join('')
      + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}.pdf"\r\nContent-Type: application/pdf\r\n\r\n`;
    const out = await app.inject({
      method: 'POST', url: '/api/signage/pdfs',
      headers: { authorization: `Bearer ${users[terminal]!.token}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([Buffer.from(head), Buffer.from(content), Buffer.from(`\r\n--${boundary}--\r\n`)]),
    });
    return { status: out.statusCode, body: out.json(), headers: out.headers };
  };

  const clear = async () => {
    await db.signageSchedule.deleteMany({});
    await db.signageEmergency.deleteMany({});
    const pdfs = await db.signagePdf.findMany({ where: { name: { startsWith: prefix } } });
    for (const pdf of pdfs) await fs.rm(pdf.filePath, { force: true });
    await db.signagePdf.deleteMany({ where: { name: { startsWith: prefix } } });
    await db.signageWebCapture.deleteMany({ where: { name: { startsWith: prefix } } });
    await db.visualizationDashboard.deleteMany({ where: { name: { startsWith: prefix } } });
    await db.csvDashboard.deleteMany({ where: { name: { startsWith: prefix } } });
    await db.clientDevice.update({ where: { id: plain.id }, data: { signagePreviewTargetDeviceId: null, signagePreviewTargetApiKey: null } });
  };

  const world = {
    db, send, upload, signage, plain, devices,
    name: () => `${prefix}-${generation}-${++serial}`,
    reset: async (): Promise<Model> => {
      await clear();
      generation += 1;
      return { pdf: [], capture: [], visualization: [], csv: [], schedules: [], emergencies: [], preview: null };
    },
    read: async (model: Model) => {
      const own = { where: { name: { startsWith: `${prefix}-${generation}-` } } };
      const schedules = await db.signageSchedule.findMany();
      const listed = await send(0, 'GET', '/signage/schedules/management');
      const emergency = await send(0, 'GET', '/signage/emergency');
      if (listed.status !== 200 || emergency.status !== 200) throw new Error(`決まりD[一覧が読めない]: ${listed.status} ${emergency.status}`);
      const pdfs = [];
      for (const p of await db.signagePdf.findMany(own)) {
        pdfs.push({ name: p.name, displayMode: p.displayMode, slideInterval: p.slideInterval, enabled: p.enabled, content: await fs.readFile(p.filePath, 'utf8').catch(() => '') });
      }
      const preview = await db.clientDevice.findUniqueOrThrow({ where: { id: plain.id } });
      return {
        schedules: byJson(schedules.map((s) => ({
          name: s.name, priority: s.priority, enabled: s.enabled, targets: [...s.targetClientDeviceIds].sort(), pdfId: s.pdfId,
          startTime: s.startTime, endTime: s.endTime, dayOfWeek: s.dayOfWeek, displaySeconds: s.displaySeconds, startsOn: day(s.startsOn), endsOn: day(s.endsOn),
        }))),
        legacyKeys: schedules.every((s) => s.targetClientDeviceIds.map((id) => devices.find((d) => d.id === id)?.apiKey).join() === s.targetClientKeys.join()),
        listed: listed.body.schedules.map((s: any) => s.id).sort().join() === schedules.map((s) => s.id).sort().join(),
        pdf: byJson(pdfs),
        capture: byJson((await db.signageWebCapture.findMany(own)).map((c) => ({ name: c.name, path: c.path, refreshIntervalSeconds: c.refreshIntervalSeconds, waitSeconds: c.waitSeconds, enabled: c.enabled }))),
        visualization: byJson((await db.visualizationDashboard.findMany(own)).map((v) => ({
          name: v.name, description: v.description, dataSourceType: v.dataSourceType, rendererType: v.rendererType,
          dataSourceConfig: v.dataSourceConfig, rendererConfig: v.rendererConfig, enabled: v.enabled,
        }))),
        csv: byJson((await db.csvDashboard.findMany(own)).map((c) => ({
          name: c.name, emptyMessage: c.emptyMessage, displayPeriodDays: c.displayPeriodDays, ingestMode: c.ingestMode,
          dedupKeyColumns: c.dedupKeyColumns, templateType: c.templateType, templateConfig: c.templateConfig, enabled: c.enabled,
        }))),
        emergencyRows: (await db.signageEmergency.findMany({ where: { enabled: true } })).map((e) => e.message).sort(),
        emergency: { enabled: emergency.body.enabled, message: emergency.body.message ?? null },
        preview: preview.signagePreviewTargetDeviceId,
        schedulesIds: model.schedules.filter((s) => s.alive && s.id).map((s) => s.id!).every((id) => schedules.some((s) => s.id === id)),
      };
    },
    expected: (model: Model) => {
      const alive = model.schedules.filter((s) => s.alive);
      const enabled = model.emergencies.filter((e) => e.enabled);
      const rows = (name: EntityName) => byJson(model[name].filter((r) => r.alive).map((r) => r.data));
      return {
        schedules: byJson(alive.map(({ id: _id, alive: _alive, targets, ...s }) => ({ ...s, targets: [...targets].sort() })).map((s) => ({
          name: s.name, priority: s.priority, enabled: s.enabled, targets: s.targets, pdfId: s.pdfId,
          startTime: s.startTime, endTime: s.endTime, dayOfWeek: s.dayOfWeek, displaySeconds: s.displaySeconds, startsOn: s.startsOn, endsOn: s.endsOn,
        }))),
        legacyKeys: true,
        // 一括切り替えで増えた予定の ID は模型が持たないので、中身の一覧と自分で作った ID で確かめる。
        listed: true,
        pdf: rows('pdf'), capture: rows('capture'), visualization: rows('visualization'), csv: rows('csv'),
        emergencyRows: enabled.map((e) => e.message).sort(),
        emergency: { enabled: enabled.length > 0, message: enabled.at(-1)?.message ?? null },
        preview: model.preview,
        schedulesIds: true,
      };
    },
    close: async () => {
      await clear();
      await db.clientDevice.deleteMany({ where: { id: { in: devices.map((d) => d.id) } } });
      await db.authSession.deleteMany({ where: { userId: { in: users.map((u) => u.user.id) } } });
      await db.user.deleteMany({ where: { id: { in: users.map((u) => u.user.id) } } });
      await app.close();
      await db.$disconnect();
    },
  };
  return world;
}
type SignageWorld = Awaited<ReturnType<typeof openWorld>> & World<Model>;

const at = <T>(list: T[], v: number | undefined): T | undefined => (list.length ? pick(list, v) : undefined);
const targetsOf = (world: SignageWorld, v: number | undefined) =>
  pick([[], [world.signage[0]!.id], [world.signage[1]!.id], world.signage.map((d) => d.id), [world.plain.id], [randomUUID()]], v);

/** 名前を持つ設定の作成・2台同時の作成・変更・削除。 */
type Entity = {
  label: string;
  url: string;
  key: string;
  created: number;
  create: (world: SignageWorld, name: string, v: number[]) => { body: Record<string, any>; data: Record<string, any> };
  /** 送る中身と、保存されるはずの差分。 */
  patch: (v: number[], row: Row) => { body: Record<string, any>; data: Record<string, any> };
  post?: (world: SignageWorld, terminal: number, name: string, body: Record<string, any>) => Promise<Out>;
  put?: (world: SignageWorld, terminal: number, row: Row, body: Record<string, any>) => Promise<Out>;
  removed?: (model: Model, id: string) => void;
};

const columns = [{ internalName: 'a', displayName: 'A列', csvHeaderCandidates: ['A'], dataType: 'string' as const, order: 0 }];
const table = (v: number | undefined) => ({ rowsPerPage: pick([10, 20, 30], v), fontSize: 20, displayColumns: ['a'] });
const grid = { cardsPerPage: 4, fontSize: 20, displayFields: ['a'] };

const ENTITIES: Record<EntityName, Entity> = {
  pdf: {
    label: 'PDF', url: '/signage/pdfs', key: 'pdf', created: 200,
    create: (_world, name, v) => {
      const body = { displayMode: pick(['SINGLE', 'SLIDESHOW'], v[0]), slideInterval: String(pick([5, 30], v[1])) };
      return { body, data: { name, displayMode: body.displayMode, slideInterval: Number(body.slideInterval), enabled: true, content: `%PDF-1.4\n% ${name}\n` } };
    },
    post: (world, terminal, name, body) => world.upload(terminal, name, `%PDF-1.4\n% ${name}\n`, body as Record<string, string>),
    patch: (v) => {
      const body = pick<Record<string, any>>([{ enabled: false }, { enabled: true }, { slideInterval: 10 }, { displayMode: 'SLIDESHOW' }, { slideInterval: null }], v[1]);
      return { body, data: body };
    },
    removed: (model, id) => model.schedules.forEach((s) => s.pdfId === id && (s.pdfId = null)),
  },
  capture: {
    label: '撮影画面', url: '/signage/web-captures', key: 'webCapture', created: 200,
    create: (_world, name, v) => {
      const body = { name, path: '/kiosk', refreshIntervalSeconds: pick([60, 300], v[0]), waitSeconds: pick([0, 3], v[1]), enabled: true };
      return { body, data: body };
    },
    patch: (v) => {
      const body = pick<Record<string, any>>([{ enabled: false }, { enabled: true }, { waitSeconds: 7 }, { refreshIntervalSeconds: 900 }, { path: '/admin' }], v[1]);
      return { body, data: body };
    },
  },
  visualization: {
    label: '可視化', url: '/visualizations', key: 'dashboard', created: 201,
    create: (_world, name, v) => {
      const body = { name, description: pick(['説明', null], v[0]), dataSourceType: 'opseq', rendererType: 'table', dataSourceConfig: { n: v[1] ?? 0 }, rendererConfig: {}, enabled: true };
      return { body, data: body };
    },
    patch: (v) => {
      const body = pick<Record<string, any>>([{ enabled: false }, { enabled: true }, { description: null }, { rendererConfig: { size: v[2] ?? 0 } }, { dataSourceConfig: { n: v[2] ?? 0 } }], v[1]);
      return { body, data: body };
    },
  },
  csv: {
    label: 'CSVダッシュボード', url: '/csv-dashboards', key: 'dashboard', created: 201,
    create: (_world, name, v) => {
      const cards = (v[0] ?? 0) % 2 === 1;
      const dedup = (v[1] ?? 0) % 2 === 1;
      const body = {
        name, columnDefinitions: columns, displayPeriodDays: 2, emptyMessage: 'なし',
        ingestMode: dedup ? 'DEDUP' : 'APPEND', dedupKeyColumns: dedup ? ['a'] : [],
        templateType: cards ? 'CARD_GRID' : 'TABLE', templateConfig: cards ? grid : table(v[2]),
      };
      const { columnDefinitions: _columns, ...data } = body;
      return { body, data: { ...data, enabled: true } };
    },
    // 画面（csvDashboardFormModel.ts の buildUpdatePayload）が送る欄。表示形式と設定は TABLE のときだけ送る。
    patch: (v, row) => {
      const shown = {
        displayPeriodDays: pick([1, 3, 7], v[1]), emptyMessage: pick(['なし', '空'], v[2]),
        ...(row.data.templateConfig.rowsPerPage ? { templateType: 'TABLE', templateConfig: table(v[3]) } : {}),
      };
      const body = { ...shown, dateColumnName: null, gmailSubjectPattern: null, enabled: (v[4] ?? 0) % 2 === 0, columnDefinitions: columns };
      // 本体の今の動き: enabled は捨てられ、送っていない欄は作成時の既定値になる（下の put が数える）。
      return { body, data: { ...shown, ingestMode: 'APPEND', dedupKeyColumns: [], templateType: 'TABLE' } };
    },
    put: async (world, terminal, row, body) => {
      const before = await world.db.csvDashboard.findUnique({ where: { id: row.id } });
      const out = await world.send(terminal, 'PUT', `/csv-dashboards/${row.id}`, body);
      const after = await world.db.csvDashboard.findUnique({ where: { id: row.id } });
      if (out.status === 200 && before && after) {
        if (after.enabled !== body.enabled) countKnown(CSV_ENABLED);
        if (after.ingestMode !== before.ingestMode || after.dedupKeyColumns.join() !== before.dedupKeyColumns.join() || after.templateType !== before.templateType) countKnown(CSV_DEFAULTS);
      }
      return out;
    },
  },
};

const entityName = (v: number | undefined) => pick(Object.keys(ENTITIES) as EntityName[], v);
const post = (world: SignageWorld, entity: Entity, terminal: number, name: string, body: Record<string, any>) =>
  entity.post ? entity.post(world, terminal, name, body) : world.send(terminal, 'POST', entity.url, body);
const record = (entity: Entity, model: Model, kind: EntityName, out: Out, data: Record<string, any>) => {
  if (out.status !== entity.created) throw new Error(`決まりH[作成の応答が違う]: ${entity.label} ${out.status} ${JSON.stringify(out.body)}`);
  model[kind].push({ id: out.body[entity.key].id, alive: true, data: structuredClone(data) });
};

const createOp = (world: SignageWorld, kind: EntityName, terminal: number, v: number[]): Op<Model> => {
  const entity = ENTITIES[kind];
  const name = world.name();
  const { body, data } = entity.create(world, name, v);
  return {
    told: `${entity.label}の作成 ${JSON.stringify(data)}`,
    send: () => post(world, entity, terminal, name, body),
    apply: () => entity.created,
    adopt: async (out, model) => record(entity, model, kind, out, data),
  };
};

const updateOp = (world: SignageWorld, model: Model, kind: EntityName, terminal: number, v: number[]): Op<Model> | null => {
  const entity = ENTITIES[kind];
  const row = at(model[kind], v[0]);
  if (!row) return null;
  const { body, data } = entity.patch(v, row);
  return {
    told: `${entity.label}の変更 ${row.data.name} ${JSON.stringify(body)}`,
    send: () => (entity.put ? entity.put(world, terminal, row, body) : world.send(terminal, 'PUT', `${entity.url}/${row.id}`, body)),
    apply: (m) => {
      const target = m[kind].find((r) => r.id === row.id)!;
      if (!target.alive) return 404;
      Object.assign(target.data, data);
      return 200;
    },
  };
};

const removeOp = (world: SignageWorld, model: Model, kind: EntityName, terminal: number, v: number[]): Op<Model> | null => {
  const entity = ENTITIES[kind];
  const row = at(model[kind], v[0]);
  if (!row) return null;
  return {
    told: `${entity.label}の削除 ${row.data.name}`,
    send: () => world.send(terminal, 'DELETE', `${entity.url}/${row.id}`),
    apply: (m) => {
      const target = m[kind].find((r) => r.id === row.id)!;
      if (!target.alive) return 404;
      target.alive = false;
      entity.removed?.(m, row.id);
      return 200;
    },
  };
};

const scheduleFields = (v: number | undefined) => ({
  startTime: pick(['08:00', '12:30'], v), endTime: pick(['17:00', '23:59'], v), dayOfWeek: pick([[1, 2, 3, 4, 5], [0, 6]], v),
});

const createSchedule = (world: SignageWorld, terminal: number, v: number[]): Op<Model> => {
  const targets = targetsOf(world, v[0]);
  const body = { name: world.name(), contentType: 'TOOLS' as const, ...scheduleFields(v[1]), priority: (v[2] ?? 0) % 5, enabled: (v[3] ?? 0) % 4 !== 0, targetClientDeviceIds: targets };
  const known = targets.every((id) => world.devices.some((d) => d.id === id));
  return {
    told: `予定の作成 ${JSON.stringify(body)}`,
    send: () => world.send(terminal, 'POST', '/signage/schedules', body),
    apply: () => (known ? 200 : 400),
    adopt: async (out, model) => {
      if (out.status !== (known ? 200 : 400)) throw new Error(`決まりH[予定の作成の応答が違う]: ${out.status} ${JSON.stringify(out.body)}`);
      if (!known) return;
      const { contentType: _type, targetClientDeviceIds, ...rest } = body;
      model.schedules.push({ ...rest, targets: [...targetClientDeviceIds], id: out.body.schedule.id, alive: true, pdfId: null, displaySeconds: null, startsOn: null, endsOn: null });
    },
  };
};

const kinds: Record<string, Kind<Model, SignageWorld>> = {
  create: { weight: 4, op: (world, _model, terminal, v) => createOp(world, entityName(v[0]), terminal, v.slice(1)) },
  doubleCreate: {
    weight: 1,
    op: (world, _model, _terminal, v) => {
      const kind = entityName(v[0]);
      const entity = ENTITIES[kind];
      const made = [0, 1].map(() => {
        const name = world.name();
        return { name, ...entity.create(world, name, v.slice(1)) };
      });
      let outs: Out[] = [];
      return {
        told: `${entity.label}を2台で同時に作成`,
        send: async () => {
          outs = await Promise.all(made.map((m, i) => post(world, entity, i, m.name, m.body)));
          return outs.find((o) => o.status !== entity.created) ?? outs[0]!;
        },
        apply: () => entity.created,
        adopt: async (_out, model) => made.forEach((m, i) => record(entity, model, kind, outs[i]!, m.data)),
      };
    },
  },
  update: { weight: 6, op: (world, model, terminal, v) => updateOp(world, model, entityName(v[0]), terminal, v.slice(1)) },
  remove: { weight: 2, op: (world, model, terminal, v) => removeOp(world, model, entityName(v[0]), terminal, v.slice(1)) },
  schedule: { weight: 3, op: (world, _model, terminal, v) => createSchedule(world, terminal, v) },
  scheduleUpdate: {
    weight: 4,
    op: (world, model, terminal, v) => {
      const row = at(model.schedules.filter((s) => s.id), v[0]);
      if (!row) return null;
      const pdf = at(model.pdf, v[2]);
      const targets = targetsOf(world, v[2]);
      const body = pick<Record<string, any>>([
        { enabled: false }, { enabled: true }, { priority: (v[3] ?? 0) % 9 }, scheduleFields(v[3]),
        { targetClientDeviceIds: targets }, ...(pdf ? [{ pdfId: pdf.id }, { pdfId: null }] : []),
      ], v[1]);
      const { targetClientDeviceIds, ...data } = body;
      return {
        told: `予定の変更 ${row.name} ${JSON.stringify(body)}`,
        send: () => world.send(terminal, 'PUT', `/signage/schedules/${row.id}`, body),
        apply: (m) => {
          const target = m.schedules.find((s) => s.id === row.id)!;
          if (targetClientDeviceIds?.some((id: string) => !world.devices.some((d) => d.id === id) && !(target.alive && target.targets.includes(id)))) return 400;
          if (!target.alive) return 404;
          if (data.pdfId && !m.pdf.find((p) => p.id === data.pdfId)!.alive) return 400;
          Object.assign(target, data);
          if (targetClientDeviceIds) target.targets = [...targetClientDeviceIds];
          return 200;
        },
      };
    },
  },
  scheduleRemove: {
    weight: 1,
    op: (world, model, terminal, v) => {
      const row = at(model.schedules.filter((s) => s.id), v[0]);
      if (!row) return null;
      return {
        told: `予定の削除 ${row.name}`,
        send: () => world.send(terminal, 'DELETE', `/signage/schedules/${row.id}`),
        apply: (m) => {
          const target = m.schedules.find((s) => s.id === row.id)!;
          if (!target.alive) return 404;
          target.alive = false;
          return 200;
        },
      };
    },
  },
  switch: {
    weight: 3,
    op: (world, model, terminal, v) => {
      const pdf = at(model.pdf, v[1]);
      const contents = pick<Array<Record<string, string>>>([
        [{ type: 'builtin', kind: 'loans' }],
        ...(pdf ? [[{ type: 'pdf', id: pdf.id }], [{ type: 'pdf', id: pdf.id }, { type: 'builtin', kind: 'loans' }]] : [[{ type: 'pdf', id: randomUUID() }]]),
      ], v[0]);
      const selected = pick([[world.signage[0]!.id], [world.signage[1]!.id], world.signage.map((d) => d.id), [world.plain.id]], v[2]);
      const always = (v[3] ?? 0) % 3 !== 0;
      const startsOn = (v[4] ?? 0) % 4 === 0 ? '2027-02-01' : null;
      const displaySeconds: SwitchSeconds = pick([30, 60, 120], v[5]);
      const when = always ? { always: true as const } : { always: false as const, dayOfWeek: [1, 2], startTime: '09:00', endTime: '10:00' };
      const body = { contents, when, startsOn, endsOn: null, displaySeconds, clientDeviceIds: selected };
      return {
        told: `表示の切り替え ${JSON.stringify(body)}`,
        send: () => world.send(terminal, 'POST', '/signage/switcher/replace', body),
        apply: (m) => {
          if (selected.includes(world.plain.id)) return 400;
          const made = contents.map((c) => {
            if (c.type === 'builtin') return { name: '持出一覧', pdfId: null };
            const row = m.pdf.find((p) => p.id === c.id);
            return row?.alive && row.data.enabled ? { name: row.data.name as string, pdfId: row.id } : null;
          });
          if (made.some((x) => !x)) return 400;
          if (always && !startsOn) {
            for (const s of m.schedules) {
              if (!s.alive || !s.enabled || (s.targets.length > 0 && !s.targets.some((id) => selected.includes(id)))) continue;
              const rest = (s.targets.length ? s.targets : world.signage.map((d) => d.id)).filter((id) => !selected.includes(id));
              if (rest.length === 0) s.enabled = false;
              else s.targets = rest;
            }
          }
          made.forEach((content, i) => m.schedules.push({
            ...content!, alive: true, enabled: true, targets: [...selected], priority: made.length - i - 1,
            startTime: always ? '00:00' : '09:00', endTime: always ? '23:59' : '10:00', dayOfWeek: always ? [0, 1, 2, 3, 4, 5, 6] : [1, 2],
            displaySeconds, startsOn, endsOn: null,
          }));
          return 200;
        },
      };
    },
  },
  emergency: {
    weight: 2,
    op: (world, _model, terminal, v) => {
      const body = { message: world.name(), enabled: (v[0] ?? 0) % 3 !== 0 };
      // 本体は「今の表示を無効にする」と「新しい表示を作る」の2回に分かれる。
      const disable = (m: Model) => (m.emergencies.forEach((e) => (e.enabled = false)), 200);
      const add = (m: Model) => (m.emergencies.push({ ...body }), 200);
      return {
        told: `緊急表示 ${JSON.stringify(body)}`,
        send: () => world.send(terminal, 'POST', '/signage/emergency', body),
        apply: (m) => (disable(m), add(m)),
        split: { rule: EMERGENCY_TWICE, phases: [disable, add] },
      };
    },
  },
  preview: {
    weight: 2,
    op: (world, _model, terminal, v) => {
      const id = pick([world.signage[0]!.id, world.signage[1]!.id, null, world.plain.id], v[0]);
      return {
        told: `プレビュー先の選択 ${id}`,
        send: () => world.send(terminal, 'PUT', '/kiosk/signage-preview/selection', { signagePreviewTargetClientDeviceId: id }),
        apply: (m) => {
          if (id === world.plain.id) return 400;
          m.preview = id;
          return 200;
        },
      };
    },
  },
  invalid: {
    weight: 1,
    op: (world, _model, terminal, v) => {
      const [url, body] = pick<[string, Record<string, unknown>]>([
        ['/signage/schedules', { name: 'x', contentType: 'TOOLS', dayOfWeek: [1], startTime: '25:00', endTime: '26:00', priority: 0 }],
        ['/signage/web-captures', { name: world.name(), path: 'https://example.com/' }],
        ['/visualizations', { name: '', dataSourceType: 'opseq', rendererType: 'table', dataSourceConfig: {}, rendererConfig: {} }],
        ['/csv-dashboards', { name: world.name(), columnDefinitions: [columns[0], columns[0]], templateConfig: table(0) }],
      ], v[0]);
      return { told: `不正な登録 ${url}`, send: () => world.send(terminal, 'POST', url, body), apply: () => 400 };
    },
  },
};

// values の先頭は端末、2番目以降が各操作の選択。create / update / remove は次の値で種類を選ぶ。
const PDF = 0;
const CSV = 3;

defineOperationSequences<Model, SignageWorld>({
  title: 'サイネージ・データボードの操作の組み合わせ',
  env: {
    seed: process.env.SIGNAGE_SEQUENCE_SEED, runs: process.env.SIGNAGE_SEQUENCE_RUNS, maxCommands: process.env.SIGNAGE_SEQUENCE_MAX_COMMANDS,
    timeLimit: process.env.SIGNAGE_SEQUENCE_TIME_LIMIT_MS, replay: process.env.SIGNAGE_SEQUENCE_REPLAY,
  },
  open: openWorld as unknown as () => Promise<SignageWorld>,
  kinds,
  conflict: (out) => (out.status === 500 && out.body.message === 'TransactionWriteConflict' ? SWITCH_CONFLICT : null),
  fixed: [
    {
      name: '設定の作成、変更、再送、削除と2度目の削除',
      steps: [
        ['create', [0, PDF, 0, 0]], ['create', [0, 1, 0, 0]], ['create', [0, 2, 0, 0]], ['doubleCreate', [0, PDF, 1, 1]],
        ['update', [0, PDF, 0, 0]], ['update', [1, 1, 0, 2]], ['resend', [0]], ['update', [0, 2, 0, 3]], ['remove', [0, PDF, 1]], ['resend', [0]],
        ['invalid', [0, 0]], ['invalid', [0, 1]], ['invalid', [0, 2]], ['invalid', [0, 3]],
      ],
    },
    {
      name: '予定と緊急表示と切り替えとプレビュー先',
      steps: [
        ['create', [0, PDF, 0, 0]], ['schedule', [0, 0, 0, 1, 1]], ['schedule', [1, 3, 1, 2, 1]], ['scheduleUpdate', [0, 0, 5, 0]],
        ['switch', [0, 1, 0, 0, 1, 1]], ['resend', [0]], ['switch', [1, 2, 0, 2, 0, 0]], ['remove', [0, PDF, 0]], ['scheduleRemove', [0, 1]], ['resend', [0]],
        ['emergency', [0, 1]], ['resend', [0]], ['emergency', [1, 0]], ['preview', [0, 0]], ['preview', [1, 3]], ['preview', [0, 2]],
      ],
    },
    {
      name: '緊急表示を同時に設定すると2件残る',
      // 混み合うと順に処理される回があるので、繰り返して1回は重なるようにする。
      steps: Array.from({ length: 10 }, (): [string, number[]] => ['together', [0, 8, 1, 1, 8, 1, 1, 1, 1, 1]]),
      known: [EMERGENCY_TWICE],
    },
    {
      name: '画面と同じ保存で、無効化と重複除去の設定が失われる',
      steps: [['create', [0, CSV, 1, 1]], ['update', [0, CSV, 0, 1, 0, 0, 1]]],
      known: [CSV_ENABLED, CSV_DEFAULTS],
    },
  ],
});
