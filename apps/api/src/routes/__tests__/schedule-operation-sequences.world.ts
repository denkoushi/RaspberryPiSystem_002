/**
 * 生産スケジュール・納期管理・進捗一覧の操作の組み合わせ点検が共有する、生産日程の行と独立した模型。
 * 2台のキオスク（同じ拠点の別端末）が本物の API と DB を使う。模型は本体の処理を呼ばずに、
 * 画面の操作の意味だけから保存内容を作る。
 */
import { randomUUID } from 'node:crypto';

import Fastify, { type FastifyInstance } from 'fastify';

import { countKnown, pick, type Kind, type Out, type World } from './operation-sequence-harness.js';
import { PROCESSING_TYPES } from '../kiosk/production-schedule/shared.js';

/** 部品の処理を消しても、行の側に残った処理が有効になる。 */
export const REMAINING_PROCESSING = '決まりC[部品の処理を消しても、行に残った古い処理が有効になる]';

/** 行の処理の保存は、部品の処理と行の処理を別々に確定する。 */
export const SPLIT_PROCESSING = '決まりP2[行の処理の保存が2段階で確定し、間の操作で行の一部だけが書き換わる]';

/** 部品の優先順は1件ずつ書き換えるため、保存済みの順位を入れ替えると順位の重複禁止に当たって 400 になる。 */
export const PRIORITY_REORDER = '決まりK[部品の優先順を入れ替えて保存すると 400 になり保存できない]';

/** 処理ごとの納期の保存は、対象の行があるかの確認と行への書き込みの間を他の処理種別の保存と直列にしない。 */
export const DUE_TARGET_RACE = '決まりP4[処理ごとの納期の保存中に処理種別が変わると、成功の返事でも行に納期が付かない]';

const NOTES = ['', 'メモA', ' メモB ', '改行\nあり', 'あ'.repeat(100), 'x'.repeat(101)];
const DATES = ['', '2027-02-01', '2027-03-15', '2027-03-15', '2027-02-30', 'abc'];
const TYPES = ['', '塗装', 'LSLH', 'その他01', '不明'];
const validDate = (d: string) => d === '' || d === '2027-02-01' || d === '2027-03-15';

type Row = { id: string; seiban: number; fhincd: string; resourceCd: string; productNo: string; fkojun: string };
type RowState = { note: string; type: string | null; due: string | null; done: boolean };
export type Model = {
  rows: RowState[];
  partType: Record<string, string>;
  seibanDue: Array<string | null>;
  typeDue: Record<string, string>;
  /** 検索登録製番（全端末で共有）と版、各端末が最後に読んだ版。 */
  shared: string[];
  version: number;
  seen: number[];
  ownHistory: Array<string[] | null>;
  priorities: Record<string, string[]>;
  selection: string[][];
  plan: string[][];
  rank: string[];
  options: Array<Record<string, boolean> | null>;
  excluded: string[] | null;
  mappings: string[];
};

export type ScheduleWorld = World<Model> & {
  prefix: string;
  rows: Row[];
  seibans: string[];
  fhincds: string[];
  resources: string[];
  devices: Array<{ key: string; apiKey: string }>;
  siteKey: string;
  call: (terminal: number, method: 'GET' | 'PUT' | 'POST', path: string, payload?: object, headers?: Record<string, string>) => Promise<Out>;
  admin: (method: 'PUT', path: string, payload: object) => Promise<Out>;
  etags: string[];
  token: string[];
};

const emptyModel = (rowCount: number): Model => ({
  rows: Array.from({ length: rowCount }, () => ({ note: '', type: null, due: null, done: false })),
  partType: {}, seibanDue: [null, null], typeDue: {}, shared: [], version: 0, seen: [0, 0], ownHistory: [null, null],
  priorities: {}, selection: [[], []], plan: [[], []], rank: [], options: [null, null], excluded: null, mappings: [],
});

export async function openScheduleWorld(read: (world: ScheduleWorld, model: Model) => Promise<unknown>, expected: (world: ScheduleWorld, model: Model) => unknown) {
  process.env.KIOSK_MANUAL_ORDER_DEVICE_SCOPE_V2_ENABLED = 'true';
  const { prisma: db } = await import('../../lib/prisma.js');
  const { registerErrorHandler } = await import('../../plugins/error-handler.js');
  const { registerKioskRoutes } = await import('../kiosk.js');
  const { registerProductionScheduleSettingsRoutes } = await import('../production-schedule-settings.js');
  const { PRODUCTION_SCHEDULE_DASHBOARD_ID: csvDashboardId } = await import('../../services/production-schedule/constants.js');
  const { configureTestDueManagementAccessPassword } = await import('../../test/due-management-access-password.js');
  const { createTestUser } = await import('./helpers.js');

  const app: FastifyInstance = Fastify();
  registerErrorHandler(app);
  await app.register(registerKioskRoutes, { prefix: '/api' });
  await app.register(async (s) => registerProductionScheduleSettingsRoutes(s), { prefix: '/api' });

  const prefix = `os${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const siteKey = `site-${prefix}`;
  const seibans = [`${prefix}A`, `${prefix}B`];
  const fhincds = [`${prefix}-P1`, `${prefix}-P2`, `${prefix}-P3`];
  const resources = [`${prefix}-R1`, `${prefix}-R2`];
  const devices = [0, 1].map((i) => ({ key: `${siteKey} - kiosk${i}`, apiKey: `${prefix}-key-${i}` }));
  // [製番, 部品, 工程]。P1 は両方の製番にある（部品の処理は製番をまたいで共有する）。
  const rows: Row[] = ([[0, 0, 0], [0, 0, 1], [0, 1, 0], [1, 0, 0], [1, 2, 1]] as const).map(([seiban, part, process]) => ({
    id: randomUUID(), seiban, fhincd: fhincds[part]!, resourceCd: resources[process]!,
    productNo: String(40000000 + seiban * 10 + part), fkojun: String((process + 1) * 10),
  }));
  const ids = rows.map((r) => r.id);

  await db.site.create({ data: { key: siteKey, displayName: siteKey } });
  await db.clientDevice.createMany({ data: devices.map((d) => ({ name: d.key, location: d.key, apiKey: d.apiKey, siteKey })) });
  await db.csvDashboard.upsert({
    where: { id: csvDashboardId },
    create: { id: csvDashboardId, name: 'schedule-opseq', columnDefinitions: [], templateConfig: {} },
    update: {},
  });
  await db.csvDashboardRow.createMany({ data: rows.map((r) => ({
    id: r.id, csvDashboardId, occurredAt: new Date('2027-01-01'), dataHash: r.id,
    rowData: { ProductNo: r.productNo, FSEIBAN: seibans[r.seiban]!, FHINCD: r.fhincd, FHINMEI: '品', FSIGENCD: r.resourceCd, FKOJUN: r.fkojun, progress: '' },
  })) });
  await db.productionScheduleFkojunstMailStatus.createMany({ data: rows.map((r) => ({
    csvDashboardId, csvDashboardRowId: r.id, sourceCsvDashboardId: prefix, fkojun: r.fkojun, fkoteicd: r.resourceCd,
    fsezono: r.productNo, statusCode: 'S', sourceUpdatedAt: new Date(),
  })) });
  const sharedWhere = { csvDashboardId, location: 'shared' };
  const savedShared = await db.kioskProductionScheduleSearchState.findMany({ where: sharedWhere });
  // 切削から除く資源の保存は、共有の行にも書く。
  const savedCategories = await db.productionScheduleResourceCategoryConfig.findMany({ where: sharedWhere });
  await configureTestDueManagementAccessPassword('2520');
  const admin = await createTestUser('ADMIN');

  const inject = async (method: 'GET' | 'PUT' | 'POST', url: string, headers: Record<string, string>, payload?: object): Promise<Out> => {
    const res = await app.inject({ method, url: `/api${url}`, headers, ...(payload ? { payload } : {}) });
    return { status: res.statusCode, body: res.json(), headers: res.headers };
  };

  const clear = async () => {
    const rowWhere = { csvDashboardRowId: { in: ids } };
    const locations = [...devices.map((d) => d.key), siteKey];
    await db.productionScheduleRowNote.deleteMany({ where: rowWhere });
    await db.productionScheduleProgress.deleteMany({ where: rowWhere });
    await db.productionScheduleOrderAssignment.deleteMany({ where: rowWhere });
    await db.productionScheduleDueDateAuditLog.deleteMany({ where: { location: { in: locations } } });
    await db.productionSchedulePartProcessingType.deleteMany({ where: { fhincd: { in: fhincds } } });
    await db.productionScheduleSeibanDueDate.deleteMany({ where: { fseiban: { in: seibans } } });
    await db.productionScheduleSeibanProcessingDueDate.deleteMany({ where: { fseiban: { in: seibans } } });
    await db.kioskProductionScheduleSearchState.deleteMany({ where: { csvDashboardId, location: { in: ['shared', ...locations] } } });
    await db.productionSchedulePartPriority.deleteMany({ where: { location: { in: locations } } });
    await db.productionScheduleTriageSelection.deleteMany({ where: { location: { in: locations } } });
    await db.productionScheduleDailyPlan.deleteMany({ where: { location: { in: locations } } });
    await db.productionScheduleGlobalRank.deleteMany({ where: { location: { in: locations } } });
    await db.productionScheduleGlobalRowRank.deleteMany({ where: { location: { in: locations } } });
    await db.productionScheduleProcessingTypeOption.deleteMany({ where: { location: { in: locations } } });
    await db.productionScheduleResourceCategoryConfig.deleteMany({ where: { location: { in: [...locations, 'shared'] } } });
    await db.productionScheduleResourceCodeMapping.deleteMany({ where: { location: { in: locations } } });
  };

  const world: ScheduleWorld = {
    prefix, rows, seibans, fhincds, resources, devices, siteKey, etags: [], token: [],
    call: (terminal, method, path, payload, headers = {}) =>
      inject(method, `/kiosk/production-schedule${path}`, { 'x-client-key': devices[terminal]!.apiKey, ...headers }, payload),
    admin: (method, path, payload) => inject(method, `/production-schedule-settings${path}`, admin.token ? { authorization: `Bearer ${admin.token}` } : {}, payload),
    reset: async () => {
      await clear();
      await db.kioskProductionScheduleSearchState.create({ data: { ...sharedWhere, state: { history: [] } } });
      for (const t of [0, 1]) world.etags[t] = String((await world.call(t, 'GET', '/search-state')).headers.etag);
      return emptyModel(rows.length);
    },
    read: (model) => read(world, model),
    expected: (model) => expected(world, model),
    close: async () => {
      await clear();
      await db.kioskProductionScheduleSearchState.createMany({ data: savedShared.map((s) => ({ ...s, state: s.state ?? {} })) });
      await db.productionScheduleResourceCategoryConfig.createMany({ data: savedCategories });
      await db.csvDashboardRow.deleteMany({ where: { id: { in: ids } } });
      await db.clientDevice.deleteMany({ where: { siteKey } });
      await db.site.deleteMany({ where: { key: siteKey } });
      await app.close();
      await db.$disconnect();
    },
  };

  for (const t of [0, 1]) {
    const verified = await world.call(t, 'POST', '/due-management/verify-access-password', { password: '2520' });
    if (!verified.body.token) throw new Error(`納期管理の確認済みの印が取れない ${verified.status}`);
    world.token[t] = verified.body.token;
  }
  return world;
}

/** 保存された内容を DB から読み直す。 */
export async function readSaved(world: ScheduleWorld) {
  const { prisma: db } = await import('../../lib/prisma.js');
  const ids = world.rows.map((r) => r.id);
  const locations = world.devices.map((d) => d.key);
  const notes = await db.productionScheduleRowNote.findMany({ where: { csvDashboardRowId: { in: ids } } });
  const progress = await db.productionScheduleProgress.findMany({ where: { csvDashboardRowId: { in: ids } } });
  const parts = await db.productionSchedulePartProcessingType.findMany({ where: { fhincd: { in: world.fhincds } } });
  const seibanDue = await db.productionScheduleSeibanDueDate.findMany({ where: { fseiban: { in: world.seibans } } });
  const typeDue = await db.productionScheduleSeibanProcessingDueDate.findMany({ where: { fseiban: { in: world.seibans } } });
  const states = await db.kioskProductionScheduleSearchState.findMany({ where: { location: { in: ['shared', ...locations] } } });
  const priorities = await db.productionSchedulePartPriority.findMany({ where: { location: { in: locations } }, orderBy: { priorityRank: 'asc' } });
  const selection = await db.productionScheduleTriageSelection.findMany({ where: { location: { in: locations } } });
  const plans = await db.productionScheduleDailyPlan.findMany({ where: { location: { in: locations } }, include: { items: { orderBy: { priorityOrder: 'asc' } } } });
  const rank = await db.productionScheduleGlobalRank.findMany({ where: { location: world.siteKey }, orderBy: { priorityOrder: 'asc' } });
  const options = await db.productionScheduleProcessingTypeOption.findMany({ where: { location: { in: locations } } });
  const categories = await db.productionScheduleResourceCategoryConfig.findMany({ where: { location: { in: [...locations, world.siteKey] } } });
  const mappings = await db.productionScheduleResourceCodeMapping.findMany({ where: { location: { in: locations } } });
  const day = (date: Date | null | undefined) => date?.toISOString().slice(0, 10) ?? null;
  const history = (location: string) => (states.find((s) => s.location === location)?.state as { history?: string[] } | undefined)?.history ?? null;
  const grouped = new Map<string, string[]>();
  for (const p of priorities) {
    const key = `${locations.indexOf(p.location)}|${world.seibans.indexOf(p.fseiban)}`;
    grouped.set(key, [...(grouped.get(key) ?? []), p.fhincd]);
  }
  return {
    rows: world.rows.map((r) => {
      const note = notes.find((n) => n.csvDashboardRowId === r.id);
      return {
        note: note?.note ?? '', type: note?.processingType ?? null, due: day(note?.dueDate),
        done: progress.find((p) => p.csvDashboardRowId === r.id)?.isCompleted ?? false,
      };
    }),
    partType: Object.fromEntries(parts.map((p) => [p.fhincd, p.processingType])),
    seibanDue: world.seibans.map((s) => day(seibanDue.find((d) => d.fseiban === s)?.dueDate)),
    typeDue: Object.fromEntries(typeDue.map((d) => [`${world.seibans.indexOf(d.fseiban)}|${d.processingType}`, day(d.dueDate)])),
    shared: history('shared'),
    ownHistory: locations.map(history),
    priorities: Object.fromEntries(grouped),
    selection: locations.map((l) => selection.filter((s) => s.location === l).map((s) => s.fseiban).sort()),
    plan: locations.map((l) => plans.find((p) => p.location === l)?.items.map((i) => i.fseiban) ?? []),
    rank: rank.map((r) => r.fseiban),
    options: locations.map((l) => {
      const own = options.filter((o) => o.location === l);
      return own.length ? Object.fromEntries(own.map((o) => [o.code, o.enabled])) : null;
    }),
    excluded: categories[0] ? [...categories[0].cuttingExcludedResourceCds].sort() : null,
    mappings: mappings.map((m) => `${locations.indexOf(m.location)}:${m.fromResourceCd}>${m.toResourceCd}`).sort(),
  };
}

export const expectedSaved = (_world: ScheduleWorld, m: Model) => ({
  rows: m.rows, partType: m.partType, seibanDue: m.seibanDue, typeDue: m.typeDue, shared: m.shared, ownHistory: m.ownHistory,
  priorities: Object.fromEntries(Object.entries(m.priorities).filter(([, v]) => v.length)),
  selection: m.selection.map((s) => [...s].sort()), plan: m.plan, rank: m.rank, options: m.options, excluded: m.excluded,
  mappings: [...m.mappings].sort(),
});

/** 画面が表示と絞り込みに使う処理: 部品の処理があればそれ、なければ行の処理。 */
export const effectiveType = (world: ScheduleWorld, m: Model, row: number) => m.partType[world.rows[row]!.fhincd] ?? m.rows[row]!.type;

const unique = (list: string[]) => [...new Set(list)];
const rowIndexes = (world: ScheduleWorld, filter: (r: Row) => boolean) => world.rows.flatMap((r, i) => (filter(r) ? [i] : []));

type K = Kind<Model, ScheduleWorld>;
/** 行の指定。最後の1つは存在しない行。 */
const rowTarget = (world: ScheduleWorld, value: number | undefined) => {
  const index = (value ?? 0) % (world.rows.length + 1);
  return { index, id: world.rows[index]?.id ?? '00000000-0000-4000-8000-000000000000', exists: index < world.rows.length };
};

const setPartType = (world: ScheduleWorld, m: Model, fhincd: string, type: string) => {
  if (type) m.partType[fhincd] = type;
  else delete m.partType[fhincd];
};
const countRemaining = (world: ScheduleWorld, m: Model, fhincd: string, type: string) => {
  if (!type && rowIndexes(world, (r) => r.fhincd === fhincd).some((i) => m.rows[i]!.type)) countKnown(REMAINING_PROCESSING);
};
/** 新しい順に残る部品の順位は残したまま先頭から書き換え、他の部品がまだ持つ順位を書くと全体が失敗する。 */
const priorityCollides = (saved: string[], next: string[]) => {
  const ranks = new Map(saved.flatMap((p, i) => (next.includes(p) ? [[p, i + 1] as const] : [])));
  return next.some((p, i) => {
    if ([...ranks].some(([other, rank]) => other !== p && rank === i + 1)) return true;
    ranks.set(p, i + 1);
    return false;
  });
};
const typeAllowed = (m: Model, t: number, type: string) => type === '' || (m.options[t]?.[type] ?? (PROCESSING_TYPES as readonly string[]).includes(type));

export const kinds: Record<string, K> = {
  note: { weight: 3, op: (w, _m, t, v) => {
    const row = rowTarget(w, v[0]);
    const note = pick(NOTES, v[1]);
    return { told: `備考(端末${t} 行${row.index} ${JSON.stringify(note.slice(0, 8))})`,
      send: () => w.call(t, 'PUT', `/${row.id}/note`, { note }),
      apply: (m) => {
        if (note.length > 100) return 400;
        if (!row.exists) return 404;
        m.rows[row.index]!.note = note.replace(/\r?\n/g, '').trim();
        return 200;
      } };
  } },
  rowDue: { weight: 3, op: (w, _m, t, v) => {
    const row = rowTarget(w, v[0]);
    const dueDate = pick(DATES, v[1]);
    return { told: `行の納期(端末${t} 行${row.index} ${dueDate})`,
      send: () => w.call(t, 'PUT', `/${row.id}/due-date`, { dueDate }),
      apply: (m) => {
        if (!row.exists) return 404;
        if (!validDate(dueDate)) return 400;
        m.rows[row.index]!.due = dueDate || null;
        return 200;
      } };
  } },
  rowType: { weight: 3, op: (w, _m, t, v) => {
    const row = rowTarget(w, v[0]);
    const processingType = pick(TYPES, v[1]);
    let status = 200;
    const part = (m: Model) => {
      status = !row.exists ? 404 : typeAllowed(m, t, processingType) ? 200 : 400;
      if (status === 200) setPartType(w, m, w.rows[row.index]!.fhincd, processingType);
      return status;
    };
    const note = (m: Model) => {
      if (status === 200) {
        m.rows[row.index]!.type = processingType || null;
        countRemaining(w, m, w.rows[row.index]!.fhincd, processingType);
      }
      return status;
    };
    return { told: `行の処理(端末${t} 行${row.index} ${processingType})`,
      send: () => w.call(t, 'PUT', `/${row.id}/processing`, { processingType }),
      apply: (m) => {
        part(m);
        return note(m);
      },
      split: { rule: SPLIT_PROCESSING, phases: [part, note] } };
  } },
  completion: { weight: 3, op: (w, _m, t, v) => {
    const row = rowTarget(w, v[0]);
    const intent = pick(['complete', 'incomplete'] as const, v[1]);
    return { told: `完了の指定(端末${t} 行${row.index} ${intent})`,
      send: () => w.call(t, 'PUT', `/${row.id}/completion`, { intent }),
      apply: (m) => {
        if (!row.exists) return 404;
        m.rows[row.index]!.done = intent === 'complete';
        return 200;
      } };
  } },
  toggle: { weight: 2, op: (w, _m, t, v) => {
    const row = rowTarget(w, v[0]);
    return { told: `完了の切り替え(端末${t} 行${row.index})`, once: true,
      send: () => w.call(t, 'PUT', `/${row.id}/complete`),
      apply: (m) => {
        if (!row.exists) return 404;
        m.rows[row.index]!.done = !m.rows[row.index]!.done;
        return 200;
      } };
  } },
  searchReload: { weight: 2, op: (w, _m, t) => ({
    told: `登録製番の読み直し(端末${t})`,
    // 同時に送ると、保存の前後どちらを読んだかが模型から分からない。
    solo: true,
    send: async () => {
      const out = await w.call(t, 'GET', '/search-state');
      w.etags[t] = String(out.headers.etag);
      return out;
    },
    apply: (m) => {
      m.seen[t] = m.version;
      return 200;
    },
  }) },
  searchSave: { weight: 4, op: (w, _m, t, v) => {
    const [a, b] = w.seibans as [string, string];
    const history = pick([[], [a], [b], [a, b], [b, a], [a, a, ` ${b} `]], v[0]);
    const etag = w.etags[t]!;
    return { told: `登録製番の保存(端末${t} ${history.length}件)`,
      send: async () => {
        const out = await w.call(t, 'PUT', '/search-state', { state: { history } }, { 'if-match': etag });
        if (out.status === 200) w.etags[t] = String(out.headers.etag);
        return out;
      },
      // 版が古い保存は断り、内容を変えない。同じ要求の再送も古い版になる。
      apply: (() => {
        let sentVersion: number | undefined;
        return (m: Model) => {
          sentVersion ??= m.seen[t]!;
          if (sentVersion !== m.version) return 409;
          m.shared = unique(history.map((s) => s.trim()).filter(Boolean));
          m.version += 1;
          m.seen[t] = m.version;
          return 200;
        };
      })() };
  } },
  searchHistory: { weight: 1, op: (w, _m, t, v) => {
    const history = pick([[], [w.seibans[0]!], [w.seibans[1]!, w.seibans[0]!]], v[0]);
    return { told: `端末ごとの検索履歴(端末${t})`,
      send: () => w.call(t, 'PUT', '/search-history', { history }),
      apply: (m) => {
        m.ownHistory[t] = history;
        return 200;
      } };
  } },
  typeOptions: { weight: 1, op: (w, _m, t, v) => {
    const enabled = Object.fromEntries(PROCESSING_TYPES.map((code, i) => [code, ((v[0] ?? 0) >> i) % 2 === 0]));
    const options = PROCESSING_TYPES.map((code, i) => ({ code, label: code, priority: i + 1, enabled: enabled[code]! }));
    return { told: `処理の選択肢の設定(端末${t}の場所)`,
      send: () => w.admin('PUT', '/processing-type-options', { location: w.devices[t]!.key, options }),
      apply: (m) => {
        m.options[t] = enabled;
        return 200;
      } };
  } },
  resourceCategories: { weight: 1, op: (w, _m, _t, v) => {
    const list = pick([[w.resources[0]!], [w.resources[1]!], [w.resources[0]!, w.resources[1]!], ['10']], v[0]).map((cd) => cd.toUpperCase());
    return { told: `切削から除く資源の設定(${list.length}件)`,
      send: () => w.admin('PUT', '/resource-categories', { location: w.siteKey, cuttingExcludedResourceCds: list }),
      apply: (m) => {
        m.excluded = [...list].sort();
        return 200;
      } };
  } },
  codeMappings: { weight: 1, op: (w, _m, t, v) => {
    const targets = pick([[], ['B'], ['B', 'C'], ['C', 'B', 'B']], v[0]);
    return { told: `資源コードの対応の設定(端末${t}の場所 ${targets.join()})`,
      send: () => w.admin('PUT', '/resource-code-mappings', {
        location: w.devices[t]!.key, mappings: targets.map((to, i) => ({ fromResourceCd: 'A', toResourceCd: to, priority: i + 1, enabled: true })),
      }),
      apply: (m) => {
        m.mappings = [...m.mappings.filter((x) => !x.startsWith(`${t}:`)), ...unique(targets).map((to) => `${t}:A>${to}`)];
        return 200;
      } };
  } },

  seibanDue: { weight: 3, op: (w, _m, t, v) => {
    const s = (v[0] ?? 0) % 2;
    const dueDate = pick(DATES, v[1]);
    return { told: `製番の納期(端末${t} 製番${s} ${dueDate})`,
      send: () => w.call(t, 'PUT', `/due-management/seiban/${w.seibans[s]}/due-date`, { dueDate }),
      apply: (m) => {
        if (!validDate(dueDate)) return 400;
        m.seibanDue[s] = dueDate || null;
        if (!dueDate) for (const key of Object.keys(m.typeDue)) if (key.startsWith(`${s}|`)) delete m.typeDue[key];
        for (const i of rowIndexes(w, (r) => r.seiban === s)) {
          const type = effectiveType(w, m, i);
          if (!type || !m.typeDue[`${s}|${type}`]) m.rows[i]!.due = dueDate || null;
        }
        return 200;
      } };
  } },
  typeDue: { weight: 3, op: (w, model, t, v) => {
    const s = (v[0] ?? 0) % 2;
    // 当たりやすいように、今ある処理を優先して選ぶ。
    const present = unique(rowIndexes(w, (r) => r.seiban === s).flatMap((i) => effectiveType(w, model, i) ?? []));
    const type = present.length && (v[2] ?? 0) % 4 ? pick(present, v[3]) : pick(['塗装', 'LSLH'], v[3]);
    const dueDate = pick(DATES, v[1]);
    let status = 200;
    const targetsOf = (m: Model) => rowIndexes(w, (r) => r.seiban === s).filter((i) => effectiveType(w, m, i) === type);
    const check = (m: Model) => {
      status = !validDate(dueDate) ? 400 : targetsOf(m).length ? 200 : 404;
      return status;
    };
    const write = (m: Model) => {
      if (status !== 200) return status;
      if (dueDate) m.typeDue[`${s}|${type}`] = dueDate;
      else delete m.typeDue[`${s}|${type}`];
      for (const i of targetsOf(m)) m.rows[i]!.due = dueDate || m.seibanDue[s] || null;
      return status;
    };
    return { told: `処理ごとの納期(端末${t} 製番${s} ${type} ${dueDate})`,
      send: () => w.call(t, 'PUT', `/due-management/seiban/${w.seibans[s]}/processing/${encodeURIComponent(type)}/due-date`, { dueDate }),
      apply: (m) => {
        check(m);
        return write(m);
      },
      split: { rule: DUE_TARGET_RACE, phases: [check, write] } };
  } },
  partType: { weight: 3, op: (w, _m, t, v) => {
    const s = (v[0] ?? 0) % 2;
    const fhincd = pick(w.fhincds, v[1]);
    const processingType = pick(TYPES, v[2]);
    return { told: `部品の処理(端末${t} 製番${s} ${fhincd.slice(-2)} ${processingType})`,
      send: () => w.call(t, 'PUT', `/due-management/seiban/${w.seibans[s]}/parts/${fhincd}/processing`, { processingType }, { 'x-due-management-token': w.token[t]! }),
      apply: (m) => {
        if (!w.rows.some((r) => r.seiban === s && r.fhincd === fhincd)) return 404;
        if (!typeAllowed(m, t, processingType)) return 400;
        setPartType(w, m, fhincd, processingType);
        countRemaining(w, m, fhincd, processingType);
        return 200;
      } };
  } },
  partNote: { weight: 2, op: (w, _m, t, v) => {
    const s = (v[0] ?? 0) % 2;
    const fhincd = pick(w.fhincds, v[1]);
    const note = pick(NOTES.slice(0, 5), v[2]);
    return { told: `部品の備考(端末${t} 製番${s} ${fhincd.slice(-2)})`,
      send: () => w.call(t, 'PUT', `/due-management/seiban/${w.seibans[s]}/parts/${fhincd}/note`, { note }, { 'x-due-management-token': w.token[t]! }),
      apply: (m) => {
        const targets = rowIndexes(w, (r) => r.seiban === s && r.fhincd === fhincd);
        if (!targets.length) return 404;
        for (const i of targets) m.rows[i]!.note = note.replace(/\r?\n/g, '').trim();
        return 200;
      } };
  } },
  priorities: { weight: 2, op: (w, _m, t, v) => {
    const s = (v[0] ?? 0) % 2;
    const [p1, p2, p3] = w.fhincds as [string, string, string];
    const orderedFhincds = pick([[], [p1], [p2, p1], [p1, p2], [p3, p1], [p1, p1]], v[1]);
    return { told: `部品の優先順(端末${t} 製番${s} ${orderedFhincds.map((p) => p.slice(-2)).join()})`,
      send: () => w.call(t, 'PUT', `/due-management/seiban/${w.seibans[s]}/part-priorities`, { orderedFhincds }, { 'x-due-management-token': w.token[t]! }),
      apply: (m) => {
        if (orderedFhincds.some((p) => !w.rows.some((r) => r.seiban === s && r.fhincd === p))) return 400;
        const next = unique(orderedFhincds);
        if (priorityCollides(m.priorities[`${t}|${s}`] ?? [], next)) {
          countKnown(PRIORITY_REORDER);
          return 400;
        }
        m.priorities[`${t}|${s}`] = next;
        return 200;
      } };
  } },
  triage: { weight: 2, op: (w, _m, t, v) => {
    const [a, b] = w.seibans as [string, string];
    const selectedFseibans = pick([[], [a], [b], [a, b], [b, b]], v[0]);
    // 5回に1回は確認済みの印を付けずに送る。
    const signed = (v[1] ?? 0) % 5 !== 0;
    return { told: `本日の対象の選択(端末${t} ${selectedFseibans.length}件${signed ? '' : ' 印なし'})`,
      send: () => w.call(t, 'PUT', '/due-management/triage/selection', { selectedFseibans }, signed ? { 'x-due-management-token': w.token[t]! } : {}),
      apply: (m) => {
        if (!signed) return 403;
        m.selection[t] = unique(selectedFseibans);
        return 200;
      } };
  } },
  dailyPlan: { weight: 2, op: (w, _m, t, v) => {
    const [a, b] = w.seibans as [string, string];
    const orderedFseibans = pick([[], [a], [b], [a, b], [b, a], [a, a]], v[0]);
    return { told: `本日の計画順(端末${t} ${orderedFseibans.length}件)`,
      send: () => w.call(t, 'PUT', '/due-management/daily-plan', { orderedFseibans }, { 'x-due-management-token': w.token[t]! }),
      apply: (m) => {
        const next = unique(orderedFseibans);
        m.plan[t] = next;
        m.rank = [...next, ...m.rank.filter((f) => !next.includes(f))];
        return 200;
      } };
  } },
  globalRank: { weight: 2, op: (w, _m, t, v) => {
    const [a, b] = w.seibans as [string, string];
    const orderedFseibans = pick([[], [a], [b, a], [a, b], [b, b, a]], v[0]);
    return { told: `全体の順位(端末${t} ${orderedFseibans.length}件)`,
      send: () => w.call(t, 'PUT', '/due-management/global-rank', { orderedFseibans }, { 'x-due-management-token': w.token[t]! }),
      apply: (m) => {
        m.rank = unique(orderedFseibans);
        return 200;
      } };
  } },
  autoRank: { weight: 1, op: (w, _m, t) => ({
    told: `全体の順位の自動作成(端末${t})`,
    once: true,
    send: () => w.call(t, 'PUT', '/due-management/global-rank/auto-generate', {}, { 'x-due-management-token': w.token[t]! }),
    apply: () => 200,
    // 並びは本体の採点で決まる。応答が成功し、同じ製番が2つ入らないことだけを確かめて写す。
    adopt: async (out, m) => {
      if (out.status !== 200) throw new Error(`決まりH[応答が想定と違う]: 自動作成 ${out.status} ${JSON.stringify(out.body)}`);
      const saved = (await readSaved(w)).rank;
      if (new Set(saved).size !== saved.length) throw new Error(`決まりD[順位に同じ製番が2つ]: ${saved.join()}`);
      m.rank = saved;
    },
  }) },
};

/** DB の中でロック待ちの数が count になるまで待つ。 */
const waitForLocks = async (count: number) => {
  const { prisma: db } = await import('../../lib/prisma.js');
  for (let i = 0; i < 100; i += 1) {
    const [found] = await db.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*) AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (Number(found!.count) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('行の押さえ待ちが起きない');
};

/**
 * 行1の備考の行を DB の側で押さえ、行の処理の解除を部品側の確定後で止めてから、処理ごとの納期を送る。
 * 行0・1（同じ部品、行1にも処理あり）が前提。順に処理した結果なら、両方の行に納期が入るか、404になる。
 */
kinds.splitProcessing = { weight: 0, op: (w) => ({
  told: '行の処理の解除の途中に処理ごとの納期を送る', once: true, solo: true,
  send: async () => {
    const { prisma: db } = await import('../../lib/prisma.js');
    const sent: Array<Promise<Out>> = [];
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "ProductionScheduleRowNote" WHERE "csvDashboardRowId" = ${w.rows[1]!.id} FOR UPDATE`;
      sent.push(w.call(0, 'PUT', `/${w.rows[1]!.id}/processing`, { processingType: '' }));
      await waitForLocks(1);
      sent.push(w.call(1, 'PUT', `/due-management/seiban/${w.seibans[0]}/processing/${encodeURIComponent('塗装')}/due-date`, { dueDate: '2027-02-01' }));
      await waitForLocks(2);
    }, { timeout: 10000 });
    const outs = await Promise.all(sent);
    return outs.find((o) => o.status !== 200) ?? outs[1]!;
  },
  apply: (m) => {
    // 直っていないあいだの結果: 行1だけに納期が入り、行0には入らないまま、行1の処理は消える。
    delete m.partType[w.fhincds[0]!];
    m.typeDue['0|塗装'] = '2027-02-01';
    m.rows[1] = { ...m.rows[1]!, type: null, due: '2027-02-01' };
    countKnown(SPLIT_PROCESSING);
    return 200;
  },
}) };

/**
 * 処理ごとの納期の記録を DB の側で押さえ、対象の行の確認後で保存を止めてから、行の処理を解除する。
 * 行0の処理が塗装で、製番0の塗装の納期が 2027-02-01 で保存済みなのが前提。順に処理した結果なら、行の納期が変わるか、404になる。
 */
kinds.splitDueDate = { weight: 0, op: (w) => ({
  told: '処理ごとの納期の保存の途中に行の処理を解除する', once: true, solo: true,
  send: async () => {
    const { prisma: db } = await import('../../lib/prisma.js');
    const sent: Array<Promise<Out>> = [];
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "ProductionScheduleSeibanProcessingDueDate" WHERE "fseiban" = ${w.seibans[0]} FOR UPDATE`;
      sent.push(w.call(1, 'PUT', `/due-management/seiban/${w.seibans[0]}/processing/${encodeURIComponent('塗装')}/due-date`, { dueDate: '2027-03-15' }));
      await waitForLocks(1);
      await w.call(0, 'PUT', `/${w.rows[0]!.id}/processing`, { processingType: '' });
    }, { timeout: 10000 });
    return sent[0]!;
  },
  apply: (m) => {
    // 直っていないあいだの結果: 記録だけが新しい納期になり、どの行の納期も変わらないまま成功が返る。
    delete m.partType[w.fhincds[0]!];
    m.rows[0] = { ...m.rows[0]!, type: null };
    m.typeDue['0|塗装'] = '2027-03-15';
    countKnown(DUE_TARGET_RACE);
    return 200;
  },
}) };

export const selectKinds = (names: string[]): Record<string, K> => Object.fromEntries(names.map((name) => [name, kinds[name]!]));
