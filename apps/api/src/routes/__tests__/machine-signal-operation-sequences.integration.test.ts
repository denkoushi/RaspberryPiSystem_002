/**
 * 設備稼働の管理画面（/admin/machine-signal）の、操作の組み合わせ点検。
 * 2人の利用者（管理者と責任者）が、それぞれ前に読んだセンサー一覧・開いたままの編集欄・判定の設定の下書きを持ち、
 * 画面で押せる操作だけをランダムに並べて本物の API と DB へ送り、独立した模型と照らす。
 *
 * 画面にない送り方: なし。端末の状態は画面（MachineSignalAdminPage / SensorEditor / ThresholdPanel / ImportSheet）を
 * まねた物で、画面そのものは動かさない。保存ボタンが押せない状態では送らない。フォルダの取り込みは1ファイルずつ送る。
 * 未確認: キオスクの画面（/kiosk/machine-signal。見るだけで、固定表示は端末の中だけ）と日・期間・推移の集計値、
 * 管理画面の上段の取り込み状況と取り込み履歴の表示、該当台数の表示、「今すぐ確認」（Gmail 取り込み）、
 * 50件を超えるまとめ送り、閲覧だけの権限、同時（並行）の送信、絞り込み・並び順。
 */
import { randomUUID } from 'node:crypto';

import multipart from '@fastify/multipart';
import * as fc from 'fast-check';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

import type { MachineSignalSettingsConfig } from '@prisma/client';
import type { AsyncCommand } from 'fast-check';

const positive = (raw: string | undefined, fallback: number) => {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};
const SEED = positive(process.env.MACHINE_SIGNAL_SEQUENCE_SEED, 20270102);
const RUNS = positive(process.env.MACHINE_SIGNAL_SEQUENCE_RUNS, 100);
const MAX_COMMANDS = positive(process.env.MACHINE_SIGNAL_SEQUENCE_MAX_COMMANDS, 30);
const TIME_LIMIT_MS = positive(process.env.MACHINE_SIGNAL_SEQUENCE_TIME_LIMIT_MS, 240_000);

const KINDS = ['reload', 'open', 'toggle', 'pickTodo', 'clear', 'field', 'override', 'save', 'threshold', 'night', 'saveSettings', 'import'] as const;
type Kind = (typeof KINDS)[number];
const WEIGHTS: Record<Kind, number> = {
  reload: 2, open: 4, toggle: 3, pickTodo: 1, clear: 1, field: 8, override: 3, save: 6, threshold: 4, night: 2, saveSettings: 3, import: 3,
};
type Step = [Kind, number[]];
const REPLAY: Array<{ id: string; steps: Step[] }> | undefined = process.env.MACHINE_SIGNAL_SEQUENCE_REPLAY
  ? JSON.parse(process.env.MACHINE_SIGNAL_SEQUENCE_REPLAY)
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
  P: '決まりP[電力の欄が数として読めないと、エラーなしで空として保存される]',
  T: '決まりT[判定の欄が無効な入力のままでも、エラーなしで前の値が保存される]',
  S: '決まりS[開いたままの編集欄の保存で、ほかの端末の変更が戻る]',
} as const;

/** 入力欄の単位（ThresholdPanel の SCALE。画面は公開していない）。 */
const SCALE = {
  shortStopMaxSeconds: 60,
  longStopMinSeconds: 60,
  shortStopCountForHint: 1,
  alarmSecondsForHint: 60,
  alarmCountForHint: 1,
  barelyRanMaxSeconds: 60,
  goodRunMinSeconds: 3_600,
  worseningPercent: 1,
} as const;
type ThresholdKey = keyof typeof SCALE;
const THRESHOLD_KEYS = Object.keys(SCALE) as ThresholdKey[];
type Thresholds = Record<ThresholdKey, number>;
const LAMPS = ['112', '211', '121', '214', '411'];
const DATES = ['2026/12/30', '2026/12/31'];

type Category = string;
type Sensor = {
  signalNo: number;
  sourceMachineName: string;
  resourceCd: string | null;
  displayName: string | null;
  site: string | null;
  kind: string;
  hidden: boolean;
  plannedStartMinute: number | null;
  plannedEndMinute: number | null;
  runningKw: number | null;
  idleKw: number | null;
  categoryOverrides: Record<string, Category>;
};
type Listed = Sensor & { latestReportDate: string | null; lampPatterns: Array<{ pattern: string; autoCategory: Category }> };
type Settings = { nightStartMinute: number; thresholds: Thresholds; updatedAt: string | null; updatedBy: string | null };
type Form = {
  displayName: string;
  resourceCd: string;
  site: string;
  kind: string;
  hidden: boolean;
  planMode: 'all' | 'set';
  from: string;
  to: string;
  runningKw: string;
  idleKw: string;
  overrides: Record<string, Category>;
};
type Bulk = { site: string | null; kind: string | null; hidden: boolean | null; planMode: 'all' | 'set' | null; from: string; to: string };
type Terminal = {
  token: string;
  username: string;
  list: Listed[];
  selected: number[];
  editor: { signalNo: number; form: Form; opened: Form } | null;
  bulk: Bulk;
  settings: Settings | null;
  draft: Thresholds;
  night: string;
  typed: Partial<Record<ThresholdKey, string>>;
};

const emptyBulk = (): Bulk => ({ site: null, kind: null, hidden: null, planMode: null, from: '08:00', to: '20:00' });
const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('設備稼働の操作の並び', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  let db: typeof import('../../lib/prisma.js').prisma;
  let settingsService: typeof import('../../services/machine-signal/machine-signal-settings.service.js');
  let metrics: typeof import('../../services/machine-signal/signal-metrics.js');
  let categories: Category[];
  let normalizeName: typeof import('../../services/production-schedule/machine-name-compare.js').normalizeMachineNameForCompare;
  let web: {
    minuteToTimeText(minute: number | null): string;
    timeTextToMinute(text: string): number | null;
    numberOrNull(text: string): number | null;
  };
  let app: ReturnType<typeof Fastify>;
  const users: Array<{ id: string; token: string; username: string }> = [];
  let originalSettings: MachineSignalSettingsConfig | null = null;
  let generation = 0;
  const BASE_SIGNAL = 60_000 + (Date.now() % 3_000) * 10;
  const stats = { runs: 0, saves: 0, commands: {} as Record<string, number>, refused: 0, known: {} as Record<string, number> };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../lib/prisma.js'));
    settingsService = await import('../../services/machine-signal/machine-signal-settings.service.js');
    metrics = await import('../../services/machine-signal/signal-metrics.js');
    categories = (await import('../../services/machine-signal/signal-report.types.js')).SIGNAL_CATEGORIES.filter((c) => c !== 'NO_RECORD');
    ({ normalizeMachineNameForCompare: normalizeName } = await import('../../services/production-schedule/machine-name-compare.js'));
    const model = `${process.cwd()}/../web/src/features/machine-signal/machineSignalAdminModel.ts`;
    web = (await import(/* @vite-ignore */ model)) as typeof web;
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerMachineSignalRoutes } = await import('../machine-signal/index.js');
    const helpers = await import('./helpers.js');
    app = Fastify();
    registerErrorHandler(app);
    await app.register(multipart);
    registerMachineSignalRoutes(app);
    for (const role of ['ADMIN', 'MANAGER'] as const) {
      const user = await helpers.createTestUser(role);
      users.push({ id: user.user.id, token: user.token, username: user.user.username });
    }
    originalSettings = await db.machineSignalSettingsConfig.findUnique({ where: { key: settingsService.MACHINE_SIGNAL_SETTINGS_KEY } });
  }, 60000);

  afterAll(async () => {
    if (originalSettings) {
      const { thresholds, ...rest } = originalSettings;
      await db.machineSignalSettingsConfig.deleteMany({ where: { key: originalSettings.key } });
      await db.machineSignalSettingsConfig.create({ data: { ...rest, thresholds: thresholds ?? {} } });
    }
    await db?.authSession.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } });
    await db?.user.deleteMany({ where: { id: { in: users.map((u) => u.id) } } });
    await app?.close();
    await db?.$disconnect();
    process.env.DATABASE_URL = originalDatabaseUrl;
  }, 60000);

  const call = (method: 'GET' | 'PUT', path: string, token: string, payload?: object) =>
    app.inject({
      method,
      url: `/machine-signal${path}`,
      headers: { authorization: `Bearer ${token}` },
      ...(payload === undefined ? {} : { payload }),
    });

  const upload = (token: string, fileName: string, content: string) => {
    const boundary = `----opseq${randomUUID()}`;
    return app.inject({
      method: 'POST',
      url: '/machine-signal/import',
      headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${fileName}"\r\nContent-Type: text/csv\r\n\r\n${content}\r\n--${boundary}--\r\n`,
    });
  };

  const csv = (date: string, machine: string, lamps: string[]) =>
    [
      `日報データ,${date}, ${machine},,,,,,,`,
      'カウント 08:00,,,,,,,,,',
      ...lamps.map((l, i) => `${date} ${8 + i}:00:00,${date} ${9 + i}:00:00,3600,${l[0]},${l[1]},${l[2]},,,,x:状態${l}`),
      '',
    ].join('\r\n');

  class Screens {
    executed: Step[] = [];
    outcomes = '';
    nos: number[] = [];
    sensors = new Map<number, Sensor>();
    /** `番号|日付` → 日報の機械名とランプの組み合わせ */
    reports = new Map<string, { machine: string; lamps: string[] }>();
    settings: Settings | null = null;
    terminals: Terminal[] = [];
    knownSeen = new Set<string>();
    constructor(readonly stage: number) {}

    async setup() {
      generation += 1;
      this.nos = [0, 1, 2].map((i) => BASE_SIGNAL + ((generation * 3 + i) % 30_000));
      await db.machineSignalSettingsConfig.deleteMany({ where: { key: settingsService.MACHINE_SIGNAL_SETTINGS_KEY } });
      await this.removeSensors();
      for (const i of [0, 1]) await this.importReport(users[0]!.token, this.nos[i]!, DATES[0]!, 'M-A', [LAMPS[i]!, LAMPS[2]!], false);
      if (this.stage >= 1) {
        const preset = { site: '第1', runningKw: 5, idleKw: 1 };
        await db.machineSignalSensor.update({ where: { signalNo: this.nos[0]! }, data: preset });
        Object.assign(this.sensors.get(this.nos[0]!)!, preset);
      }
      for (const t of [0, 1]) {
        const terminal: Terminal = {
          token: users[t]!.token, username: users[t]!.username, list: [], selected: [], editor: null, bulk: emptyBulk(),
          settings: null, draft: { ...metrics.DEFAULT_SIGNAL_THRESHOLDS }, night: '', typed: {},
        };
        this.terminals[t] = terminal;
        await this.load(terminal);
      }
    }

    async removeSensors() {
      await db.machineSignalDailyReport.deleteMany({ where: { signalNo: { in: this.nos } } });
      await db.machineSignalSensor.deleteMany({ where: { signalNo: { in: this.nos } } });
    }

    async cleanup() {
      await this.removeSensors();
      await db.machineSignalSettingsConfig.deleteMany({ where: { key: settingsService.MACHINE_SIGNAL_SETTINGS_KEY } });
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

    listedModel(): Listed[] {
      return [...this.sensors.values()]
        .sort((a, b) => a.signalNo - b.signalNo)
        .map((sensor) => {
          const date = DATES.filter((d) => this.reports.has(`${sensor.signalNo}|${d}`)).at(-1);
          const lamps = date ? [...new Set(this.reports.get(`${sensor.signalNo}|${date}`)!.lamps)].sort() : [];
          return {
            ...sensor,
            latestReportDate: date ? date.replaceAll('/', '-') : null,
            lampPatterns: lamps.map((l) => ({
              pattern: l,
              autoCategory: metrics.classifySignalLamps(...(l.split('').map(Number) as [0, 0, 0])),
            })),
          };
        });
    }

    /** 画面の読み直し。設定が前に読んだ物と違えば下書きを作り直し、入力欄は下書きの値に戻る。 */
    async load(terminal: Terminal) {
      const res = await call('GET', '/sensors', terminal.token);
      expect(res.statusCode, `決まりZ[センサー一覧の取得が失敗] ${res.body}`).toBe(200);
      const list = (res.json() as { sensors: Array<Listed & Record<string, unknown>> }).sensors
        .filter((s) => this.nos.includes(s.signalNo))
        .map(({ latestSegments: _segments, lampPatterns, ...rest }) => ({
          ...rest,
          lampPatterns: lampPatterns.map(({ pattern, autoCategory }) => ({ pattern, autoCategory })),
        })) as Listed[];
      expect(list, '決まりR[センサー一覧が登録内容と違う]').toEqual(this.listedModel());
      terminal.list = list;
      const settings = await call('GET', '/settings', terminal.token);
      expect(settings.statusCode, `決まりZ[設定の取得が失敗] ${settings.body}`).toBe(200);
      const actual = (settings.json() as { settings: Settings }).settings;
      expect(actual, '決まりR2[判定の設定が登録内容と違う]').toEqual(
        this.settings ?? {
          nightStartMinute: settingsService.DEFAULT_NIGHT_START_MINUTE,
          thresholds: metrics.DEFAULT_SIGNAL_THRESHOLDS,
          updatedAt: null,
          updatedBy: null,
        }
      );
      this.applySettings(terminal, actual);
      terminal.typed = {};
    }

    applySettings(terminal: Terminal, settings: Settings) {
      if (JSON.stringify(terminal.settings) === JSON.stringify(settings)) return;
      terminal.settings = settings;
      terminal.draft = { ...settings.thresholds };
      terminal.night = web.minuteToTimeText(settings.nightStartMinute);
    }

    close(terminal: Terminal) {
      terminal.selected = [];
      terminal.editor = null;
      terminal.bulk = emptyBulk();
    }

    select(terminal: Terminal, selected: number[]) {
      this.close(terminal);
      terminal.selected = selected;
      const sensor = selected.length === 1 ? terminal.list.find((s) => s.signalNo === selected[0]) : undefined;
      if (!sensor) return;
      const form: Form = {
        displayName: sensor.displayName ?? '',
        resourceCd: sensor.resourceCd ?? '',
        site: sensor.site ?? '',
        kind: sensor.kind,
        hidden: sensor.hidden,
        planMode: sensor.plannedStartMinute === null ? 'all' : 'set',
        from: web.minuteToTimeText(sensor.plannedStartMinute) || '08:00',
        to: web.minuteToTimeText(sensor.plannedEndMinute) || '20:00',
        runningKw: sensor.runningKw === null ? '' : String(sensor.runningKw),
        idleKw: sensor.idleKw === null ? '' : String(sensor.idleKw),
        overrides: { ...sensor.categoryOverrides },
      };
      terminal.editor = { signalNo: sensor.signalNo, form, opened: structuredClone(form) };
    }

    async importReport(token: string, signalNo: number, date: string, machine: string, lamps: string[], broken: boolean) {
      const fileName = `DailySummary_Signal${signalNo}_${date.replaceAll('/', '')}.csv`;
      const res = await upload(token, fileName, broken ? 'x,y,z' : csv(date, machine, lamps));
      if (!this.judge(res, [], '日報の取り込み')) return;
      const run = (res.json() as { run: { status: string; importedCount: number; failedCount: number } }).run;
      expect([run.status, run.importedCount, run.failedCount], '決まりH[取り込みの件数が想定と違う]').toEqual(broken ? ['FAILED', 0, 1] : ['SUCCESS', 1, 0]);
      if (broken) return;
      this.reports.set(`${signalNo}|${date}`, { machine, lamps });
      const sensor = this.sensors.get(signalNo);
      if (sensor) sensor.sourceMachineName = machine;
      else {
        this.sensors.set(signalNo, {
          signalNo, sourceMachineName: machine, resourceCd: null, displayName: null, site: null, kind: 'MACHINE', hidden: false,
          plannedStartMinute: null, plannedEndMinute: null, runningKw: null, idleKw: null, categoryOverrides: {},
        });
      }
    }

    async saveSingle(terminal: Terminal): Promise<boolean> {
      const { signalNo, form, opened } = terminal.editor!;
      const set = form.planMode === 'set';
      if (set && (web.timeTextToMinute(form.from) === null || web.timeTextToMinute(form.to) === null)) return false;
      const toInput = (f: Form) => ({
        displayName: f.displayName.trim() || null,
        resourceCd: f.resourceCd.trim() || null,
        site: f.site.trim() || null,
        kind: f.kind,
        hidden: f.hidden,
        plannedStartMinute: f.planMode === 'set' ? web.timeTextToMinute(f.from) : null,
        plannedEndMinute: f.planMode === 'set' ? web.timeTextToMinute(f.to) : null,
        runningKw: web.numberOrNull(f.runningKw),
        idleKw: web.numberOrNull(f.idleKw),
        categoryOverrides: f.overrides,
      });
      const input = toInput(form);
      const tooLarge = [input.runningKw, input.idleKw].some((kw) => kw !== null && kw > 10_000);
      const res = await call('PUT', `/sensors/${signalNo}`, terminal.token, input);
      if (!this.judge(res, tooLarge ? [400] : [], '1台の保存')) return true;
      stats.saves += 1;
      const current = this.sensors.get(signalNo)!;
      const next: Sensor = { ...current, ...input, resourceCd: normalizeName(input.resourceCd) || null, categoryOverrides: { ...form.overrides } };
      for (const key of ['runningKw', 'idleKw'] as const) {
        if (form[key].trim() && input[key] === null) this.known('P', `${signalNo}|${key}`);
      }
      const before = toInput(opened);
      const stale = (Object.keys(input) as Array<keyof typeof input>).filter(
        (key) => JSON.stringify(input[key]) === JSON.stringify(before[key]) && JSON.stringify(next[key]) !== JSON.stringify(current[key])
      );
      if (stale.length) this.known('S', `${signalNo}|${stale.join()}`);
      this.sensors.set(signalNo, next);
      this.close(terminal);
      await this.load(terminal);
      return true;
    }

    async saveBulk(terminal: Terminal): Promise<boolean> {
      const bulk = terminal.bulk;
      const start = web.timeTextToMinute(bulk.from);
      const end = web.timeTextToMinute(bulk.to);
      if (bulk.planMode === 'set' && (start === null || end === null)) return false;
      const patch = {
        ...(bulk.site !== null ? { site: bulk.site || null } : {}),
        ...(bulk.kind !== null ? { kind: bulk.kind } : {}),
        ...(bulk.hidden !== null ? { hidden: bulk.hidden } : {}),
        ...(bulk.planMode === 'all' ? { planned: null } : bulk.planMode === 'set' ? { planned: { startMinute: start!, endMinute: end! } } : {}),
      };
      if (!Object.keys(patch).length) return false;
      const signalNos = [...terminal.selected];
      const res = await call('PUT', '/sensors/bulk', terminal.token, { signalNos, patch });
      if (!this.judge(res, [], 'まとめて保存')) return true;
      stats.saves += 1;
      expect((res.json() as { updated: number }).updated, '決まりH[まとめて保存の台数が違う]').toBe(signalNos.length);
      for (const signalNo of signalNos) {
        const sensor = this.sensors.get(signalNo)!;
        if (patch.site !== undefined) sensor.site = patch.site;
        if (bulk.kind !== null) sensor.kind = bulk.kind;
        if (bulk.hidden !== null) sensor.hidden = bulk.hidden;
        if (bulk.planMode !== null) {
          sensor.plannedStartMinute = bulk.planMode === 'set' ? start : null;
          sensor.plannedEndMinute = bulk.planMode === 'set' ? end : null;
        }
      }
      this.close(terminal);
      await this.load(terminal);
      return true;
    }

    async saveSettings(terminal: Terminal): Promise<boolean> {
      const night = web.timeTextToMinute(terminal.night);
      const draft = terminal.draft;
      this.close(terminal);
      if (night === null || draft.longStopMinSeconds <= draft.shortStopMaxSeconds) return false;
      const counts = [draft.shortStopCountForHint, draft.alarmCountForHint];
      const seconds = [draft.shortStopMaxSeconds, draft.longStopMinSeconds, draft.alarmSecondsForHint, draft.barelyRanMaxSeconds, draft.goodRunMinSeconds];
      const invalid =
        counts.some((n) => n < 1 || n > 10_000) || seconds.some((n) => n > 86_400) || draft.worseningPercent < 5 || draft.worseningPercent > 95;
      const res = await call('PUT', '/settings', terminal.token, { nightStartMinute: night, thresholds: draft });
      if (!this.judge(res, invalid ? [400] : [], '判定の設定の保存')) return true;
      stats.saves += 1;
      for (const key of THRESHOLD_KEYS) {
        const text = terminal.typed[key];
        if (text !== undefined && Math.round(Number(text) * SCALE[key]) !== draft[key]) this.known('T', key);
      }
      const saved = (res.json() as { settings: Settings }).settings;
      const opened = terminal.settings!;
      const current = this.settings ?? { nightStartMinute: settingsService.DEFAULT_NIGHT_START_MINUTE, thresholds: metrics.DEFAULT_SIGNAL_THRESHOLDS };
      const stale = THRESHOLD_KEYS.filter((k) => draft[k] === opened.thresholds[k] && draft[k] !== current.thresholds[k]).map(String);
      if (night === opened.nightStartMinute && night !== current.nightStartMinute) stale.push('night');
      if (stale.length) this.known('S', `settings|${stale.join()}`);
      this.settings = { nightStartMinute: night, thresholds: { ...draft }, updatedAt: saved.updatedAt, updatedBy: terminal.username };
      expect(saved, '決まりH[保存の応答が送った内容と違う]').toEqual(this.settings);
      this.applySettings(terminal, saved);
      terminal.typed = {};
      return true;
    }

    async run(t: number, kind: Kind, v: number[]): Promise<boolean> {
      const terminal = this.terminals[t]!;
      const pick = <T>(list: readonly T[], i: number): T => list[(v[i] ?? 0) % list.length]!;
      const sites = [...new Set(terminal.list.map((s) => s.site).filter((s): s is string => !!s))].sort();
      switch (kind) {
        case 'reload':
          this.close(terminal);
          await this.load(terminal);
          return true;
        case 'open':
          if (!terminal.list.length) return false;
          this.select(terminal, [pick(terminal.list, 1).signalNo]);
          return true;
        case 'toggle': {
          if (!terminal.list.length) return false;
          const { signalNo } = pick(terminal.list, 1);
          this.select(
            terminal,
            terminal.selected.includes(signalNo) ? terminal.selected.filter((n) => n !== signalNo) : [...terminal.selected, signalNo]
          );
          return true;
        }
        case 'pickTodo': {
          const todo = terminal.list.filter((s) => !s.site).map((s) => s.signalNo);
          if (!todo.length) return false;
          this.select(terminal, todo);
          return true;
        }
        case 'clear':
          if (!terminal.selected.length) return false;
          this.close(terminal);
          return true;
        case 'field': {
          const site = pick(['第1', '第2', ''], 2);
          const kindValue = pick(settingsService.MACHINE_SIGNAL_SENSOR_KINDS, 2);
          const hidden = (v[2] ?? 0) % 2 === 0;
          const planMode = pick(['all', 'set'] as const, 2);
          const time = pick(['08:00', '17:30', '00:00', ''], 2);
          const options = [...new Set([...sites, site])].filter(Boolean);
          if (terminal.editor) {
            const form = terminal.editor.form;
            const field = pick(['displayName', 'resourceCd', 'site', 'kind', 'hidden', 'planMode', 'from', 'to', 'runningKw', 'idleKw'] as const, 1);
            if (field === 'displayName') form.displayName = pick(['', ' 機械A ', '機械B'], 2);
            else if (field === 'resourceCd') form.resourceCd = pick(['', 'r-01', 'ＡＢ１２ '], 2);
            else if (field === 'site') form.site = site === form.site && options.includes(site) ? '' : site || form.site;
            else if (field === 'kind') form.kind = kindValue;
            else if (field === 'hidden') form.hidden = hidden;
            else if (field === 'planMode') form.planMode = planMode;
            else if (field === 'from' || field === 'to') {
              if (form.planMode !== 'set') return false;
              form[field] = time;
            } else form[field] = pick(['', '0', '3.5', '12', '-1', '3,5', '20000'], 2);
            return true;
          }
          if (terminal.selected.length < 2) return false;
          const bulk = terminal.bulk;
          const field = pick(['site', 'kind', 'hidden', 'planMode', 'from', 'to'] as const, 1);
          if (field === 'site') {
            if (!site) return false;
            bulk.site = site === bulk.site ? '' : site;
          } else if (field === 'kind') bulk.kind = kindValue;
          else if (field === 'hidden') bulk.hidden = hidden;
          else if (field === 'planMode') bulk.planMode = planMode;
          else {
            if (bulk.planMode !== 'set') return false;
            bulk[field] = time;
          }
          return true;
        }
        case 'override': {
          const editor = terminal.editor;
          const lamps = terminal.list.find((s) => s.signalNo === editor?.signalNo)?.lampPatterns;
          if (!editor || !lamps?.length) return false;
          const lamp = pick(lamps, 1);
          const category = pick(categories, 2);
          if (category === lamp.autoCategory) delete editor.form.overrides[lamp.pattern];
          else editor.form.overrides[lamp.pattern] = category;
          return true;
        }
        case 'save':
          if (terminal.editor) return this.saveSingle(terminal);
          return terminal.selected.length > 1 ? this.saveBulk(terminal) : false;
        case 'threshold': {
          const key = pick(THRESHOLD_KEYS, 1);
          const text = pick(['5', '30', '90', '200', '2000', '0', '', 'abc', '0.4', '20000'], 2);
          this.close(terminal);
          terminal.typed[key] = text;
          const value = Number(text);
          if (text.trim() !== '' && Number.isFinite(value) && value > 0) terminal.draft[key] = Math.round(value * SCALE[key]);
          return true;
        }
        case 'night':
          this.close(terminal);
          terminal.night = pick(['19:30', '22:00', '00:00', ''], 1);
          return true;
        case 'saveSettings':
          return this.saveSettings(terminal);
        case 'import':
          // 取り込みの画面を開くと編集欄は閉じ、送ったあとは一覧を読み直す。
          this.close(terminal);
          await this.importReport(
            terminal.token, pick(this.nos, 1), pick(DATES, 2), pick(['M-A', 'M-B'], 3), [pick(LAMPS, 4), pick(LAMPS, 5)], (v[3] ?? 0) % 6 === 5
          );
          await this.load(terminal);
          return true;
      }
    }

    async verify() {
      const rows = await db.machineSignalSensor.findMany({ where: { signalNo: { in: this.nos } }, orderBy: { signalNo: 'asc' } });
      expect(
        rows.map(({ createdAt: _created, updatedAt: _updated, ...rest }) => rest),
        '決まりA[センサーの設定が操作と違う]'
      ).toEqual([...this.sensors.values()].sort((a, b) => a.signalNo - b.signalNo));
      const reports = await db.machineSignalDailyReport.findMany({ where: { signalNo: { in: this.nos } } });
      expect(
        reports.map((r) => `${r.signalNo}|${r.reportDate.toISOString().slice(0, 10)}|${r.machineName}`).sort(),
        '決まりB[日報が操作と違う]'
      ).toEqual([...this.reports].map(([key, r]) => `${key.replaceAll('/', '-')}|${r.machine}`).sort());
      const row = await db.machineSignalSettingsConfig.findUnique({ where: { key: settingsService.MACHINE_SIGNAL_SETTINGS_KEY } });
      expect(row ? { nightStartMinute: row.nightStartMinute, thresholds: row.thresholds, updatedBy: row.updatedBy } : null, '決まりD[判定の設定が操作と違う]').toEqual(
        this.settings
          ? { nightStartMinute: this.settings.nightStartMinute, thresholds: this.settings.thresholds, updatedBy: this.settings.updatedBy }
          : null
      );
    }

    async step([kind, values]: Step) {
      const t = (values[0] ?? 0) % 2;
      this.executed.push([kind, values]);
      // 実行できなくても、行を開くなど端末の状態を変えた手順は、流し直しのために残す。
      const before = JSON.stringify(this.terminals);
      // 入力と保存が届きやすいように、編集欄が開いていなければ先に行を押す（どれも画面の操作）。
      const terminal = this.terminals[t]!;
      if ((kind === 'field' || kind === 'override') && !terminal.selected.length && terminal.list.length) {
        await this.run(t, 'open', values);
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

  // 値: [端末, 選ぶ物, 値, ...]。field の選ぶ物は欄（1台: 表示名0 資源CD1 工場2 … 稼働中の電力8）。
  const FIXED: Array<{ name: string; stage: number; steps: Step[]; known?: string[] }> = [
    {
      name: '1台の保存、まとめて保存、判定の保存、取り込み',
      stage: 0,
      steps: [
        ['open', [0, 0]], ['field', [0, 0, 1]], ['override', [0, 0, 2]], ['save', [0]], ['toggle', [0, 0]], ['toggle', [0, 1]],
        ['field', [0, 0, 0]], ['save', [0]], ['threshold', [0, 0, 0]], ['saveSettings', [0]], ['import', [0, 2, 1, 0, 1, 2]],
      ],
    },
    {
      name: '電力の欄に「-1」を入れて保存すると、前の値が消える',
      stage: 1,
      steps: [['open', [0, 0]], ['field', [0, 8, 4]], ['save', [0]]],
      known: ['P'],
    },
    {
      name: '判定の欄を0にして保存すると、前の値のまま保存される',
      stage: 0,
      steps: [['threshold', [0, 2, 5]], ['saveSettings', [0]]],
      known: ['T'],
    },
    {
      name: '開いたままの編集欄を保存すると、ほかの端末の変更が戻る',
      stage: 0,
      steps: [['open', [0, 0]], ['open', [1, 0]], ['field', [1, 0, 2]], ['save', [1]], ['save', [0]]],
      known: ['S'],
    },
    {
      name: '先に開いていた判定の設定を保存すると、ほかの端末の変更が戻る',
      stage: 0,
      steps: [['threshold', [1, 0, 1]], ['saveSettings', [1]], ['saveSettings', [0]]],
      known: ['S'],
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
          fc.asyncProperty(fc.nat(1), fc.commands(arbs, { maxCommands: MAX_COMMANDS, size: 'max' }), (stage, commands) => {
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
          for (const stage of [0, 1]) {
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
