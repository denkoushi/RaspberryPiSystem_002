/**
 * タグ管理（/kiosk/tag-desk）の、操作の組み合わせ点検。
 * 2台の端末が、それぞれ前に読んだ一覧・タグの内容・開いたままの入力欄を持ち、
 * 画面で押せる操作だけをランダムに並べて本物の API と DB へ送り、独立した模型と照らす。
 *
 * 画面にない送り方: なし。端末の状態は画面（useTagDesk / TagDeskDock / TagDeskRecordForm）をまねた物で、
 * 画面そのものは動かさない。必須欄が空のまま保存する操作はブラウザが止めるので送らない。
 * 未確認: 職位の承認設定（position-ranks）、在庫タグ、操作パスワードの誤入力と回数制限、
 * 同時（並行）の送信、一覧の絞り込み・検索、持出の貸し借りそのもの（持出中の状態は準備で作るだけ）。
 */
import { resolve } from 'node:path';

import { EmployeeStatus, ItemStatus, MeasuringInstrumentStatus, RiggingStatus } from '@prisma/client';
import * as fc from 'fast-check';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

import type { AsyncCommand } from 'fast-check';

const positive = (raw: string | undefined, fallback: number) => {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};
const SEED = positive(process.env.TAG_DESK_SEQUENCE_SEED, 20270102);
const RUNS = positive(process.env.TAG_DESK_SEQUENCE_RUNS, 100);
const MAX_COMMANDS = positive(process.env.TAG_DESK_SEQUENCE_MAX_COMMANDS, 30);
const TIME_LIMIT_MS = positive(process.env.TAG_DESK_SEQUENCE_TIME_LIMIT_MS, 240_000);

const KINDS = [
  'tab', 'reload', 'read', 'clear', 'select', 'new', 'edit', 'type', 'save', 'cancel', 'remove', 'link', 'unlinkBinding', 'unlinkRecord', 'inspect',
] as const;
type Kind = (typeof KINDS)[number];
const WEIGHTS: Record<Kind, number> = {
  tab: 2, reload: 2, read: 4, clear: 1, select: 5, new: 2, edit: 4, type: 5, save: 5, cancel: 1, remove: 2, link: 5, unlinkBinding: 3, unlinkRecord: 3, inspect: 2,
};
type Step = [Kind, number[]];
const REPLAY: Array<{ id: string; steps: Step[] }> | undefined = process.env.TAG_DESK_SEQUENCE_REPLAY
  ? JSON.parse(process.env.TAG_DESK_SEQUENCE_REPLAY)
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
  E: '決まりE[付け替えで、画面の注意書きと違うタグが外れる]',
  F: '決まりF[外すで、画面に出ているのと違うタグが外れる]',
  S: '決まりS[開いたままの入力欄の保存で、ほかの端末の変更が戻る]',
  M: '決まりM[管理番号の重複なのにRFIDタグの重複と出る]',
  L: '決まりL[持出中の物を削除できる]',
} as const;

type DeskKind = 'employee' | 'item' | 'instrument' | 'rigging';
type Values = Record<string, string>;
type Rec = Record<string, string | number>;
type Tag = { bindingId: string; uid: string };
type Row = { id: string; code: string; name: string; tags: Tag[]; record: Rec };
type Options = { divisions: string[]; sections: Array<{ division: string; name: string }>; departments: string[]; genres: Array<{ id: string; name: string }>; positions: Array<{ name: string }> };
type Field = { key: string; type: string; required?: boolean; options?: (o: Options, v: Values) => Array<{ value: string }> };
type WebModel = {
  TAG_DESK_KINDS: DeskKind[];
  FORM_FIELDS: Record<DeskKind, Field[]>;
  emptyRecord: (kind: DeskKind) => Values;
  changeRecordField: (kind: DeskKind, options: Options, values: Values, key: string, value: string) => Values;
  toPayload: (kind: DeskKind, values: Values) => Record<string, unknown>;
};
type Binding = { kind: DeskKind | 'machine' | 'inventory'; bindingId: string; targetId: string };
type Entry = { kind: DeskKind; record: Rec; tags: Tag[]; loan: boolean; inspections: number };
type Terminal = {
  kind: DeskKind;
  rows: Partial<Record<DeskKind, Row[]>>;
  options: Options;
  selection: { kind: DeskKind; id: string } | null;
  uid: string | null;
  bindings: Binding[];
  form: { kind: DeskKind; id: string | null; values: Values; opened: Values } | null;
};

const PATHS: Record<DeskKind, string> = { employee: 'employees', item: 'items', instrument: 'measuring-instruments', rigging: 'rigging-gears' };
const CODE_KEY: Record<DeskKind, string> = { employee: 'employeeCode', item: 'itemCode', instrument: 'managementNumber', rigging: 'managementNumber' };
const PASSWORD = '4821';
const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const PREFIX = `XXTAG${Date.now().toString(36).toUpperCase()}`;

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('タグ管理の操作の並び', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  let db: typeof import('../../lib/prisma.js').prisma;
  let app: ReturnType<typeof Fastify>;
  let web: WebModel;
  let clientKey = '';
  let clientId = '';
  let generation = 0;
  let employeeSeq = 90000;
  let itemSeq = 9999;
  const usedEmployeeCodes = new Set<string>();
  const usedItemCodes = new Set<string>();
  const stats = { runs: 0, saves: 0, commands: {} as Record<string, number>, refused: 0, known: {} as Record<string, number> };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../lib/prisma.js'));
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerKioskTagDeskRoutes } = await import('../kiosk/tag-desk.js');
    const { registerRiggingRoutes } = await import('../rigging/index.js');
    const helpers = await import('./helpers.js');
    const { configureTestDueManagementAccessPassword } = await import('../../test/due-management-access-password.js');
    await configureTestDueManagementAccessPassword(PASSWORD);
    app = Fastify();
    registerErrorHandler(app);
    await app.register(
      async (api: FastifyInstance) => {
        await registerKioskTagDeskRoutes(api);
        await registerRiggingRoutes(api);
      },
      { prefix: '/api' }
    );
    const device = await helpers.createTestClientDevice();
    clientKey = device.apiKey;
    clientId = device.id;
    const ROOT = resolve(process.cwd(), '../web/src') + '/';
    web = (await import(ROOT + 'features/kiosk/tag-desk/tagDeskModel.ts')) as WebModel;
    for (const e of await db.employee.findMany({ select: { employeeCode: true } })) usedEmployeeCodes.add(e.employeeCode);
    for (const i of await db.item.findMany({ select: { itemCode: true } })) usedItemCodes.add(i.itemCode);
  }, 60000);

  afterAll(async () => {
    await db?.clientDevice.deleteMany({ where: { id: clientId } });
    await app?.close();
    await db?.$disconnect();
    process.env.DATABASE_URL = originalDatabaseUrl;
  }, 60000);

  const nextEmployeeCode = () => {
    do employeeSeq = employeeSeq >= 99999 ? 90000 : employeeSeq + 1;
    while (usedEmployeeCodes.has(String(employeeSeq)));
    return String(employeeSeq);
  };
  const nextItemCode = () => {
    let code: string;
    do {
      itemSeq = itemSeq <= 1000 ? 9999 : itemSeq - 1;
      code = `TO${String(itemSeq).padStart(4, '0')}`;
    } while (usedItemCodes.has(code));
    return code;
  };
  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, payload?: object) =>
    app.inject({
      method,
      url: `/api${path}`,
      headers: { 'x-client-key': clientKey, 'x-kiosk-access-password': PASSWORD },
      ...(payload === undefined ? {} : { payload }),
    });

  const dbRecord = (kind: DeskKind, row: Record<string, unknown>): Rec =>
    Object.fromEntries(
      web.FORM_FIELDS[kind].map((f) => {
        const value = row[f.key];
        return [f.key, value == null ? '' : value instanceof Date ? value.toISOString().slice(0, 10) : (value as string | number)];
      })
    );
  const byUid = (tags: Tag[]) => [...tags].sort((a, b) => a.uid.localeCompare(b.uid));

  class Screens {
    executed: Step[] = [];
    outcomes = '';
    g = '';
    genreId = '';
    machineId = '';
    machineTags: Tag[] = [];
    records = new Map<string, Entry>();
    mine = new Set<string>();
    events: string[] = [];
    terminals: Terminal[] = [];
    knownSeen = new Set<string>();
    constructor(readonly stage: number) {}

    get uidPool() {
      return [0, 1, 2, 3, 4].map((i) => `${this.g}U${i}`);
    }

    async setup() {
      generation += 1;
      this.g = `${PREFIX}-${generation}-`;
      const g = this.g;
      this.genreId = (await db.measuringInstrumentGenre.create({ data: { name: `${g}genre` } })).id;
      const pool = this.uidPool;
      const ids: Record<DeskKind, string[]> = { employee: [], item: [], instrument: [], rigging: [] };
      for (const i of [0, 1]) {
        const tagged = this.stage >= 1 && i === 0;
        const employee = await db.employee.create({
          data: {
            employeeCode: nextEmployeeCode(), displayName: `${g}L${i} F`, lastName: `${g}L${i}`, firstName: 'F',
            department: `${g}D${i}`, section: `${g}S${i}`, positionName: `${g}P`, nfcTagUid: tagged ? pool[0] : null,
          },
        });
        const item = await db.item.create({ data: { itemCode: nextItemCode(), name: `${g}item${i}`, nfcTagUid: tagged ? pool[1] : null } });
        const instrument = await db.measuringInstrument.create({
          data: { managementNumber: `${g}M${i}`, name: `${g}inst${i}`, tags: tagged ? { create: { rfidTagUid: pool[2]! } } : undefined },
        });
        const rigging = await db.riggingGear.create({
          data: { managementNumber: `${g}R${i}`, name: `${g}rig${i}`, idNum: `${g}I${i}`, tags: tagged ? { create: { rfidTagUid: pool[3]! } } : undefined },
        });
        const tagsOf = async (kind: DeskKind, id: string): Promise<Tag[]> => {
          if (kind === 'instrument') return (await db.measuringInstrumentTag.findMany({ where: { measuringInstrumentId: id } })).map((t) => ({ bindingId: t.id, uid: t.rfidTagUid }));
          if (kind === 'rigging') return (await db.riggingGearTag.findMany({ where: { riggingGearId: id } })).map((t) => ({ bindingId: t.id, uid: t.rfidTagUid }));
          const row = kind === 'employee' ? employee : item;
          return row.nfcTagUid ? [{ bindingId: id, uid: row.nfcTagUid }] : [];
        };
        for (const [kind, row] of [['employee', employee], ['item', item], ['instrument', instrument], ['rigging', rigging]] as const) {
          ids[kind].push(row.id);
          this.mine.add(row.id);
          this.records.set(row.id, { kind, record: dbRecord(kind, row), tags: await tagsOf(kind, row.id), loan: false, inspections: 0 });
        }
      }
      if (this.stage >= 2) {
        const employeeId = ids.employee[0]!;
        const loans = [{ itemId: ids.item[0]! }, { measuringInstrumentId: ids.instrument[0]! }, { riggingGearId: ids.rigging[0]! }];
        for (const target of loans) await db.loan.create({ data: { employeeId, clientId, ...target } });
        for (const id of [employeeId, ids.item[0]!, ids.instrument[0]!, ids.rigging[0]!]) this.records.get(id)!.loan = true;
        const machine = await db.machine.create({
          data: { equipmentManagementNumber: `${g}MC`, name: `${g}machine`, nfcTags: { create: { uid: pool[4]! } } },
          include: { nfcTags: true },
        });
        this.machineId = machine.id;
        this.machineTags = [{ bindingId: machine.nfcTags[0]!.id, uid: pool[4]! }];
      }
      for (const t of [0, 1]) {
        this.terminals[t] = { kind: 'employee', rows: {}, options: await this.fetchOptions(), selection: null, uid: null, bindings: [], form: null };
        await this.loadRows(this.terminals[t]!, 'employee');
      }
    }

    async cleanup() {
      const ids = [...this.mine];
      await db.nfcTagBindingEvent.deleteMany({ where: { uid: { startsWith: this.g } } });
      await db.riggingInspectionRecord.deleteMany({ where: { OR: [{ riggingGearId: { in: ids } }, { employeeId: { in: ids } }] } });
      await db.loan.deleteMany({ where: { clientId } });
      await db.item.deleteMany({ where: { id: { in: ids } } });
      await db.measuringInstrument.deleteMany({ where: { id: { in: ids } } });
      await db.riggingGear.deleteMany({ where: { id: { in: ids } } });
      await db.employee.deleteMany({ where: { id: { in: ids } } });
      if (this.machineId) await db.machine.deleteMany({ where: { id: this.machineId } });
      if (this.genreId) await db.measuringInstrumentGenre.deleteMany({ where: { id: this.genreId } });
    }

    known(rule: keyof typeof COUNT_ONLY, detail: string) {
      const key = `${rule}|${detail}`;
      if (this.knownSeen.has(key)) return;
      this.knownSeen.add(key);
      stats.known[rule] = (stats.known[rule] ?? 0) + 1;
    }

    async fetchOptions(): Promise<Options> {
      const res = await call('GET', '/kiosk/tag-desk/options');
      expect(res.statusCode, `決まりZ[選択肢の取得が失敗] ${res.body}`).toBe(200);
      return res.json() as Options;
    }

    async loadRows(terminal: Terminal, kind: DeskKind) {
      const res = await call('GET', `/kiosk/tag-desk/registry?kind=${kind}`);
      expect(res.statusCode, `決まりZ[一覧の取得が失敗] ${res.body}`).toBe(200);
      const rows = (res.json() as { rows: Row[] }).rows.filter((row) => this.mine.has(row.id));
      const actual = rows.map((r) => ({ id: r.id, record: Object.fromEntries(Object.keys(this.records.get(r.id)?.record ?? {}).map((k) => [k, r.record[k]])), tags: byUid(r.tags) }));
      const expected = [...this.records].filter(([, e]) => e.kind === kind).map(([id, e]) => ({ id, record: e.record, tags: byUid(e.tags) }));
      const sort = <T extends { id: string }>(list: T[]) => list.sort((a, b) => a.id.localeCompare(b.id));
      expect(sort(actual), '決まりR[一覧が登録内容と違う]').toEqual(sort(expected));
      terminal.rows[kind] = rows;
    }

    async loadBindings(terminal: Terminal) {
      if (!terminal.uid) return;
      const uid = terminal.uid;
      const res = await call('GET', `/kiosk/tag-desk/tags/${encodeURIComponent(uid)}`);
      expect(res.statusCode, `決まりZ[タグの読み取りが失敗] ${res.body}`).toBe(200);
      const bindings = (res.json() as { bindings: Binding[] }).bindings;
      const expected: string[] = [];
      for (const [id, e] of this.records) for (const tag of e.tags) if (tag.uid === uid) expected.push(`${e.kind}|${tag.bindingId}|${id}`);
      for (const tag of this.machineTags) if (tag.uid === uid) expected.push(`machine|${tag.bindingId}|${this.machineId}`);
      expect(bindings.map((b) => `${b.kind}|${b.bindingId}|${b.targetId}`).sort(), '決まりR2[タグの内容が登録内容と違う]').toEqual(expected.sort());
      terminal.bindings = bindings;
    }

    /** 成功した操作の後、その端末は見ている一覧とタグを読み直す。 */
    async refresh(terminal: Terminal) {
      terminal.rows = {};
      await this.loadRows(terminal, terminal.kind);
      await this.loadBindings(terminal);
    }

    selectedRow(terminal: Terminal): Row | null {
      const s = terminal.selection;
      if (!s || s.kind !== terminal.kind) return null;
      return terminal.rows[s.kind]?.find((row) => row.id === s.id) ?? null;
    }

    usedBy(uid: string) {
      return this.machineTags.some((t) => t.uid === uid) || [...this.records.values()].some((e) => e.tags.some((t) => t.uid === uid));
    }

    /** 状態の番号が想定どおりか。想定外（500 を含む）は不具合。 */
    judge(res: { statusCode: number; body: string }, expected: number[], what: string) {
      expect(res.statusCode < 500, `決まりZ[サーバーエラー] ${what} ${res.statusCode} ${res.body}`).toBe(true);
      const ok = res.statusCode < 300;
      expect(expected.length === 0 ? ok : expected.includes(res.statusCode), `決まりH[${what}の結果が想定と違う] 想定=${expected.join('/') || '成功'} 実際=${res.statusCode} ${res.body}`).toBe(true);
      if (!ok) stats.refused += 1;
      return ok;
    }

    async unlink(terminal: Terminal, kind: Binding['kind'], bindingId: string, shownUid: string) {
      const res = await call('DELETE', '/kiosk/tag-desk/bindings', { kind, bindingId });
      let tags: Tag[] | undefined;
      let targetId = '';
      if (kind === 'machine') {
        tags = this.machineTags;
        targetId = this.machineId;
      } else {
        for (const [id, e] of this.records) {
          if (e.kind === kind && e.tags.some((t) => t.bindingId === bindingId)) {
            tags = e.tags;
            targetId = id;
          }
        }
      }
      const index = tags?.findIndex((t) => t.bindingId === bindingId) ?? -1;
      if (!this.judge(res, index < 0 ? [404] : [], 'タグを外す')) return;
      stats.saves += 1;
      const [removed] = tags!.splice(index, 1);
      if (removed!.uid !== shownUid) this.known('F', `${kind}|${removed!.uid}`);
      this.events.push(`${removed!.uid}|UNLINK|${kind}|${targetId}`);
      await this.refresh(terminal);
    }

    typed(terminal: Terminal, field: Field, pick: number): string {
      const form = terminal.form!;
      const { key } = field;
      const pools: Record<string, string[]> = {
        lastName: [`${this.g}NEW`, `${this.g}L0`, ''],
        firstName: ['F', 'G', ''],
        name: [`${this.g}N1`, `${this.g}N2`, ''],
        category: ['', 'C1'],
        storageLocation: ['', 'P1', 'P2'],
        notes: ['', 'memo'],
        idNum: ['', `${this.g}I0`, `${this.g}I9`],
        measurementRange: ['', '0-25'],
        calibrationExpiryDate: ['', '2027-03-01'],
        startedAt: ['', '2026-04-01'],
        maxLoadTon: ['', '1.5', '3'],
        lengthMm: ['', '100', '1.5'],
        widthMm: ['', '100', '1.5'],
        thicknessMm: ['', '100', '1.5'],
      };
      let pool = field.options?.(terminal.options, form.values).map((o) => o.value) ?? pools[key];
      if (key === CODE_KEY[form.kind]) {
        const others = [...this.records.values()].filter((e) => e.kind === form.kind).map((e) => String(e.record[key]));
        const fresh = form.kind === 'employee' ? nextEmployeeCode() : form.kind === 'item' ? nextItemCode() : `${this.g}C${generation}-${pick}`;
        pool = [fresh, ...others];
      }
      return pool![pick % pool!.length]!;
    }

    async save(terminal: Terminal): Promise<boolean> {
      const form = terminal.form!;
      const { kind, id, values } = form;
      if (web.FORM_FIELDS[kind].some((f) => f.required && !values[f.key])) return false;
      const payload = web.toPayload(kind, values);
      const record = dbRecord(kind, payload);
      const codeKey = CODE_KEY[kind];
      const duplicateCode = [...this.records].some(([other, e]) => other !== id && e.kind === kind && e.record[codeKey] === record[codeKey]);
      const duplicateIdNum = kind === 'rigging' && record.idNum !== '' && [...this.records].some(([other, e]) => other !== id && e.kind === kind && e.record.idNum === record.idNum);
      const invalid = ['lengthMm', 'widthMm', 'thicknessMm'].some((k) => typeof record[k] === 'number' && !Number.isInteger(record[k]));
      const current = id ? this.records.get(id) : undefined;
      const expected = invalid ? [400] : id && !current ? [404] : duplicateCode || duplicateIdNum ? [409] : [];
      const res = id
        ? await call('PUT', `/kiosk/tag-desk/${PATHS[kind]}/${id}`, payload)
        : await call('POST', `/kiosk/tag-desk/${PATHS[kind]}`, payload);
      const ok = this.judge(res, expected, id ? '保存' : '登録');
      if (!ok) {
        if (kind === 'instrument' && res.statusCode === 409 && res.body.includes('RFID')) this.known('M', `${record[codeKey]}`);
        return true;
      }
      stats.saves += 1;
      if (current) {
        const stale = web.FORM_FIELDS[kind].filter((f) => values[f.key] === form.opened[f.key] && current.record[f.key] !== record[f.key]);
        if (stale.length) this.known('S', `${id}|${stale.map((f) => f.key).join()}`);
        current.record = record;
      }
      const savedId =
        id ??
        (kind === 'employee'
          ? (await db.employee.findUniqueOrThrow({ where: { employeeCode: String(record[codeKey]) } })).id
          : kind === 'item'
            ? (await db.item.findUniqueOrThrow({ where: { itemCode: String(record[codeKey]) } })).id
            : kind === 'instrument'
              ? (await db.measuringInstrument.findUniqueOrThrow({ where: { managementNumber: String(record[codeKey]) } })).id
              : (await db.riggingGear.findUniqueOrThrow({ where: { managementNumber: String(record[codeKey]) } })).id);
      if (!id) {
        this.mine.add(savedId);
        this.records.set(savedId, { kind, record, tags: [], loan: false, inspections: 0 });
      }
      terminal.form = null;
      terminal.selection = { kind, id: savedId };
      await this.refresh(terminal);
      return true;
    }

    /**
     * 操作が届きやすいように、押せる画面までの移り方（タブ・行の選択・タグの読み取り・編集を開く）を
     * 先に行う。どれも画面で押せる操作で、入力欄を開いたままの時は移らない。
     */
    async navigate(terminal: Terminal, kind: Kind, v: number[]) {
      if (terminal.form) return;
      if (kind === 'inspect' && terminal.kind !== 'rigging') {
        terminal.kind = 'rigging';
        if (!terminal.rows.rigging) await this.loadRows(terminal, 'rigging');
      }
      if (kind === 'inspect' || kind === 'remove' || kind === 'unlinkRecord') {
        terminal.uid = null;
        terminal.bindings = [];
      }
      const rows = terminal.rows[terminal.kind] ?? [];
      if (['inspect', 'remove', 'edit', 'unlinkRecord', 'link'].includes(kind) && !this.selectedRow(terminal) && rows.length) {
        terminal.selection = { kind: terminal.kind, id: rows[(v[3] ?? 0) % rows.length]!.id };
      }
      if (kind === 'link' && !terminal.uid) {
        const pool = this.uidPool;
        terminal.uid = pool[(v[4] ?? 0) % pool.length]!;
        await this.loadBindings(terminal);
      }
      const row = this.selectedRow(terminal);
      if (kind === 'remove' && row) await this.run(this.terminals.indexOf(terminal), 'edit', v);
    }

    async run(t: number, kind: Kind, v: number[]): Promise<boolean> {
      const terminal = this.terminals[t]!;
      const row = this.selectedRow(terminal);
      const recordMode = !terminal.form && !terminal.uid && row !== null;
      const pick = <T>(list: T[], i: number): T => list[(v[i] ?? 0) % list.length]!;
      switch (kind) {
        case 'tab': {
          terminal.kind = pick(web.TAG_DESK_KINDS, 1);
          terminal.form = null;
          if (!terminal.rows[terminal.kind]) await this.loadRows(terminal, terminal.kind);
          return true;
        }
        case 'reload':
          terminal.options = await this.fetchOptions();
          await this.refresh(terminal);
          return true;
        case 'read':
          if (terminal.form) return false;
          terminal.uid = pick(this.uidPool, 1);
          await this.loadBindings(terminal);
          return true;
        case 'clear':
          if (terminal.form || !terminal.uid) return false;
          terminal.uid = null;
          terminal.bindings = [];
          return true;
        case 'select': {
          const rows = terminal.rows[terminal.kind] ?? [];
          if (!rows.length) return false;
          terminal.selection = { kind: terminal.kind, id: pick(rows, 1).id };
          terminal.form = null;
          return true;
        }
        case 'new': {
          const values = web.emptyRecord(terminal.kind);
          terminal.form = { kind: terminal.kind, id: null, values, opened: { ...values } };
          // 必須欄は打ち込んでから保存する。
          for (const f of web.FORM_FIELDS[terminal.kind]) {
            if (f.required) values[f.key] = this.typed(terminal, f, f.key === CODE_KEY[terminal.kind] ? ((v[1] ?? 0) % 4 === 0 ? 1 : 0) : 0);
          }
          return true;
        }
        case 'edit': {
          if (!recordMode) return false;
          const values = web.emptyRecord(terminal.kind);
          for (const key of Object.keys(values)) values[key] = row.record[key] == null ? '' : String(row.record[key]);
          terminal.form = { kind: terminal.kind, id: row.id, values, opened: { ...values } };
          return true;
        }
        case 'type': {
          if (!terminal.form) return false;
          const field = pick(web.FORM_FIELDS[terminal.form.kind], 1);
          terminal.form.values = web.changeRecordField(terminal.form.kind, terminal.options, terminal.form.values, field.key, this.typed(terminal, field, v[2] ?? 0));
          return true;
        }
        case 'save':
          return terminal.form ? this.save(terminal) : false;
        case 'cancel':
          if (!terminal.form) return false;
          terminal.form = null;
          return true;
        case 'remove': {
          const id = terminal.form?.id;
          if (!id) return false;
          const deskKind = terminal.form!.kind;
          const entry = this.records.get(id);
          const res = await call('DELETE', `/kiosk/tag-desk/${PATHS[deskKind]}/${id}`);
          let expected: number[] = [];
          if (!entry) expected = [404];
          else if (entry.loan && (deskKind === 'employee' || deskKind === 'item')) expected = [400];
          else if (entry.inspections > 0) expected = [400, 409];
          else if (entry.loan && res.statusCode >= 400) expected = [400, 409];
          if (!this.judge(res, expected, '削除')) return true;
          stats.saves += 1;
          if (entry!.loan) this.known('L', `${deskKind}|${id}`);
          this.records.delete(id);
          terminal.form = null;
          terminal.selection = null;
          await this.refresh(terminal);
          return true;
        }
        case 'link': {
          if (terminal.form || !terminal.uid || terminal.bindings.length > 0 || !row) return false;
          const uid = terminal.uid;
          const deskKind = terminal.kind;
          const replace = (deskKind === 'employee' || deskKind === 'item') && row.tags.length > 0;
          const entry = this.records.get(row.id);
          const single = deskKind === 'employee' || deskKind === 'item';
          const expected = this.usedBy(uid) ? [409] : !entry ? [404] : single && entry.tags.length && !replace ? [409] : [];
          const res = await call('POST', '/kiosk/tag-desk/bindings', { kind: deskKind, targetId: row.id, uid, replace });
          if (!this.judge(res, expected, 'タグを付ける')) return true;
          stats.saves += 1;
          let bindingId = row.id;
          if (deskKind === 'instrument') bindingId = (await db.measuringInstrumentTag.findUniqueOrThrow({ where: { rfidTagUid: uid } })).id;
          if (deskKind === 'rigging') bindingId = (await db.riggingGearTag.findUniqueOrThrow({ where: { rfidTagUid: uid } })).id;
          if (single && entry!.tags.length) {
            const old = entry!.tags[0]!.uid;
            if (old !== row.tags[0]?.uid) this.known('E', `${row.id}|${old}`);
            this.events.push(`${old}|UNLINK|${deskKind}|${row.id}`);
            entry!.tags = [];
          }
          entry!.tags.push({ bindingId, uid });
          this.events.push(`${uid}|LINK|${deskKind}|${row.id}`);
          await this.refresh(terminal);
          return true;
        }
        case 'unlinkBinding': {
          if (terminal.form || !terminal.uid || !terminal.bindings.length) return false;
          const binding = pick(terminal.bindings, 1);
          await this.unlink(terminal, binding.kind, binding.bindingId, terminal.uid);
          return true;
        }
        case 'unlinkRecord': {
          if (!recordMode || !row.tags.length) return false;
          const tag = pick(row.tags, 1);
          await this.unlink(terminal, terminal.kind, tag.bindingId, tag.uid);
          return true;
        }
        case 'inspect': {
          if (!recordMode || terminal.kind !== 'rigging') return false;
          if (!terminal.rows.employee) await this.loadRows(terminal, 'employee');
          const employees = terminal.rows.employee!;
          if (!employees.length) return false;
          const employeeId = pick(employees, 1).id;
          const res = await call('POST', '/rigging-inspection-records', {
            riggingGearId: row.id, employeeId, result: pick(['PASS', 'FAIL'], 2), notes: null, inspectedAt: new Date().toISOString(),
          });
          const gear = this.records.get(row.id);
          const employee = this.records.get(employeeId);
          if (!this.judge(res, gear && employee ? [] : [404], '点検の記録')) return true;
          stats.saves += 1;
          gear!.inspections += 1;
          employee!.inspections += 1;
          return true;
        }
      }
    }

    async verify() {
      const ids = [...this.mine];
      const where = { where: { id: { in: ids } } };
      const actual: Array<{ id: string; record: Rec; tags: string[] }> = [];
      for (const e of await db.employee.findMany(where)) actual.push({ id: e.id, record: dbRecord('employee', e), tags: e.nfcTagUid ? [e.nfcTagUid] : [] });
      for (const i of await db.item.findMany(where)) actual.push({ id: i.id, record: dbRecord('item', i), tags: i.nfcTagUid ? [i.nfcTagUid] : [] });
      for (const m of await db.measuringInstrument.findMany({ ...where, include: { tags: true } })) {
        actual.push({ id: m.id, record: dbRecord('instrument', m), tags: m.tags.map((x) => x.rfidTagUid) });
      }
      for (const r of await db.riggingGear.findMany({ ...where, include: { tags: true } })) {
        actual.push({ id: r.id, record: dbRecord('rigging', r), tags: r.tags.map((x) => x.rfidTagUid) });
      }
      const sort = <T extends { id: string }>(list: T[]) => list.sort((a, b) => a.id.localeCompare(b.id));
      expect(
        sort(actual.map((a) => ({ id: a.id, record: a.record }))),
        '決まりA[登録内容が操作と違う]'
      ).toEqual(sort([...this.records].map(([id, e]) => ({ id, record: e.record }))));
      expect(
        sort(actual.map((a) => ({ id: a.id, tags: a.tags.sort() }))),
        '決まりB[タグの紐づけが操作と違う]'
      ).toEqual(sort([...this.records].map(([id, e]) => ({ id, tags: e.tags.map((x) => x.uid).sort() }))));
      const machine = await db.machineNfcTag.findMany({ where: { uid: { startsWith: this.g } } });
      expect(machine.map((m) => m.uid).sort(), '決まりB[加工機のタグが操作と違う]').toEqual(this.machineTags.map((x) => x.uid).sort());
      const events = await db.nfcTagBindingEvent.findMany({ where: { uid: { startsWith: this.g } } });
      expect(events.map((e) => `${e.uid}|${e.action}|${e.targetKind}|${e.targetId}`).sort(), '決まりD[紐づけの履歴が操作と違う]').toEqual([...this.events].sort());
    }

    async step([kind, values]: Step) {
      const t = (values[0] ?? 0) % 2;
      this.executed.push([kind, values]);
      // 実行できなくても、行を開くなど端末の状態を変えた手順は、流し直しのために残す。
      const before = JSON.stringify(this.terminals);
      await this.navigate(this.terminals[t]!, kind, values);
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

  // 値: [端末, 選ぶ物, 値]。tab の選ぶ物は 0社員 1工具 2計測機器 3吊具。read の選ぶ物はタグの番号。
  const FIXED: Array<{ name: string; stage: number; steps: Step[]; known?: string[] }> = [
    {
      name: 'タグを読んで付け、記録の欄から外す',
      stage: 0,
      steps: [['read', [0, 0]], ['select', [0, 0]], ['link', [0]], ['clear', [0]], ['unlinkRecord', [0, 0]]],
    },
    {
      name: '新しく登録して直し、削除する',
      stage: 0,
      steps: [['tab', [0, 2]], ['new', [0, 1]], ['save', [0]], ['edit', [0]], ['save', [0]], ['edit', [0]], ['remove', [0]]],
    },
    {
      name: '古い画面で付け替えると、注意書きと違うタグが外れる',
      stage: 0,
      // 端末0がタグ付きの社員0を読み込んだ後、端末1が別のタグへ付け替える。端末0の注意書きは古いまま。
      steps: [
        ['read', [1, 0]], ['select', [1, 0]], ['link', [1]],
        ['reload', [0]], ['select', [0, 0]],
        ['clear', [1]], ['unlinkRecord', [1, 0]], ['read', [1, 1]], ['link', [1]],
        ['read', [0, 2]], ['link', [0]],
      ],
      known: ['E'],
    },
    {
      name: '古い画面の「外す」は、付け替え後のタグを外す',
      stage: 1,
      steps: [
        ['select', [0, 0]],
        ['select', [1, 0]], ['unlinkRecord', [1, 0]], ['read', [1, 4]], ['link', [1]],
        ['unlinkRecord', [0, 0]],
      ],
      known: ['F'],
    },
    {
      name: '開いたままの入力欄を保存すると、ほかの端末の変更が戻る',
      stage: 0,
      steps: [['select', [0, 0]], ['select', [1, 0]], ['edit', [0]], ['edit', [1]], ['type', [1, 1, 0]], ['save', [1]], ['save', [0]]],
      known: ['S'],
    },
    {
      name: '計測機器を登録済みの管理番号で登録する',
      stage: 0,
      steps: [['tab', [0, 2]], ['new', [0, 4]], ['save', [0]]],
      known: ['M'],
    },
    {
      name: '点検記録のある吊具と社員は削除できない',
      stage: 0,
      steps: [
        ['tab', [0, 3]], ['select', [0, 0]], ['inspect', [0, 0, 0]], ['edit', [0]], ['remove', [0]], ['cancel', [0]],
        ['tab', [0, 0]], ['select', [0, 0]], ['edit', [0]], ['remove', [0]],
      ],
    },
    {
      name: '持出中の計測機器を削除する',
      stage: 2,
      steps: [['tab', [0, 2]], ['select', [0, 0]], ['edit', [0]], ['remove', [0]]],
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
      for (const rule of known) expect(added).toContain(rule);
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

  // 状態の列挙が増えたら、画面の選択肢（tagDeskModel）との食い違いに気づけるようにする。
  it('画面の状態の選択肢は、DB の状態と同じ', () => {
    const values = (kind: DeskKind) =>
      web.FORM_FIELDS[kind].find((f) => f.key === 'status')!.options!({ divisions: [], sections: [], departments: [], genres: [], positions: [] }, {}).map((o) => o.value).sort();
    expect(values('employee')).toEqual(Object.values(EmployeeStatus).sort());
    expect(values('item')).toEqual(Object.values(ItemStatus).sort());
    expect(values('instrument')).toEqual(Object.values(MeasuringInstrumentStatus).sort());
    expect(values('rigging')).toEqual(Object.values(RiggingStatus).sort());
  });
});
