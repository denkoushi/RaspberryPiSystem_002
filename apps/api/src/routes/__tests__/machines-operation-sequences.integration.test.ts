/**
 * 加工機（/admin/tools/machines）と未点検加工機（/admin/tools/machines-uninspected）の、操作の組み合わせ点検。
 * 2人の利用者（管理者と責任者）が、それぞれ前に読んだ一覧・入力欄・タグの追加欄を持ち、
 * 画面で押せる操作だけをランダムに並べて本物の API と DB へ送り、独立した模型と照らす。
 *
 * 画面にない送り方: なし。端末の状態は画面（MachinesPage / MachinesUninspectedPage）をまねた物で、画面そのものは
 * 動かさない。必須欄が空のままの登録はブラウザが止めるので送らない。NFC の読み取りは UID の入力として扱う。
 * 未確認: CSV からの加工機の取り込み、工場（三島・仙台）の表示、在庫の払い出し履歴がある加工機の削除、
 * 閲覧だけの権限、同時（並行）の送信、一覧の並び順、点検結果 CSV の取り込みそのもの（行は準備で作る）。
 */
import { randomUUID } from 'node:crypto';

import * as fc from 'fast-check';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

import type { AsyncCommand } from 'fast-check';

const positive = (raw: string | undefined, fallback: number) => {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};
const SEED = positive(process.env.MACHINES_SEQUENCE_SEED, 20270102);
const RUNS = positive(process.env.MACHINES_SEQUENCE_RUNS, 100);
const MAX_COMMANDS = positive(process.env.MACHINES_SEQUENCE_MAX_COMMANDS, 30);
const TIME_LIMIT_MS = positive(process.env.MACHINES_SEQUENCE_TIME_LIMIT_MS, 240_000);

const KINDS = ['search', 'filter', 'reload', 'fill', 'type', 'submit', 'edit', 'cancel', 'remove', 'tagOpen', 'tagType', 'tagAdd', 'tagCancel', 'tagRemove', 'uninspected'] as const;
type Kind = (typeof KINDS)[number];
const WEIGHTS: Record<Kind, number> = {
  search: 1, filter: 1, reload: 2, fill: 2, type: 6, submit: 5, edit: 4, cancel: 1, remove: 2, tagOpen: 3, tagType: 3, tagAdd: 4, tagCancel: 1, tagRemove: 3, uninspected: 2,
};
type Step = [Kind, number[]];
const REPLAY: Array<{ id: string; steps: Step[] }> | undefined = process.env.MACHINES_SEQUENCE_REPLAY
  ? JSON.parse(process.env.MACHINES_SEQUENCE_REPLAY)
  : undefined;

const emit = (result: unknown) => process.stdout.write(`\nOPSEQ_RESULT ${JSON.stringify(result)}\n`);
const describeFailure = (error: unknown, steps: Step[]) => {
  const message = error instanceof Error ? error.message : String(error);
  const rule = message.match(/決まり[^[\s]*\[[^\]]+\]/)?.[0] ?? message.split('\n')[0]!.replace(/[0-9a-f-]{8,}|\d+/gi, '#').slice(0, 120);
  return { rule, message: message.slice(0, 600), steps };
};
const isDefect = (error: unknown, steps: Step[]) =>
  steps.length > 0 && error instanceof Error && (['TypeError', 'RangeError', 'ReferenceError'].includes(error.name) || error.message.includes('決まり'));

/** 見つけた不具合・注意点。落とさずに数える。 */
const COUNT_ONLY = {
  C: '決まりC[編集で欄を空にして保存しても、前の値が残る]',
  S: '決まりS[開いたままの入力欄の保存で、ほかの端末の変更が戻る]',
} as const;

const TEXT_FIELDS = ['shortName', 'classification', 'operatingStatus', 'ncManual', 'maker', 'processClassification', 'coolant'] as const;
const FIELDS = ['equipmentManagementNumber', 'name', ...TEXT_FIELDS, 'resourceCd'] as const;
type Field = (typeof FIELDS)[number];
type Form = Record<Field, string>;
type Data = Record<Field, string | null>;
type Tag = { id: string; uid: string };
type Machine = Data & { id: string; nfcTags: Tag[] };
type Entry = Data & { tags: Tag[] };
type Terminal = {
  token: string;
  search: string;
  filter: string;
  list: Machine[];
  form: Form;
  opened: Form;
  editingId: string | null;
  addingId: string | null;
  tagUid: string;
};

const emptyForm = (): Form => Object.fromEntries(FIELDS.map((f) => [f, ''])) as Form;
const DATE = '2027-01-05';
const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const PREFIX = `XXMCH${Date.now().toString(36).toUpperCase()}`;

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('加工機の操作の並び', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  let db: typeof import('../../lib/prisma.js').prisma;
  let service: typeof import('../../services/tools/machine.service.js');
  let app: ReturnType<typeof Fastify>;
  const users: Array<{ id: string; token: string }> = [];
  let generation = 0;
  const stats = { runs: 0, saves: 0, commands: {} as Record<string, number>, refused: 0, known: {} as Record<string, number> };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../lib/prisma.js'));
    service = await import('../../services/tools/machine.service.js');
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerMachineRoutes } = await import('../tools/machines/index.js');
    const helpers = await import('./helpers.js');
    app = Fastify();
    registerErrorHandler(app);
    await app.register(async (api: FastifyInstance) => registerMachineRoutes(api), { prefix: '/api/tools' });
    for (const role of ['ADMIN', 'MANAGER'] as const) {
      const user = await helpers.createTestUser(role);
      users.push({ id: user.user.id, token: user.token });
    }
  }, 60000);

  afterAll(async () => {
    await db?.authSession.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } });
    await db?.user.deleteMany({ where: { id: { in: users.map((u) => u.id) } } });
    await app?.close();
    await db?.$disconnect();
    process.env.DATABASE_URL = originalDatabaseUrl;
  }, 60000);

  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, token: string, payload?: object) =>
    app.inject({
      method,
      url: `/api/tools${path}`,
      headers: { authorization: `Bearer ${token}` },
      ...(payload === undefined ? {} : { payload }),
    });

  class Screens {
    executed: Step[] = [];
    outcomes = '';
    g = '';
    dashboardId = '';
    employeeId = '';
    machines = new Map<string, Entry>();
    rows: Array<{ num: string; item: string; result: string; at: string }> = [];
    events: string[] = [];
    terminals: Terminal[] = [];
    knownSeen = new Set<string>();
    constructor(readonly stage: number) {}

    get uidPool() {
      return [`${this.g}U0`, `${this.g}U1`, `${this.g}U2`, 'ab'];
    }

    async setup() {
      generation += 1;
      this.g = `${PREFIX}-${generation}-`;
      const g = this.g;
      for (const i of [1, 2]) {
        await db.productionScheduleResourceMaster.create({
          data: { resourceCd: `${PREFIX.slice(-6)}R${i}`, resourceName: `${g}res${i}`, resourceClassCd: 'T', resourceGroupCd: 'T' },
        });
      }
      for (const i of [0, 1]) {
        const data: Data = {
          equipmentManagementNumber: `${g}N${i}`, name: `${g}machine${i}`, shortName: `S${i}`, classification: 'C1', operatingStatus: '稼働中',
          ncManual: 'NC', maker: 'MK1', processClassification: 'P1', coolant: 'K1', resourceCd: null,
        };
        const uid = this.stage >= 1 && i === 0 ? `${g}U0` : null;
        const created = await db.machine.create({
          data: { ...data, equipmentManagementNumber: data.equipmentManagementNumber!, name: data.name!, nfcTags: uid ? { create: { uid } } : undefined },
          include: { nfcTags: true },
        });
        this.machines.set(created.id, { ...data, tags: created.nfcTags.map((t) => ({ id: t.id, uid: t.uid })) });
      }
      // U2 は社員証に使われているタグ（加工機には付けられない）。
      this.employeeId = (await db.employee.create({ data: { employeeCode: `E${randomUUID().slice(0, 12)}`, displayName: `${g}emp`, nfcTagUid: `${g}U2` } })).id;
      this.dashboardId = (await db.csvDashboard.create({ data: { name: `${g}dashboard`, columnDefinitions: [], templateConfig: {}, enabled: false } })).id;
      this.rows = [
        { num: `${g}N0`, item: 'A', result: '正常', at: `${DATE} 09:00` },
        { num: `${g}N1`, item: 'A', result: '未使用', at: `${DATE} 09:00` },
      ];
      if (this.stage >= 2) {
        this.rows.push({ num: `${g}N0`, item: 'A', result: '未使用', at: `${DATE} 10:00` }, { num: `${g}N1`, item: 'B', result: '異常あり', at: `${DATE} 11:00` });
      }
      await db.csvDashboardRow.createMany({
        data: this.rows.map((r) => ({
          csvDashboardId: this.dashboardId,
          occurredAt: new Date(`${r.at.replace(' ', 'T')}:00+09:00`),
          rowData: { equipmentManagementNumber: r.num, inspectionItem: r.item, inspectionResult: r.result, inspectionAt: r.at },
        })),
      });
      for (const t of [0, 1]) {
        const terminal: Terminal = { token: users[t]!.token, search: '', filter: '', list: [], form: emptyForm(), opened: emptyForm(), editingId: null, addingId: null, tagUid: '' };
        this.terminals[t] = terminal;
        await this.load(terminal);
      }
    }

    async cleanup() {
      await db.nfcTagBindingEvent.deleteMany({ where: { uid: { startsWith: this.g } } });
      await db.machine.deleteMany({ where: { equipmentManagementNumber: { startsWith: this.g } } });
      await db.productionScheduleResourceMaster.deleteMany({ where: { resourceName: { startsWith: this.g } } });
      if (this.dashboardId) await db.csvDashboard.deleteMany({ where: { id: this.dashboardId } });
      if (this.employeeId) await db.employee.deleteMany({ where: { id: this.employeeId } });
    }

    known(rule: keyof typeof COUNT_ONLY, detail: string) {
      const key = `${rule}|${detail}`;
      if (this.knownSeen.has(key)) return;
      this.knownSeen.add(key);
      stats.known[rule] = (stats.known[rule] ?? 0) + 1;
    }

    judge(res: { statusCode: number; body: string }, expected: number[], what: string) {
      expect(res.statusCode < 500, `決まりZ[サーバーエラー] ${what} ${res.statusCode} ${res.body}`).toBe(true);
      const ok = res.statusCode < 300;
      expect(expected.length === 0 ? ok : expected.includes(res.statusCode), `決まりH[${what}の結果が想定と違う] 想定=${expected.join('/') || '成功'} 実際=${res.statusCode} ${res.body}`).toBe(true);
      if (!ok) stats.refused += 1;
      return ok;
    }

    async load(terminal: Terminal) {
      const query = new URLSearchParams({ ...(terminal.search ? { search: terminal.search } : {}), ...(terminal.filter ? { operatingStatus: terminal.filter } : {}) });
      const res = await call('GET', `/machines?${query}`, terminal.token);
      expect(res.statusCode, `決まりZ[一覧の取得が失敗] ${res.body}`).toBe(200);
      const list = (res.json() as { machines: Machine[] }).machines.filter((m) => m.equipmentManagementNumber!.startsWith(this.g));
      const needle = terminal.search.toLowerCase();
      const expected = [...this.machines].filter(
        ([, m]) =>
          (!terminal.filter || m.operatingStatus === terminal.filter) &&
          (!needle || [m.name, m.shortName, m.equipmentManagementNumber, m.classification, m.maker].some((x) => x?.toLowerCase().includes(needle)))
      );
      const shape = (id: string, data: Data, tags: Tag[]) => ({ id, ...Object.fromEntries(FIELDS.map((f) => [f, data[f]])), tags: tags.map((t) => t.uid).sort() });
      const sort = <T extends { id: string }>(x: T[]) => x.sort((a, b) => a.id.localeCompare(b.id));
      expect(sort(list.map((m) => shape(m.id, m, m.nfcTags))), '決まりR[一覧が登録内容と違う]').toEqual(sort(expected.map(([id, m]) => shape(id, m, m.tags))));
      terminal.list = list;
    }

    async submit(terminal: Terminal): Promise<boolean> {
      const { form, opened, editingId: id } = terminal;
      if (!form.name || (!id && !form.equipmentManagementNumber)) return false;
      const payload = {
        name: form.name,
        resourceCd: form.resourceCd || null,
        ...Object.fromEntries(TEXT_FIELDS.map((f) => [f, form[f] || undefined])),
      };
      const current = id ? this.machines.get(id) : undefined;
      const duplicate = !id && [...this.machines.values()].some((m) => m.equipmentManagementNumber === form.equipmentManagementNumber);
      const res = id
        ? await call('PUT', `/machines/${id}`, terminal.token, payload)
        : await call('POST', '/machines', terminal.token, { equipmentManagementNumber: form.equipmentManagementNumber, ...payload });
      if (!this.judge(res, id && !current ? [404] : duplicate ? [409] : [], id ? '上書き保存' : '登録')) return true;
      stats.saves += 1;
      if (current) {
        const next: Entry = { ...current, name: form.name, resourceCd: form.resourceCd || null };
        for (const f of TEXT_FIELDS) if (form[f]) next[f] = form[f];
        const ignored = TEXT_FIELDS.filter((f) => !form[f] && opened[f] && current[f]);
        if (ignored.length) this.known('C', `${id}|${ignored.join()}`);
        const stale = (['name', 'resourceCd', ...TEXT_FIELDS] as const).filter((f) => form[f] === opened[f] && next[f] !== current[f]);
        if (stale.length) this.known('S', `${id}|${stale.join()}`);
        this.machines.set(id!, next);
      } else {
        const created = await db.machine.findUniqueOrThrow({ where: { equipmentManagementNumber: form.equipmentManagementNumber } });
        const data = Object.fromEntries(FIELDS.map((f) => [f, form[f] || null])) as Data;
        this.machines.set(created.id, { ...data, tags: [] });
      }
      terminal.form = emptyForm();
      terminal.opened = emptyForm();
      terminal.editingId = null;
      await this.load(terminal);
      return true;
    }

    async uninspected(terminal: Terminal) {
      const res = await call('GET', `/machines/uninspected?csvDashboardId=${this.dashboardId}&date=${DATE}`, terminal.token);
      expect(res.statusCode, `決まりZ[未点検の取得が失敗] ${res.body}`).toBe(200);
      const latest = new Map<string, (typeof this.rows)[number]>();
      for (const row of this.rows) {
        const key = `${row.num}|${row.item}`;
        const previous = latest.get(key);
        if (!previous || row.at >= previous.at) latest.set(key, row);
      }
      const inspected = new Set([...latest.values()].filter((r) => service.classifyInspectionResult(r.result) !== null).map((r) => r.num));
      const expected = [...this.machines.values()]
        .filter((m) => m.operatingStatus === '稼働中' && !inspected.has(m.equipmentManagementNumber!))
        .map((m) => m.equipmentManagementNumber)
        .sort();
      const actual = (res.json() as { uninspectedMachines: Array<{ equipmentManagementNumber: string }> }).uninspectedMachines
        .map((m) => m.equipmentManagementNumber)
        .filter((n) => n.startsWith(this.g))
        .sort();
      expect(actual, '決まりU[未点検の一覧が登録内容と違う]').toEqual(expected);
    }

    async run(t: number, kind: Kind, v: number[]): Promise<boolean> {
      const terminal = this.terminals[t]!;
      const pick = <T>(list: T[], i: number): T => list[(v[i] ?? 0) % list.length]!;
      switch (kind) {
        case 'search':
          terminal.search = pick(['', 'machine1', 'mk1', 'n0'], 1);
          await this.load(terminal);
          return true;
        case 'filter':
          terminal.filter = pick(['', '稼働中', '停止中', 'メンテナンス中'], 1);
          await this.load(terminal);
          return true;
        case 'reload':
          await this.load(terminal);
          return true;
        case 'fill':
          if (terminal.editingId) return false;
          terminal.form.equipmentManagementNumber = (v[1] ?? 0) % 4 === 0 ? `${this.g}N0` : `${this.g}N${2 + ((v[2] ?? 0) % 3)}`;
          terminal.form.name = `${this.g}machine-new${(v[3] ?? 0) % 2}`;
          return true;
        case 'type': {
          const field = pick([...FIELDS].filter((f) => f !== 'equipmentManagementNumber' || !terminal.editingId), 1);
          const choices = await call('GET', '/machines/resource-choices', terminal.token);
          const resources = (choices.json() as { resources: Array<{ resourceCd: string }> }).resources.map((r) => r.resourceCd);
          const pools: Record<Field, string[]> = {
            equipmentManagementNumber: [`${this.g}N0`, `${this.g}N5`, ''],
            name: [`${this.g}machine0`, `${this.g}renamed`, ''],
            shortName: ['', 'S0', 'S9'],
            classification: ['', 'C1', 'C2'],
            operatingStatus: ['', '稼働中', '停止中', 'メンテナンス中'],
            ncManual: ['', 'NC', '汎用'],
            maker: ['', 'MK1', 'MK2'],
            processClassification: ['', 'P1', 'P2'],
            coolant: ['', 'K1', 'K2'],
            resourceCd: ['', ...resources],
          };
          terminal.form[field] = pick(pools[field], 2);
          return true;
        }
        case 'submit':
          return this.submit(terminal);
        case 'edit': {
          if (!terminal.list.length) return false;
          const machine = pick(terminal.list, 1);
          terminal.editingId = machine.id;
          terminal.form = Object.fromEntries(FIELDS.map((f) => [f, machine[f] ?? ''])) as Form;
          terminal.opened = { ...terminal.form };
          return true;
        }
        case 'cancel':
          if (!terminal.editingId) return false;
          terminal.editingId = null;
          terminal.form = emptyForm();
          terminal.opened = emptyForm();
          return true;
        case 'remove': {
          if (!terminal.list.length) return false;
          const { id } = pick(terminal.list, 1);
          const res = await call('DELETE', `/machines/${id}`, terminal.token);
          if (!this.judge(res, this.machines.has(id) ? [] : [404], '削除')) return true;
          stats.saves += 1;
          this.machines.delete(id);
          if (terminal.editingId === id) {
            terminal.editingId = null;
            terminal.form = emptyForm();
            terminal.opened = emptyForm();
          }
          await this.load(terminal);
          return true;
        }
        case 'tagOpen':
          if (!terminal.list.length) return false;
          terminal.addingId = pick(terminal.list, 1).id;
          terminal.tagUid = '';
          return true;
        case 'tagType':
          if (!terminal.list.some((m) => m.id === terminal.addingId)) return false;
          terminal.tagUid = pick(this.uidPool, 1);
          return true;
        case 'tagAdd': {
          const id = terminal.addingId;
          const uid = terminal.tagUid.trim();
          if (!id || !uid || !terminal.list.some((m) => m.id === id)) return false;
          const machine = this.machines.get(id);
          const used = uid === `${this.g}U2` || [...this.machines.values()].some((m) => m.tags.some((x) => x.uid === uid));
          const res = await call('POST', `/machines/${id}/nfc-tags`, terminal.token, { uid });
          if (!this.judge(res, uid.length < 4 ? [400] : !machine ? [404] : used ? [409] : [], 'タグの追加')) return true;
          stats.saves += 1;
          machine!.tags.push({ id: (res.json() as { tag: { id: string } }).tag.id, uid });
          this.events.push(`${uid}|LINK|machine|${id}`);
          terminal.addingId = null;
          terminal.tagUid = '';
          await this.load(terminal);
          return true;
        }
        case 'tagCancel':
          if (!terminal.list.some((m) => m.id === terminal.addingId)) return false;
          terminal.addingId = null;
          return true;
        case 'tagRemove': {
          const chips = terminal.list.flatMap((m) => m.nfcTags.map((tag) => ({ machineId: m.id, tag })));
          if (!chips.length) return false;
          const { machineId, tag } = pick(chips, 1);
          const machine = this.machines.get(machineId);
          const index = machine?.tags.findIndex((x) => x.id === tag.id) ?? -1;
          const res = await call('DELETE', `/machines/${machineId}/nfc-tags/${tag.id}`, terminal.token);
          if (!this.judge(res, index < 0 ? [404] : [], 'タグを外す')) return true;
          stats.saves += 1;
          machine!.tags.splice(index, 1);
          this.events.push(`${tag.uid}|UNLINK|machine|${machineId}`);
          await this.load(terminal);
          return true;
        }
        case 'uninspected':
          await this.uninspected(terminal);
          return true;
      }
    }

    async verify() {
      const rows = await db.machine.findMany({ where: { equipmentManagementNumber: { startsWith: this.g } }, include: { nfcTags: true } });
      const sort = <T extends { id: string }>(x: T[]) => x.sort((a, b) => a.id.localeCompare(b.id));
      const shape = (id: string, data: Data) => ({ id, ...Object.fromEntries(FIELDS.map((f) => [f, data[f]])) });
      expect(sort(rows.map((m) => shape(m.id, m))), '決まりA[登録内容が操作と違う]').toEqual(sort([...this.machines].map(([id, m]) => shape(id, m))));
      expect(
        rows.flatMap((m) => m.nfcTags.map((x) => `${m.id}|${x.id}|${x.uid}`)).sort(),
        '決まりB[タグの紐づけが操作と違う]'
      ).toEqual([...this.machines].flatMap(([id, m]) => m.tags.map((x) => `${id}|${x.id}|${x.uid}`)).sort());
      const events = await db.nfcTagBindingEvent.findMany({ where: { uid: { startsWith: this.g } } });
      // 加工機ごと削除したタグは、履歴を残さずに消える。
      expect(events.map((e) => `${e.uid}|${e.action}|${e.targetKind}|${e.targetId}`).sort(), '決まりD[紐づけの履歴が操作と違う]').toEqual([...this.events].sort());
    }

    async step([kind, values]: Step) {
      const t = (values[0] ?? 0) % 2;
      this.executed.push([kind, values]);
      // 実行できなくても、行を開くなど端末の状態を変えた手順は、流し直しのために残す。
      const before = JSON.stringify(this.terminals);
      // 追加が届きやすいように、追加欄が開いていなければ先に「＋」を押して UID を入れる（どちらも画面の操作）。
      const terminal = this.terminals[t]!;
      if (kind === 'tagAdd' && terminal.list.length && !(terminal.tagUid && terminal.list.some((m) => m.id === terminal.addingId))) {
        await this.run(t, 'tagOpen', values);
        await this.run(t, 'tagType', [values[0]!, values[3] ?? 0]);
      }
      const ran = await this.run(t, kind, values);
      if (ran) {
        stats.commands[kind] = (stats.commands[kind] ?? 0) + 1;
        await this.verify();
      } else if (JSON.stringify(this.terminals) === before) this.executed.pop();
      this.outcomes += ran ? 'o' : '-';
    }
  }

  const play = async (stage: number, run: (t: Screens) => Promise<void>) => {
    const t = new Screens(stage);
    try {
      await t.setup();
      stats.runs += 1;
      await run(t);
    } finally {
      await t.cleanup();
    }
    return t;
  };

  class Command implements AsyncCommand<object, Screens> {
    constructor(readonly step: Step) {}
    check = () => true;
    run = async (_model: object, real: Screens) => real.step(this.step);
    toString = () => `${this.step[0]}(${this.step[1].join()})`;
    [fc.cloneMethod] = () => new Command(this.step);
  }

  // 値: [端末, 選ぶ物, 値]。edit の選ぶ物は一覧の行、type の選ぶ物は欄（編集中は番号欄を除く）。
  const FIXED: Array<{ name: string; stage: number; steps: Step[]; known?: string[] }> = [
    {
      name: '登録し、タグを付けて外し、削除する',
      stage: 0,
      steps: [
        ['fill', [0, 1, 0, 0]], ['submit', [0]], ['tagOpen', [0, 0]], ['tagType', [0, 0]], ['tagAdd', [0]], ['tagRemove', [0, 0]], ['remove', [0, 0]],
      ],
    },
    {
      name: '編集で略称を空にして保存しても、前の略称が残る',
      stage: 0,
      steps: [['edit', [0, 0]], ['type', [0, 1, 0]], ['submit', [0]], ['reload', [0]]],
      known: ['C'],
    },
    {
      name: '開いたままの入力欄を保存すると、ほかの端末の変更が戻る',
      stage: 0,
      steps: [['edit', [0, 0]], ['edit', [1, 0]], ['type', [1, 1, 2]], ['submit', [1]], ['submit', [0]]],
      known: ['S'],
    },
    {
      name: '同じ日の後の「未使用」で未点検に戻る',
      stage: 2,
      steps: [['uninspected', [0]], ['uninspected', [1]]],
    },
  ];

  it.skipIf(REPLAY).each(FIXED)(
    '決まった手順: $name',
    async ({ stage, steps, known = [] }) => {
      const before = { ...stats.known };
      const t = await play(stage, async (s) => {
        for (const step of steps) await s.step(step);
      });
      expect(t.outcomes).toBe('o'.repeat(steps.length));
      const added = Object.keys(stats.known).filter((k) => stats.known[k]! > (before[k] ?? 0));
      expect(added.sort()).toEqual([...known].sort());
    },
    120000
  );

  it.skipIf(REPLAY)(
    'ランダムな操作の並び',
    async () => {
      let last: { steps: Step[]; error: unknown } | undefined;
      let other: unknown;
      let active: Promise<unknown> | undefined;
      let interrupted = false;
      const arbs = KINDS.flatMap((kind) => {
        const arb = fc.array(fc.nat(239), { minLength: 6, maxLength: 6 }).map((values) => new Command([kind, values]));
        return Array.from({ length: WEIGHTS[kind] }, () => arb);
      });
      try {
        ({ interrupted } = await fc.check(
          fc.asyncProperty(fc.nat(2), fc.commands(arbs, { maxCommands: MAX_COMMANDS, size: 'max' }), (stage, commands) => {
            const running = play(stage, async (t) => {
              try {
                await fc.asyncModelRun(() => ({ model: {}, real: t }), commands);
              } catch (error) {
                const steps = [...t.executed];
                if (!isDefect(error, steps)) other = error;
                else if (!last || steps.length <= last.steps.length) last = { steps, error };
                throw error;
              }
            }).then(
              () => undefined,
              (error: unknown) => {
                if (!last && !other) other = error;
                throw error;
              }
            );
            active = running;
            return running;
          }),
          { numRuns: RUNS, seed: SEED, interruptAfterTimeLimit: TIME_LIMIT_MS, markInterruptAsFailure: false, endOnFailure: false }
        ));
      } finally {
        await active?.catch(() => undefined);
        emit({
          type: 'random', seed: SEED, runs: stats.runs, saves: stats.saves, commands: stats.commands, refused: stats.refused,
          known: stats.known, interrupted,
          failure: last ? describeFailure(last.error, last.steps) : null,
          error: other ? String(other instanceof Error ? other.message : other).slice(0, 600) : null,
        });
      }
      if (last) throw last.error;
      if (other) throw other;
    },
    900000
  );

  it.skipIf(!REPLAY)(
    '渡された手順の再生',
    async () => {
      for (const { id, steps } of REPLAY ?? []) {
        try {
          for (const stage of [0, 1, 2]) {
            await play(stage, async (t) => {
              for (const step of steps) await t.step(step);
            });
          }
          emit({ type: 'replay', id, ok: true });
        } catch (error) {
          const { rule, message } = describeFailure(error, steps);
          emit(isDefect(error, steps) ? { type: 'replay', id, ok: false, rule, message } : { type: 'replay', id, error: message });
        }
      }
    },
    900000
  );
});
