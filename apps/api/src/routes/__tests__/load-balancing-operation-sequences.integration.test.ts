/**
 * 負荷調整（/kiosk/production-schedule/load-balancing と管理画面の負荷調整の設定）の操作の組み合わせ点検。
 * キオスク1台と、その拠点を代理で操作する Mac 1台、管理者が、基準能力（1資源ずつ・まとめて）・月ごとの能力・
 * 資源の分類・移管ルール・稼働カレンダー・外注の設定を保存する。毎回の手順のあとに、管理画面の一覧、
 * 2台の外注の設定、負荷調整の画面が返す外注の設定を読み直して、独立した模型と比べる。
 *
 * 画面にない送り方: 重複した項目、負の値、存在しない業者への名指し、対象端末の指定の付け間違い。
 * 未確認: 負荷の計算結果と日別の内訳（生産日程の行に所要時間を持たせていない）、共有（shared）の設定への
 * 切り替わり、CSV の取り込み、画面そのものの入力。
 * 結果の行（OPSEQ_RESULT）は operation-sequence-harness.ts が出す。
 */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import Fastify from 'fastify';

import { countKnown, defineOperationSequences, pick, type Kind, type Op, type Out, type World } from './operation-sequence-harness.js';
import { WORK_CALENDAR_MODES } from '../../services/production-schedule/load-balancing/work-calendar-policy.js';

const STALE_OUTSOURCE = '決まりS[古い画面からの外注の設定の保存が、他の端末の保存を上書きする]';
const SPLIT_REPLACE = '決まりP3[同じ設定の置き換え保存が同時に届くと、混ざるか片方が失敗する]';

const MONTHS = ['2027-01', '2027-02'];
const CODES = ['r1', 'R2', ' r3 '];

type Vendor = {
  id: string; name: string; priority: number; monthlyCapacityMinutes: number | null;
  conditions: Array<{ resourceCds: string[]; partPrefix: string; partName: string; maxMinutes: number | null }>;
};
type Outsource = { mode: string; order: string[]; vendors: Vendor[]; namedTargets: Array<{ kind: string; key: string; vendorId: string }> };
type Rule = { fromClassCode: string; toClassCode: string; priority: number; enabled: boolean; efficiencyRatio: number };
/** 置き換えで保存する表。キーが重複の判定、値が1件分。 */
type Table = Record<string, Record<string, unknown>>;
type Model = { tables: Record<string, Table>; outsource: Outsource; loaded: Outsource[] };
type LoadWorld = World<Model> & {
  kiosk: (terminal: number, method: 'GET' | 'PUT', path: string, payload?: Record<string, unknown>, wrongTarget?: boolean) => Promise<Out>;
  admin: (method: 'PUT', path: string, payload: object) => Promise<Out>;
  siteKey: string;
};
type K = Kind<Model, LoadWorld>;

const code = (value: string) => value.trim().toUpperCase();

/** 管理画面の置き換え保存。本体は、消すことと入れることを行の押さえなしで行う。 */
function replace(
  w: LoadWorld, told: string, path: string, body: object, table: string,
  items: Array<[string, Record<string, unknown>]>, valid: boolean
): Op<Model> {
  let status = 200;
  let before: Table = {};
  const remove = (m: Model) => {
    status = valid && new Set(items.map(([key]) => key)).size === items.length ? 200 : 400;
    if (status === 200) {
      before = m.tables[table]!;
      m.tables[table] = {};
    }
    return status;
  };
  const insert = (m: Model) => {
    if (status !== 200) return status;
    if (items.some(([key]) => key in m.tables[table]!)) {
      // 入れる側が失敗すると、消した行も元に戻る。間に他の端末が入れた行は残る。
      m.tables[table] = { ...before, ...m.tables[table] };
      return 400;
    }
    for (const [key, item] of items) m.tables[table]![key] = item;
    return 200;
  };
  return {
    told,
    send: () => w.admin('PUT', path, { location: w.siteKey, ...body }),
    apply: (m) => {
      remove(m);
      return insert(m);
    },
    split: { rule: SPLIT_REPLACE, phases: [remove, insert] },
  };
}
const dedupeLast = (items: Array<[string, Record<string, unknown>]>) => [...new Map(items)];

/** 値0〜2個の資源を作る。4回に1回は同じ資源を2つ入れる。 */
const chosenCodes = (values: number[]) => {
  const list = CODES.filter((_, i) => ((values[0] ?? 0) >> i) % 2 === 1);
  return (values[1] ?? 0) % 4 === 0 && list.length ? [...list, list[0]!.toUpperCase()] : list;
};

const buildVendor = (values: number[]): Vendor => {
  const n = (values[0] ?? 0) % 3;
  return {
    id: `v${n}`, name: `業者${n}-${(values[1] ?? 0) % 4}`, priority: pick([1, 2, 2, 9999], values[2]),
    monthlyCapacityMinutes: pick([null, 0, 600.5], values[3]),
    conditions: (values[4] ?? 0) % 2 ? [{ resourceCds: ['r1'], partPrefix: 'P', partName: '', maxMinutes: pick([null, 30], values[5]) }] : [],
  };
};
/** 画面が読んでいる設定に、1つだけ変更を加える。 */
const edit = (base: Outsource, values: number[]): Outsource => {
  const next = structuredClone(base);
  const rest = values.slice(1);
  switch ((values[0] ?? 0) % 8) {
    case 0: case 1: {
      const vendor = buildVendor(rest);
      next.vendors = [...next.vendors.filter((v) => v.id !== vendor.id), vendor];
      break;
    }
    case 2:
      next.vendors = next.vendors.slice(1);
      next.namedTargets = next.namedTargets.filter((t) => next.vendors.some((v) => v.id === t.vendorId));
      break;
    case 3:
      next.mode = pick(['process', 'part'], rest[0]);
      next.order = pick([['due', 'minutes', 'vendor'], ['vendor', 'due', 'minutes']], rest[1]);
      break;
    case 4: case 5: {
      const target = { kind: pick(['machine', 'seiban', 'part'], rest[0]), key: `K${(rest[1] ?? 0) % 3}`, vendorId: next.vendors[0]?.id ?? 'なし' };
      next.namedTargets = [...next.namedTargets.filter((t) => t.kind !== target.kind || t.key !== target.key), target];
      break;
    }
    case 6:
      next.vendors = [buildVendor(rest), buildVendor(rest)];
      break;
    default:
      next.vendors = [];
      next.namedTargets = [];
  }
  return next;
};
const validOutsource = (s: Outsource) =>
  new Set(s.vendors.map((v) => v.id)).size === s.vendors.length && s.namedTargets.every((t) => s.vendors.some((v) => v.id === t.vendorId));
const saved = (s: Outsource): Outsource => ({
  ...s,
  vendors: s.vendors
    .map((v) => ({ ...v, conditions: v.conditions.map((c) => ({ ...c, resourceCds: c.resourceCds.map((r) => r.toUpperCase()) })) }))
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id)),
});

const kinds: Record<string, K> = {
  baseOne: { weight: 3, op: (w, _m, t, v) => {
    const resourceCd = pick(CODES, v[0]);
    const minutes = pick([0, 100, 480, -1, 1.5], v[1]);
    const wrongTarget = (v[2] ?? 0) % 8 === 0;
    return {
      told: `基準能力を1資源保存(端末${t} ${resourceCd} ${minutes}${wrongTarget ? ' 対象の指定違い' : ''})`,
      send: () => w.kiosk(t, 'PUT', '/capacity-base', { resourceCd, baseAvailableMinutes: minutes }, wrongTarget),
      apply: (m) => {
        if (minutes < 0 || !Number.isInteger(minutes) || wrongTarget) return 400;
        m.tables.base![code(resourceCd)] = { resourceCd: code(resourceCd), baseAvailableMinutes: minutes };
        return 200;
      },
    };
  } },
  baseAll: { weight: 2, op: (w, _m, _t, v) => {
    const minutes = pick([0, 250, 479.5, -1], v[2]);
    const codes = chosenCodes(v);
    const items = codes.map((resourceCd) => ({ resourceCd, baseAvailableMinutes: minutes }));
    return replace(w, `基準能力をまとめて保存(${codes.join()} ${minutes})`, '/load-balancing/capacity-base', { items }, 'base',
      codes.map((c) => [code(c), { resourceCd: code(c), baseAvailableMinutes: Math.floor(minutes) }]), minutes >= 0 || !codes.length);
  } },
  monthly: { weight: 3, op: (w, _m, _t, v) => {
    const yearMonth = pick(MONTHS, v[2]);
    const minutes = pick([0, 900, 60.9, -1], v[3]);
    const codes = chosenCodes(v);
    const items = codes.map((resourceCd) => ({ resourceCd, availableMinutes: minutes }));
    return replace(w, `月ごとの能力を保存(${yearMonth} ${codes.join()} ${minutes})`, '/load-balancing/monthly-capacity', { yearMonth, items },
      yearMonth, codes.map((c) => [code(c), { resourceCd: code(c), availableMinutes: Math.floor(minutes) }]), minutes >= 0 || !codes.length);
  } },
  classes: { weight: 2, op: (w, _m, _t, v) => {
    const codes = chosenCodes(v);
    const items = codes.map((resourceCd, i) => ({ resourceCd, classCode: pick(['A', ' B '], (v[2] ?? 0) + i) }));
    return replace(w, `資源の分類を保存(${codes.join()})`, '/load-balancing/classes', { items }, 'classes',
      dedupeLast(items.map((x) => [code(x.resourceCd), { resourceCd: code(x.resourceCd), classCode: x.classCode.trim() }])), true);
  } },
  calendars: { weight: 2, op: (w, _m, _t, v) => {
    const codes = chosenCodes(v);
    const items = codes.map((resourceCd, i) => ({ resourceCd, workCalendarMode: pick(WORK_CALENDAR_MODES, (v[2] ?? 0) + i) }));
    return replace(w, `稼働カレンダーを保存(${codes.join()})`, '/load-balancing/work-calendars', { items }, 'calendars',
      dedupeLast(items.map((x) => [code(x.resourceCd), { resourceCd: code(x.resourceCd), workCalendarMode: x.workCalendarMode }])), true);
  } },
  rules: { weight: 2, op: (w, _m, _t, v) => {
    const base: Rule = { fromClassCode: 'A', toClassCode: pick(['B', 'C'], v[1]), priority: pick([1, 2], v[2]), enabled: (v[3] ?? 0) % 2 === 0, efficiencyRatio: pick([1, 0.8], v[4]) };
    const items = pick<Rule[]>([[], [base], [base, { ...base, priority: 3 }], [base, { ...base, fromClassCode: ' A ' }], [{ ...base, efficiencyRatio: 0 }]], v[0]);
    return replace(w, `移管ルールを保存(${items.length}件)`, '/load-balancing/transfer-rules', { items }, 'rules',
      items.map((r) => {
        const item = { ...r, fromClassCode: r.fromClassCode.trim() };
        return [`${item.fromClassCode}|${item.priority}|${item.toClassCode}`, item];
      }),
      items.every((r) => r.efficiencyRatio > 0));
  } },
  outsourceLoad: { weight: 2, op: (w, _m, t) => ({
    told: `外注の設定を開き直す(端末${t})`,
    solo: true,
    send: () => w.kiosk(t, 'GET', '/outsource-settings'),
    apply: (m) => {
      m.loaded[t] = m.outsource;
      return 200;
    },
  }) },
  outsourceSave: { weight: 5, op: (w, model, t, v) => {
    const base = model.loaded[t]!;
    const next = edit(base, v);
    const wrongTarget = (v[7] ?? 0) % 9 === 0;
    return {
      told: `外注の設定を保存(端末${t} 業者${next.vendors.map((x) => x.id).join()}${wrongTarget ? ' 対象の指定違い' : ''})`,
      send: () => w.kiosk(t, 'PUT', '/outsource-settings', next, wrongTarget),
      apply: (m) => {
        // 本体は本文の検査より先に対象端末を確かめる（どちらも400）。
        if (!validOutsource(next) || wrongTarget) return 400;
        const result = saved(next);
        if (!isDeepStrictEqual(m.outsource, base) && !isDeepStrictEqual(m.outsource, result)) countKnown(STALE_OUTSOURCE);
        m.outsource = result;
        m.loaded[t] = result;
        return 200;
      },
    };
  } },
};

/**
 * 今ある R1 の行を DB の側で押さえ、R2 だけと R3 だけの置き換え保存を同時に待たせてから放す。
 * 基準能力が R1 だけの状態が前提。順に処理した結果なら、後の1件だけが残る。
 */
kinds.overlapReplace = { weight: 0, op: (w) => ({
  told: '基準能力の置き換え保存2件を重ねる', once: true, solo: true,
  send: async () => {
    const { prisma: db } = await import('../../lib/prisma.js');
    const sent: Array<Promise<Out>> = [];
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "ProductionScheduleResourceCapacityBase" WHERE "siteKey" = ${w.siteKey} FOR UPDATE`;
      for (const resourceCd of ['R2', 'R3']) {
        sent.push(w.admin('PUT', '/load-balancing/capacity-base', { location: w.siteKey, items: [{ resourceCd, baseAvailableMinutes: 1 }] }));
      }
      for (let i = 0; ; i += 1) {
        const [found] = await db.$queryRaw<Array<{ count: bigint }>>`
          SELECT count(*) AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        if (Number(found!.count) >= 2) break;
        if (i > 100) throw new Error('行の押さえ待ちが起きない');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }, { timeout: 10000 });
    const outs = await Promise.all(sent);
    return outs.find((o) => o.status !== 200) ?? outs[0]!;
  },
  apply: (m) => {
    // 直っていないあいだの結果: 両方が成功し、2件の中身が混ざって残る。
    m.tables.base = Object.fromEntries(['R2', 'R3'].map((resourceCd) => [resourceCd, { resourceCd, baseAvailableMinutes: 1 }]));
    countKnown(SPLIT_REPLACE);
    return 200;
  },
}) };

async function open(): Promise<LoadWorld> {
  process.env.KIOSK_MANUAL_ORDER_DEVICE_SCOPE_V2_ENABLED = 'true';
  const { prisma: db } = await import('../../lib/prisma.js');
  const { registerErrorHandler } = await import('../../plugins/error-handler.js');
  const { registerKioskRoutes } = await import('../kiosk.js');
  const { registerProductionScheduleSettingsRoutes } = await import('../production-schedule-settings.js');
  const { createTestUser } = await import('./helpers.js');
  const app = Fastify();
  registerErrorHandler(app);
  await app.register(registerKioskRoutes, { prefix: '/api' });
  await app.register(async (s) => registerProductionScheduleSettingsRoutes(s), { prefix: '/api' });

  const prefix = `os${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const siteKey = `site-${prefix}`;
  // 端末0はキオスク、端末1は対象のキオスクを指定して代理で操作する Mac。
  const devices = [
    { name: `${siteKey} - kiosk`, apiKey: `${prefix}-kiosk`, canProxyOtherDevices: false },
    { name: `${siteKey} - mac`, apiKey: `${prefix}-mac`, canProxyOtherDevices: true },
  ];
  await db.site.create({ data: { key: siteKey, displayName: siteKey } });
  await db.clientDevice.createMany({ data: devices.map((d) => ({ ...d, location: d.name, siteKey })) });
  const admin = await createTestUser('ADMIN');

  const inject = async (method: 'GET' | 'PUT', url: string, headers: Record<string, string>, payload?: object): Promise<Out> => {
    const res = await app.inject({ method, url: `/api${url}`, headers, ...(payload ? { payload } : {}) });
    return { status: res.statusCode, body: res.json(), headers: res.headers };
  };
  const kiosk: LoadWorld['kiosk'] = (terminal, method, path, payload, wrongTarget = false) => {
    // Mac は対象の指定が必要で、キオスクは指定してはいけない。
    const withTarget = (terminal === 1) !== wrongTarget;
    const target = withTarget ? { targetDeviceScopeKey: devices[0]!.name } : {};
    const query = method === 'GET' && withTarget ? `?${new URLSearchParams(target as Record<string, string>)}` : '';
    return inject(method, `/kiosk/production-schedule/load-balancing${path}${query}`, { 'x-client-key': devices[terminal]!.apiKey },
      method === 'PUT' ? { ...payload, ...target } : undefined);
  };
  const adminGet = async (path: string) => {
    const out = await inject('GET', `/production-schedule-settings/load-balancing/${path}`, { authorization: `Bearer ${admin.token}` });
    if (out.status !== 200) throw new Error(`決まりD[設定が読めない]: ${path} ${out.status}`);
    return out.body.settings.items as unknown[];
  };
  const clear = async () => {
    const where = { siteKey };
    await db.productionScheduleResourceCapacityBase.deleteMany({ where });
    await db.productionScheduleResourceMonthlyCapacity.deleteMany({ where });
    await db.productionScheduleLoadBalanceClass.deleteMany({ where });
    await db.productionScheduleLoadBalanceTransferRule.deleteMany({ where });
    await db.productionScheduleResourceWorkCalendar.deleteMany({ where });
    await db.productionScheduleOutsourceConfig.deleteMany({ where });
  };
  const readOutsource = async (terminal: number) => (await kiosk(terminal, 'GET', '/outsource-settings')).body;

  return {
    siteKey,
    kiosk,
    admin: (method, path, payload) => inject(method, `/production-schedule-settings${path}`, { authorization: `Bearer ${admin.token}` }, payload),
    reset: async () => {
      await clear();
      // 拠点の設定がないときは、共有の設定か既定値が返る。
      const outsource = (await readOutsource(0)) as Outsource;
      return { tables: { base: {}, classes: {}, calendars: {}, rules: {}, [MONTHS[0]!]: {}, [MONTHS[1]!]: {} }, outsource, loaded: [outsource, outsource] };
    },
    read: async () => {
      const [base, first, second, classes, calendars, rules] = await Promise.all([
        adminGet(`capacity-base?location=${siteKey}`),
        ...MONTHS.map((m) => adminGet(`monthly-capacity?location=${siteKey}&yearMonth=${m}`)),
        adminGet(`classes?location=${siteKey}`),
        adminGet(`work-calendars?location=${siteKey}`),
        adminGet(`transfer-rules?location=${siteKey}`),
      ]);
      const workspace = await kiosk(0, 'GET', `/workspace?fromMonth=${MONTHS[0]}&toMonth=${MONTHS[1]}`);
      if (workspace.status !== 200) throw new Error(`決まりD[負荷調整の画面が読めない]: ${workspace.status} ${JSON.stringify(workspace.body)}`);
      return {
        base, first, second, classes, calendars, rules,
        screens: [await readOutsource(0), await readOutsource(1), workspace.body.outsourceSettings],
      };
    },
    expected: (m) => {
      // キーの並びが一覧の並び（資源順、移管ルールは移管元・優先度・移管先の順）。
      const list = (table: string) => Object.keys(m.tables[table]!).sort().map((key) => m.tables[table]![key]);
      return {
        base: list('base'), first: list(MONTHS[0]!), second: list(MONTHS[1]!), classes: list('classes'),
        calendars: list('calendars'), rules: list('rules'), screens: [m.outsource, m.outsource, m.outsource],
      };
    },
    close: async () => {
      await clear();
      await db.clientDevice.deleteMany({ where: { siteKey } });
      await db.site.deleteMany({ where: { key: siteKey } });
      await app.close();
      await db.$disconnect();
    },
  };
}

defineOperationSequences<Model, LoadWorld>({
  title: '負荷調整の操作の組み合わせ',
  env: {
    seed: process.env.LOAD_BALANCING_SEQUENCE_SEED, runs: process.env.LOAD_BALANCING_SEQUENCE_RUNS,
    maxCommands: process.env.LOAD_BALANCING_SEQUENCE_MAX_COMMANDS, timeLimit: process.env.LOAD_BALANCING_SEQUENCE_TIME_LIMIT_MS,
    replay: process.env.LOAD_BALANCING_SEQUENCE_REPLAY,
  },
  kinds,
  open,
  fixed: [
    {
      name: '基準能力と月ごとの能力を保存し、片方の月を消してももう片方が残る',
      steps: [
        ['baseAll', [0, 3, 1, 1]], ['baseOne', [0, 2, 2, 1]], ['resend', [0]], ['monthly', [0, 3, 1, 0, 1]],
        ['monthly', [0, 5, 1, 1, 2]], ['monthly', [0, 0, 1, 0, 0]], ['classes', [0, 7, 1, 0]], ['calendars', [0, 7, 1, 0]],
        ['rules', [0, 2, 0, 0, 0, 1]], ['rules', [0, 3]],
      ],
    },
    {
      name: '外注の設定を代理の端末からも保存し、開き直してから足す',
      steps: [
        ['outsourceSave', [0, 0, 0, 0, 0, 0, 1, 0, 1]], ['outsourceLoad', [1]], ['outsourceSave', [1, 4, 0, 0, 0, 0, 0, 0, 1]],
        ['outsourceSave', [1, 0, 1, 0, 0, 0, 0, 0, 1]], ['resend', [0]],
      ],
    },
    {
      name: '開き直さずに保存すると、他の端末が足した業者が消える',
      steps: [['outsourceSave', [0, 0, 0, 0, 0, 0, 0, 0, 1]], ['outsourceSave', [1, 0, 1, 0, 0, 0, 0, 0, 1]]],
      known: [STALE_OUTSOURCE],
    },
    {
      name: '置き換え保存が2件重なると、両方の中身が混ざる',
      steps: [['baseAll', [0, 1, 1, 1]], ['overlapReplace', [0]]],
      known: [SPLIT_REPLACE],
    },
  ],
});
