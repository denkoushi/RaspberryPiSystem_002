/**
 * 「トルクレンチ」(管理の /admin/tools/torque-wrenches。タブは物理レンチ・型番・適合グループ)の操作の組み合わせ点検。
 * 管理画面を開いた2台(A=管理者、B=マネージャー)が同じ台帳を触る。
 * トレーニングと組立作業中のレンチの確認・接続は「組立」の画面なので、ここには含めない。
 *
 * 画面の模型: 端末ごとに、最後に取り直した3つの一覧・選んだレンチ・フォームに残る型番の選択を持ち、読み直すまで古い。
 * 画面と同じく、登録・変更が成功した時だけ一覧を取り直す。
 *
 * 見つけた不具合の決まり(COUNT_ONLY)は落とさず数える(どちらも TorqueWrenchesPage.tsx の作り):
 *   決まりF[画面に見えている型番で物理レンチを登録できる](選んでいた型番が利用停止になると、選択欄は別の型番を
 *     表示するが、送るのは停止した型番のままで断られる)
 *   決まりG[見えているチェックだけで適合グループを登録できる](チェックした型番が利用停止になると、チェック欄は
 *     消えるのに送る中身に残り、断られ続ける)
 *
 * 画面にない送り方:
 *   - 一覧は、その1通りで作った名前の行だけに絞る(画面は全件。型番の初期選択も絞った中の先頭)。
 *   - 最初の状態(型番・レンチ・グループ)は、画面と同じ API で先に作る。
 *
 * 未確認の範囲:
 *   - ブラウザそのもの(必須欄と数値欄の入力チェック、処理中のボタン無効、表示の文言と並び)。
 *   - 画面にボタンが無い変更(型番の型番名・測定範囲、レンチの名称・型番・製造番号・校正期限、グループの中身の編集)。
 *   - 未来日時の設定、適合グループの呼び径の長さが0以下、分解能が負の値。
 *   - 通信の失敗と返事の消失、閲覧権限(VIEWER)の画面、組立・トレーニング・点検画面への影響。
 *   - 同時に押すのは、同じ内容の型番・レンチ・グループの登録だけ。
 */
import { MeasuringInstrumentStatus } from '@prisma/client';
import { TORQUE_WRENCH_STORAGE_LOCATIONS, normalizeFastenerText } from '@raspi-system/shared-types';
import * as fc from 'fast-check';
import type { AsyncCommand } from 'fast-check';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TorqueUnitConverter } from '../../services/torque-wrenches/torque-unit-converter.js';
import { normalizeTorqueWrenchKey } from '../../services/torque-wrenches/torque-wrench-normalization.js';
import { TORQUE_WRENCH_SETTING_VERIFICATION_MODES } from '../../services/torque-wrenches/torque-wrench-setting-mode.policy.js';
import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

const positive = (raw: string | undefined, fallback: number) => {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};
const SEED = positive(process.env.TORQUE_WRENCH_SEQUENCE_SEED, 20270102);
const RUNS = positive(process.env.TORQUE_WRENCH_SEQUENCE_RUNS, 100);
const MAX_COMMANDS = positive(process.env.TORQUE_WRENCH_SEQUENCE_MAX_COMMANDS, 30);
const TIME_LIMIT_MS = positive(process.env.TORQUE_WRENCH_SEQUENCE_TIME_LIMIT_MS, 240_000);

const KINDS = [
  'reload', 'addModel', 'modelMode', 'toggleModel', 'chooseModel', 'addWrench', 'status', 'select', 'setting',
  'checkModel', 'addGroup', 'toggleGroup', 'bothModel', 'bothWrench', 'bothGroup'
] as const;
type Kind = (typeof KINDS)[number];
const WEIGHTS: Record<Kind, number> = {
  reload: 4, addModel: 5, modelMode: 2, toggleModel: 4, chooseModel: 2, addWrench: 6, status: 3, select: 4, setting: 6,
  checkModel: 5, addGroup: 4, toggleGroup: 2, bothModel: 1, bothWrench: 1, bothGroup: 1
};
type Step = [Kind, number[]];
const REPLAY: Array<{ id: string; steps: Step[] }> | undefined = process.env.TORQUE_WRENCH_SEQUENCE_REPLAY
  ? JSON.parse(process.env.TORQUE_WRENCH_SEQUENCE_REPLAY)
  : undefined;

const emit = (result: unknown) => process.stdout.write(`\nOPSEQ_RESULT ${JSON.stringify(result)}\n`);
const describeFailure = (error: unknown, steps: Step[]) => {
  const message = error instanceof Error ? error.message : String(error);
  const rule =
    message.match(/決まり[^[\s]*\[[^\]]+\]/)?.[0] ??
    message.split('\n')[0]!.replace(/[0-9a-f-]{8,}|\d+/gi, '#').slice(0, 120);
  return { rule, message: message.slice(0, 600), steps };
};
const isDefect = (error: unknown, steps: Step[]) =>
  steps.length > 0 &&
  error instanceof Error &&
  (['TypeError', 'RangeError', 'ReferenceError'].includes(error.name) || error.message.includes('決まり'));

const COUNT_ONLY = {
  F: '決まりF[画面に見えている型番で物理レンチを登録できる]',
  G: '決まりG[見えているチェックだけで適合グループを登録できる]'
};

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const PREFIX = `TWSEQ${Date.now().toString(36).toUpperCase()}`;

const STATUSES = Object.values(MeasuringInstrumentStatus);
/** [最小, 最大]。後ろの3つは画面から打てるが断られる値 */
const RANGES = [[10, 50], [10, 50], [1, 100], [10, 50], [1, 100], [50, 10], [10, 10], [-1, 10]] as const;
/** [下限, 規定, 上限, 単位] */
const SETTINGS = [
  [10, 30, 50, 'N·m'], [20, 25, 30, 'N·m'], [200, 300, 400, 'kgf·cm'], [5, 30, 40, 'N·m'], [30, 20, 40, 'N·m'],
  [10, 300, 600, 'kgf·cm']
] as const;

type ModelDto = {
  id: string; manufacturer: string; modelNumber: string; torqueMinNm: unknown; torqueMaxNm: unknown;
  resolutionNm: unknown; settingVerificationMode: string | null; isActive: boolean;
};
type SettingDto = {
  lowerLimit: unknown; nominalTorque: unknown; upperLimit: unknown; unit: string; lowerLimitNm: unknown;
  nominalTorqueNm: unknown; upperLimitNm: unknown; reason: string | null;
};
type WrenchDto = {
  id: string; modelId: string; serialNumber: string;
  measuringInstrument: {
    name: string; managementNumber: string; storageLocation: string | null;
    calibrationExpiryDate: string | Date | null; status: string;
  };
  settingHistories: SettingDto[];
};
type GroupDto = {
  id: string; name: string; nominalDiameter: string; boltLengthMm: unknown; material: string; strengthClass: string;
  isActive: boolean; models: Array<{ modelId: string }>;
};
type Lists = { models: ModelDto[]; wrenches: WrenchDto[]; groups: GroupDto[] };

/** 期待値の模型(本体と独立) */
type MModel = {
  manufacturer: string; modelNumber: string; min: number; max: number; resolution: number | null; mode: string;
  active: boolean;
};
type MSetting = { values: number[]; nm: number[]; unit: string; reason: string | null };
type MWrench = {
  modelId: string; serial: string; name: string; number: string; location: string; expiry: string | null;
  status: string; settings: MSetting[];
};
type MGroup = {
  name: string; diameter: string; length: number; material: string; strength: string; active: boolean; modelIds: string[];
};

const snapshot = ({ models, wrenches, groups }: Lists) => ({
  models: Object.fromEntries(models.map((m): [string, MModel] => [m.id, {
    manufacturer: m.manufacturer, modelNumber: m.modelNumber, min: Number(m.torqueMinNm), max: Number(m.torqueMaxNm),
    resolution: m.resolutionNm === null ? null : Number(m.resolutionNm), mode: m.settingVerificationMode!,
    active: m.isActive
  }])),
  wrenches: Object.fromEntries(wrenches.map((w): [string, MWrench] => [w.id, {
    modelId: w.modelId, serial: w.serialNumber, name: w.measuringInstrument.name,
    number: w.measuringInstrument.managementNumber, location: w.measuringInstrument.storageLocation!,
    expiry: w.measuringInstrument.calibrationExpiryDate
      ? new Date(w.measuringInstrument.calibrationExpiryDate).toISOString() : null,
    status: w.measuringInstrument.status,
    settings: w.settingHistories.map((x) => ({
      values: [x.lowerLimit, x.nominalTorque, x.upperLimit].map(Number),
      nm: [x.lowerLimitNm, x.nominalTorqueNm, x.upperLimitNm].map(Number), unit: x.unit, reason: x.reason
    }))
  }])),
  groups: Object.fromEntries(groups.map((g): [string, MGroup] => [g.id, {
    name: g.name, diameter: g.nominalDiameter, length: Number(g.boltLengthMm), material: g.material,
    strength: g.strengthClass, active: g.isActive, modelIds: g.models.map((x) => x.modelId).sort()
  }]))
});

/** 端末が開いている管理画面。読み直すまで古い。 */
type View = Lists & { selected: string; formModelId: string; checked: string[] };

type Fixed = { name: string; stage: number; steps: Step[]; known?: string[] };
const s = (kind: Kind, ...values: number[]): Step => [kind, values];
/** stage 0: 空 / 1: 型番・レンチ・グループが1件ずつ / 2: 2件ずつ */
const FIXED: Fixed[] = [
  {
    name: '型番・レンチ・設定・適合グループを登録し、状態を変える',
    stage: 0,
    steps: [s('addModel', 0), s('addWrench', 0), s('select', 0, 0), s('setting', 0, 0), s('setting', 0, 2),
      s('setting', 0, 3), s('checkModel', 0, 0), s('addGroup', 0), s('status', 0, 0, 3), s('toggleGroup', 0, 0),
      s('modelMode', 0, 0, 1), s('toggleModel', 0, 0), s('reload', 1)]
  },
  {
    name: '重複と、2台の同時登録',
    stage: 1,
    steps: [s('addModel', 0), s('addWrench', 1), s('bothModel', 0, 1, 3), s('bothWrench', 0, 2, 2),
      s('bothGroup', 0, 2), s('checkModel', 0, 0), s('addGroup', 0)]
  },
  {
    name: '選んでいた型番を別の端末が利用停止すると、物理レンチを登録できない',
    stage: 2,
    known: [COUNT_ONLY.F],
    steps: [s('reload', 0), s('toggleModel', 1, 0), s('toggleGroup', 0, 0), s('addWrench', 0, 3, 3)]
  },
  {
    name: 'チェックした型番を別の端末が利用停止すると、適合グループを登録できない',
    stage: 2,
    known: [COUNT_ONLY.G],
    steps: [s('reload', 0), s('checkModel', 0, 0), s('checkModel', 0, 1), s('toggleModel', 1, 0),
      s('toggleGroup', 0, 0), s('addGroup', 0, 2)]
  }
];

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('トルクレンチの操作の並び', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  let db: typeof import('../../lib/prisma.js').prisma;
  let app: ReturnType<typeof Fastify>;
  const users: Array<{ id: string; token: string }> = [];
  let generation = 0;
  const stats = { runs: 0, saves: 0, commands: {} as Record<string, number>, refused: 0, known: {} as Record<string, number> };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../lib/prisma.js'));
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerTorqueWrenchRoutes } = await import('../torque-wrenches/index.js');
    const helpers = await import('./helpers.js');
    app = Fastify();
    registerErrorHandler(app);
    await app.register(async (api: FastifyInstance) => registerTorqueWrenchRoutes(api), { prefix: '/api' });
    for (const role of ['ADMIN', 'MANAGER'] as const) {
      const user = await helpers.createTestUser(role);
      users.push({ id: user.user.id, token: user.token });
    }
  }, 60000);

  afterAll(async () => {
    if (db && users.length > 0) {
      const profile = { serialNumber: { startsWith: PREFIX } };
      await db.torqueWrenchSettingHistory.deleteMany({ where: { torqueWrenchProfile: profile } });
      await db.torqueWrenchCapabilityGroup.deleteMany({ where: { name: { startsWith: PREFIX } } });
      await db.torqueWrenchProfile.deleteMany({ where: profile });
      await db.measuringInstrument.deleteMany({ where: { managementNumber: { startsWith: PREFIX } } });
      await db.torqueWrenchModel.deleteMany({ where: { manufacturer: { startsWith: PREFIX } } });
      const userIds = users.map((u) => u.id);
      await db.authSession.deleteMany({ where: { userId: { in: userIds } } });
      await db.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await app?.close();
    await db?.$disconnect();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  }, 60000);

  function call(method: 'GET' | 'POST' | 'PUT', path: string, t: number, payload?: unknown) {
    return app.inject({
      method, url: `/api${path}`, headers: { authorization: `Bearer ${users[t]!.token}` },
      ...(payload === undefined ? {} : { payload: payload as object })
    });
  }
  type Response = Awaited<ReturnType<typeof call>>;

  class Screens {
    executed: Step[] = [];
    outcomes = '';
    views: View[] = [];
    models = new Map<string, MModel>();
    wrenches = new Map<string, MWrench>();
    groups = new Map<string, MGroup>();
    knownSeen = new Set<string>();
    /** この1通りで作る名前の頭 */
    g = '';

    constructor(readonly stage: number) {}

    async setup() {
      generation += 1;
      this.g = `${PREFIX}-${generation}-`;
      for (let i = 0; i < this.stage; i += 1) {
        const model = this.modelInput(i === 0 ? [0, 0, 0, 0] : [0, 1, 3, 2]);
        await this.expectModel(await call('POST', '/torque-wrench-models', 0, model), model);
        const modelId = [...this.models.keys()][i]!;
        const wrench = this.wrenchInput(modelId, [0, i * 2, i * 2, 0]);
        await this.expectWrench(await call('POST', '/torque-wrenches', 0, wrench), wrench);
        const group = this.groupInput([modelId], [0, i]);
        await this.expectGroup(await call('POST', '/torque-wrench-capability-groups', 0, group), group);
      }
      for (const t of [0, 1]) await this.open(t);
    }

    modelInput(v: number[]) {
      const range = RANGES[(v[3] ?? 0) % RANGES.length]!;
      return {
        manufacturer: this.g + ['東日', '東 日', 'ｔｏｎｅ', 'TONE'][(v[1] ?? 0) % 4],
        modelNumber: ['CEM-1', 'cem-1', 'ＣＥＭ－1', 'QL2', 'QL3', 'DB4'][(v[2] ?? 0) % 6]!,
        torqueMinNm: range[0],
        torqueMaxNm: range[1],
        resolutionNm: (v[4] ?? 0) % 2 === 1 ? 0.5 : null,
        settingVerificationMode: TORQUE_WRENCH_SETTING_VERIFICATION_MODES[(v[5] ?? 0) % 2]!
      };
    }

    wrenchInput(modelId: string, v: number[]) {
      const pick = (list: string[], n: number) => list[n % list.length]!;
      return {
        name: pick([`${this.g}レンチ`, `${this.g}レンチ`, `${this.g}予備`, '  '], v[3] ?? 0),
        managementNumber: pick([`${this.g}M1`, `${this.g}m1`, `${this.g}M2`, `${this.g}M3`, `${this.g}M4`, '  '], v[1] ?? 0),
        serialNumber: pick([`${this.g}S1`, `${this.g}s 1`, `${this.g}S2`, `${this.g}S3`, `${this.g}S4`, '  '], v[2] ?? 0),
        modelId,
        storageLocation: TORQUE_WRENCH_STORAGE_LOCATIONS[(v[4] ?? 0) % TORQUE_WRENCH_STORAGE_LOCATIONS.length]!,
        calibrationExpiryDate: (v[5] ?? 0) % 2 === 1 ? '2028-04-01' : null
      };
    }

    groupInput(modelIds: string[], v: number[]) {
      return {
        name: [`${this.g}G1`, `${this.g}G2`, `${this.g}G3`, `${this.g}G4`, '  '][(v[1] ?? 0) % 5]!,
        nominalDiameter: ['M10', 'm10', 'Ｍ８'][(v[2] ?? 0) % 3]!,
        boltLengthMm: [35, 40.5][(v[3] ?? 0) % 2]!,
        material: ['SCM435', 'scm435', 'SUS304'][(v[4] ?? 0) % 3]!,
        strengthClass: ['10.9', 'a2-70'][(v[5] ?? 0) % 2]!,
        modelIds
      };
    }

    /** 成功は status、断りは 400(重複は P2002)。成功なら true。 */
    expectResult(res: Response, ok: boolean, status: number, duplicate: boolean, what: string) {
      expect(res.statusCode, `決まりA[返事が模型どおり] ${what}: ${res.body.slice(0, 200)}`).toBe(ok ? status : 400);
      if (!ok) {
        stats.refused += 1;
        expect(res.json().errorCode === 'P2002', `決まりA[返事が模型どおり] ${what}の断り方: ${res.body.slice(0, 200)}`)
          .toBe(duplicate);
      } else stats.saves += 1;
      return ok;
    }

    modelProblem(input: ReturnType<Screens['modelInput']>) {
      const invalid = input.torqueMinNm < 0 || input.torqueMaxNm <= input.torqueMinNm;
      const key = (a: string, b: string) => `${normalizeTorqueWrenchKey(a)}|${normalizeTorqueWrenchKey(b)}`;
      const duplicate = !invalid && [...this.models.values()].some(
        (m) => key(m.manufacturer, m.modelNumber) === key(input.manufacturer, input.modelNumber)
      );
      return { ok: !invalid && !duplicate, duplicate };
    }

    noteModel(res: Response, input: ReturnType<Screens['modelInput']>) {
      this.models.set(res.json().model.id, {
        manufacturer: input.manufacturer.normalize('NFKC').trim(), modelNumber: input.modelNumber.normalize('NFKC').trim(),
        min: input.torqueMinNm, max: input.torqueMaxNm, resolution: input.resolutionNm,
        mode: input.settingVerificationMode, active: true
      });
    }

    async expectModel(res: Response, input: ReturnType<Screens['modelInput']>) {
      const { ok, duplicate } = this.modelProblem(input);
      if (this.expectResult(res, ok, 201, duplicate, '型番の登録')) this.noteModel(res, input);
      return ok;
    }

    wrenchProblem(input: ReturnType<Screens['wrenchInput']>) {
      const blank = [input.name, input.managementNumber, input.serialNumber].some((x) => !x.trim());
      const invalid = blank || !this.models.get(input.modelId)?.active;
      const duplicate = !invalid && [...this.wrenches.values()].some(
        (w) => w.number === input.managementNumber.normalize('NFKC').trim() ||
          normalizeTorqueWrenchKey(w.serial) === normalizeTorqueWrenchKey(input.serialNumber)
      );
      return { ok: !invalid && !duplicate, duplicate };
    }

    noteWrench(res: Response, input: ReturnType<Screens['wrenchInput']>) {
      const text = (x: string) => x.normalize('NFKC').trim();
      this.wrenches.set(res.json().torqueWrench.id, {
        modelId: input.modelId, serial: text(input.serialNumber), name: text(input.name),
        number: text(input.managementNumber), location: input.storageLocation,
        expiry: input.calibrationExpiryDate ? new Date(input.calibrationExpiryDate).toISOString() : null,
        status: 'AVAILABLE', settings: []
      });
    }

    async expectWrench(res: Response, input: ReturnType<Screens['wrenchInput']>) {
      const { ok, duplicate } = this.wrenchProblem(input);
      if (this.expectResult(res, ok, 201, duplicate, '物理レンチの登録')) this.noteWrench(res, input);
      return ok;
    }

    groupProblem(input: ReturnType<Screens['groupInput']>) {
      const invalid = !input.name.trim() || input.modelIds.some((id) => !this.models.get(id)?.active);
      const duplicate = !invalid && [...this.groups.values()].some((x) => x.name === input.name.normalize('NFKC').trim());
      return { ok: !invalid && !duplicate, duplicate };
    }

    noteGroup(res: Response, input: ReturnType<Screens['groupInput']>) {
      const text = (x: string) => normalizeFastenerText(x.normalize('NFKC').trim());
      this.groups.set(res.json().capabilityGroup.id, {
        name: input.name.normalize('NFKC').trim(), diameter: text(input.nominalDiameter), length: input.boltLengthMm,
        material: text(input.material), strength: text(input.strengthClass), active: true,
        modelIds: [...input.modelIds].sort()
      });
    }

    async expectGroup(res: Response, input: ReturnType<Screens['groupInput']>) {
      const { ok, duplicate } = this.groupProblem(input);
      if (this.expectResult(res, ok, 201, duplicate, '適合グループの登録')) this.noteGroup(res, input);
      return ok;
    }

    expected() {
      return {
        models: Object.fromEntries(this.models),
        wrenches: Object.fromEntries(this.wrenches),
        groups: Object.fromEntries(this.groups)
      };
    }

    /** 画面の取り直し(3つの一覧)。型番の選択は空の時だけ先頭の有効な型番になる。 */
    async reload(t: number, view: View) {
      const get = async (path: string, key: string) => {
        const res = await call('GET', `${path}?includeInactive=true`, t);
        expect(res.statusCode, `決まりA[返事が模型どおり] 一覧: ${res.body.slice(0, 200)}`).toBe(200);
        return res.json()[key];
      };
      view.models = ((await get('/torque-wrench-models', 'models')) as ModelDto[])
        .filter((x) => x.manufacturer.startsWith(this.g));
      view.wrenches = ((await get('/torque-wrenches', 'torqueWrenches')) as WrenchDto[])
        .filter((x) => x.serialNumber.startsWith(this.g));
      view.groups = ((await get('/torque-wrench-capability-groups', 'capabilityGroups')) as GroupDto[])
        .filter((x) => x.name.startsWith(this.g));
      view.formModelId ||= view.models.find((x) => x.isActive)?.id ?? '';
      expect(snapshot(view), '決まりI[一覧は利用停止・廃棄も含めて今の中身を出す]').toEqual(this.expected());
    }

    async open(t: number) {
      const view: View = { models: [], wrenches: [], groups: [], selected: '', formModelId: '', checked: [] };
      this.views[t] = view;
      await this.reload(t, view);
    }

    known(rule: string, detail: string) {
      if (this.knownSeen.has(`${rule}|${detail}`)) return;
      this.knownSeen.add(`${rule}|${detail}`);
      stats.known[rule] = (stats.known[rule] ?? 0) + 1;
    }

    async run(t: number, kind: Kind, v: number[]): Promise<boolean> {
      const view = this.views[t]!;
      const pick = <T>(list: T[], n: number): T | undefined => list[n % (list.length || 1)];
      const activeModels = view.models.filter((x) => x.isActive);
      switch (kind) {
        case 'reload':
          await this.open(t);
          return true;
        case 'addModel': {
          const input = this.modelInput(v);
          if (await this.expectModel(await call('POST', '/torque-wrench-models', t, input), input)) await this.reload(t, view);
          return true;
        }
        case 'modelMode':
        case 'toggleModel': {
          const row = pick(view.models, v[1] ?? 0);
          if (!row) return false;
          const change = kind === 'toggleModel'
            ? { isActive: !row.isActive }
            : { settingVerificationMode: TORQUE_WRENCH_SETTING_VERIFICATION_MODES[(v[2] ?? 0) % 2]! };
          // 同じ値を選び直しても画面は送らない
          if (kind === 'modelMode' && change.settingVerificationMode === row.settingVerificationMode) return false;
          const res = await call('PUT', `/torque-wrench-models/${row.id}`, t, change);
          this.expectResult(res, true, 200, false, '型番の変更');
          const model = this.models.get(row.id)!;
          if ('isActive' in change) model.active = change.isActive!;
          else model.mode = change.settingVerificationMode!;
          await this.reload(t, view);
          return true;
        }
        case 'chooseModel': {
          const model = pick(activeModels, v[1] ?? 0);
          if (!model) return false;
          view.formModelId = model.id;
          return true;
        }
        case 'addWrench': {
          if (!view.formModelId) return false;
          const input = this.wrenchInput(view.formModelId, v);
          const hidden = activeModels.length > 0 && !activeModels.some((x) => x.id === view.formModelId);
          const res = await call('POST', '/torque-wrenches', t, input);
          if (await this.expectWrench(res, input)) await this.reload(t, view);
          else if (hidden) {
            // 画面に出ている型番を送っていれば通ったはずの時だけ数える
            if (this.wrenchProblem({ ...input, modelId: activeModels[0]!.id }).ok) {
              this.known(COUNT_ONLY.F, `${t}:${view.formModelId}`);
            }
          }
          return true;
        }
        case 'status': {
          const row = pick(view.wrenches, v[1] ?? 0);
          const status = STATUSES[(v[2] ?? 0) % STATUSES.length]!;
          if (!row || row.measuringInstrument.status === status) return false;
          this.expectResult(await call('PUT', `/torque-wrenches/${row.id}`, t, { status }), true, 200, false, '状態の変更');
          this.wrenches.get(row.id)!.status = status;
          await this.reload(t, view);
          return true;
        }
        case 'select': {
          const row = pick(view.wrenches, v[1] ?? 0);
          if (!row) return false;
          view.selected = row.id;
          return true;
        }
        case 'setting': {
          const row = view.wrenches.find((x) => x.id === view.selected);
          if (!row) return false;
          const [lower, nominal, upper, unit] = SETTINGS[(v[1] ?? 0) % SETTINGS.length]!;
          const reason = (v[2] ?? 0) % 2 === 1 ? '点検の変更' : null;
          const wrench = this.wrenches.get(row.id)!;
          const model = this.models.get(wrench.modelId)!;
          const values = [lower, nominal, upper];
          const nm = values.map((x) => TorqueUnitConverter.toNewtonMetres(x, unit).toDecimalPlaces(6).toNumber());
          const ok = lower <= nominal && nominal <= upper && nm[0]! >= model.min && nm[2]! <= model.max;
          const res = await call('POST', `/torque-wrenches/${row.id}/settings`, t, {
            lowerLimit: lower, nominalTorque: nominal, upperLimit: upper, unit, reason
          });
          if (this.expectResult(res, ok, 201, false, '設定の追加')) {
            wrench.settings.unshift({ values, nm, unit, reason });
            await this.reload(t, view);
          }
          return true;
        }
        case 'checkModel': {
          const model = pick(activeModels, v[1] ?? 0);
          if (!model) return false;
          view.checked = view.checked.includes(model.id)
            ? view.checked.filter((id) => id !== model.id)
            : [...view.checked, model.id];
          return true;
        }
        case 'addGroup': {
          // 登録ボタンは、送る型番が0件なら押せない
          if (view.checked.length === 0) return false;
          const input = this.groupInput(view.checked, v);
          const visible = view.checked.filter((id) => activeModels.some((x) => x.id === id));
          const res = await call('POST', '/torque-wrench-capability-groups', t, input);
          if (await this.expectGroup(res, input)) await this.reload(t, view);
          else if (visible.length > 0 && visible.length < view.checked.length && this.groupProblem({ ...input, modelIds: visible }).ok) {
            this.known(COUNT_ONLY.G, `${t}:${view.checked.join()}`);
          }
          return true;
        }
        case 'toggleGroup': {
          const row = pick(view.groups, v[1] ?? 0);
          if (!row) return false;
          const res = await call('PUT', `/torque-wrench-capability-groups/${row.id}`, t, { isActive: !row.isActive });
          this.expectResult(res, true, 200, false, '適合グループの変更');
          this.groups.get(row.id)!.active = !row.isActive;
          await this.reload(t, view);
          return true;
        }
        case 'bothModel':
        case 'bothWrench':
        case 'bothGroup': {
          // 2台が同じ内容を同時に登録する。通るのは多くて片方。
          const modelId = pick([...this.models].filter(([, m]) => m.active), v[3] ?? 0)?.[0];
          if (kind !== 'bothModel' && !modelId) return false;
          if (kind === 'bothModel') {
            const input = this.modelInput(v);
            await this.both('/torque-wrench-models', input, this.modelProblem(input), (res) => this.noteModel(res, input));
          } else if (kind === 'bothWrench') {
            const input = this.wrenchInput(modelId!, v);
            await this.both('/torque-wrenches', input, this.wrenchProblem(input), (res) => this.noteWrench(res, input));
          } else {
            const input = this.groupInput([modelId!], v);
            await this.both('/torque-wrench-capability-groups', input, this.groupProblem(input), (res) => this.noteGroup(res, input));
          }
          return true;
        }
      }
    }

    async both(
      path: string, input: object, problem: { ok: boolean; duplicate: boolean }, note: (res: Response) => void
    ) {
      const responses = await Promise.all([call('POST', path, 0, input), call('POST', path, 1, input)]);
      const won = responses.findIndex((r) => r.statusCode === 201);
      expect(won >= 0, `決まりH[同時の登録は、正しい内容なら片方が通る]: ${responses[0]!.body.slice(0, 200)}`).toBe(problem.ok);
      if (won >= 0) {
        note(responses[won]!);
        stats.saves += 1;
      }
      for (const [t, res] of responses.entries()) {
        if (t !== won) this.expectResult(res, false, 201, problem.ok || problem.duplicate, '同時の登録');
        else await this.reload(t, this.views[t]!);
      }
    }

    /** DBが模型と同じで、常に成り立つ決まりを守っていること */
    async verify() {
      const models = await db.torqueWrenchModel.findMany({ where: { manufacturer: { startsWith: this.g } } });
      const wrenches = await db.torqueWrenchProfile.findMany({
        where: { serialNumber: { startsWith: this.g } },
        include: { measuringInstrument: true, settingHistories: { orderBy: [{ effectiveAt: 'desc' }, { createdAt: 'desc' }] } }
      });
      const groups = await db.torqueWrenchCapabilityGroup.findMany({
        where: { name: { startsWith: this.g } }, include: { models: true }
      });
      expect(snapshot({ models, wrenches, groups }), '決まりA[台帳が模型どおり]').toEqual(this.expected());
      expect(
        await db.measuringInstrument.count({ where: { managementNumber: { startsWith: this.g } } }),
        '決まりB[断られた登録は計測機器の台帳に残らない]'
      ).toBe(this.wrenches.size);
    }

    async step([kind, values]: Step) {
      const t = (values[0] ?? 0) % 2;
      this.executed.push([kind, values]);
      const ran = await this.run(t, kind, values);
      if (ran) {
        stats.commands[kind] = (stats.commands[kind] ?? 0) + 1;
        await this.verify();
      } else {
        this.executed.pop();
      }
      this.outcomes += ran ? 'o' : '-';
    }
  }

  const play = async (stage: number, run: (t: Screens) => Promise<void>) => {
    const t = new Screens(stage);
    await t.setup();
    stats.runs += 1;
    await run(t);
    return t;
  };

  class Command implements AsyncCommand<object, Screens> {
    constructor(readonly step: Step) {}
    check = () => true;
    run = async (_model: object, real: Screens) => real.step(this.step);
    toString = () => `${this.step[0]}(${this.step[1].join()})`;
    [fc.cloneMethod] = () => new Command(this.step);
  }

  it.skipIf(REPLAY).each(FIXED)('決まった手順: $name', async ({ stage, steps, known = [] }) => {
    const before = { ...stats.known };
    const t = await play(stage, async (screens) => {
      for (const step of steps) await screens.step(step);
    });
    expect(t.outcomes).toBe('o'.repeat(steps.length));
    const added = Object.keys(stats.known).filter((k) => stats.known[k]! > (before[k] ?? 0));
    expect(added.sort()).toEqual([...known].sort());
  }, 120000);

  it.skipIf(REPLAY)('ランダムな操作の並び', async () => {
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
          }).then(() => undefined, (error: unknown) => {
            // 準備の段階の失敗は上の受け口を通らないので、ここで拾う。
            if (!last && !other) other = error;
            throw error;
          });
          active = running;
          return running;
        }),
        { numRuns: RUNS, seed: SEED, interruptAfterTimeLimit: TIME_LIMIT_MS, markInterruptAsFailure: false, endOnFailure: false }
      ));
    } finally {
      // 時間切れで打ち切った1通りは、終わるのを待ってから後片付けへ進む。
      await active?.catch(() => undefined);
      emit({
        type: 'random', seed: SEED, runs: stats.runs, saves: stats.saves, commands: stats.commands, refused: stats.refused,
        known: stats.known, interrupted,
        failure: last ? describeFailure(last.error, last.steps) : null,
        error: other ? String(other instanceof Error ? other.message : other).slice(0, 600) : null
      });
    }
    if (last) throw last.error;
    if (other) throw other;
  }, 900000);

  it.skipIf(!REPLAY)('渡された手順の再生', async () => {
    for (const { id, steps } of REPLAY ?? []) {
      try {
        // 最初の状態は決めていないので、3通りとも流す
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
  }, 900000);
});
