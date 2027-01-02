/**
 * 「部品測定」(キオスクの日程照会・テンプレ選択・テンプレ新規・記録表の編集・確定一覧と、管理の部品測定テンプレート)の
 * 操作の組み合わせ点検。端末は2台(A/B)で、同じ記録表を触る。
 *
 * 画面の模型: 端末ごとに、開いた時の記録表の写し・入力欄・保存済みの欄(savedCells)を持ち、読み直すまで古いまま。
 * 保存は編集画面と同じ関数(buildChangedResultsPayload / forgetUnconfirmedCells)で差分を作る。
 * 個数は 0〜3、測定値は '1'・'2.5'・'10' だけを打つ。
 *
 * 見つけた不具合の決まり(COUNT_ONLY)は落とさず数える:
 *   決まりE[他の端末の入力を見ていない端末の保存で消さない] / 決まりE2[他の端末が変えた個数を見ていない端末の保存で戻さない]
 *   決まりB[同じ測定対象に同じテンプレの生きた記録表は1枚](同時に照会した時)
 *   決まりG[無効化は1回だけ成功する](同時に押した時)
 *   決まりJ[同時に開いた片方も断られない](測定対象のセッションがまだ無い時に同時に照会すると、片方が
 *     PartMeasurementSession_unique_business_key の P2002 で 400、
 *     セッションがある時は同じテンプレの 409。片方だけ成功する時に限る。
 *     画面は再送せず、エラー文を出して照会画面に残る)
 *
 * 画面にない送り方(代わりに使うもの):
 *   - 3分待つ代わりに、DBの編集ロックの期限を過去へ動かす。
 *   - 管理のテンプレ一覧は、この点検の品番だけに絞って取る(画面は全件)。
 *
 * 未確認の範囲:
 *   - ブラウザそのもの(600msの自動保存の待ち、保存の順番待ち、確認ダイアログ、画面を離れる操作の細部)。
 *   - 図面の登録と図面付きテンプレ(検査図面の画面へ移る分)、自主検査、品名だけのテンプレ(FHINMEI)、研削。
 *   - 候補の絞り込み欄、確定一覧の絞り込みと続きの読み込み、取消・無効も含める表示、CSVの中身。
 *   - 移動票から開く経路、1つの製造orderに日程行が複数ある場合の行選び。
 *   - テンプレ作成・改版・照会の返事が届かない場合(返事の消失は保存と確定だけ)。
 */
import * as fc from 'fast-check';
import type { AsyncCommand } from 'fast-check';
import Fastify from 'fastify';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../services/production-schedule/constants.js';
import { classifyCandidateMatch, type PartMeasurementTemplateMatchKind } from '../../services/part-measurement/template-candidate-rules.js';
import { templateFkojunLookupOrder } from '../../services/part-measurement/template-fkojun-preference.js';
import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

// 編集画面の部品が読み込むブラウザ用の通信部品は、この試験のサーバーへ向ける。
const bridge = vi.hoisted(() => ({ resolveTicket: undefined as undefined | ((body: unknown, key: string) => Promise<unknown>) }));
vi.mock('../../../../web/src/api/client', () => ({
  resolvePartMeasurementTicket: (body: unknown, key: string) => bridge.resolveTicket!(body, key)
}));

const positive = (raw: string | undefined, fallback: number) => {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};
const SEED = positive(process.env.PART_MEASUREMENT_SEQUENCE_SEED, 20270102);
const RUNS = positive(process.env.PART_MEASUREMENT_SEQUENCE_RUNS, 100);
const MAX_COMMANDS = positive(process.env.PART_MEASUREMENT_SEQUENCE_MAX_COMMANDS, 30);
const TIME_LIMIT_MS = positive(process.env.PART_MEASUREMENT_SEQUENCE_TIME_LIMIT_MS, 240_000);

const KINDS = [
  'open', 'draftList', 'finalList', 'reload', 'leave', 'type', 'fill', 'qty', 'save', 'nfc', 'takeover',
  'finalize', 'cancel', 'invalidate', 'expire', 'append', 'pick', 'newTemplate', 'adminList', 'revise', 'retire',
  'activate', 'bothOpen', 'bothInvalidate'
] as const;
type Kind = (typeof KINDS)[number];
const WEIGHTS: Record<Kind, number> = {
  open: 6, draftList: 3, finalList: 2, reload: 2, leave: 1, type: 5, fill: 4, qty: 4, save: 7, nfc: 4, takeover: 3,
  finalize: 4, cancel: 1, invalidate: 2, expire: 3, append: 2, pick: 5, newTemplate: 1, adminList: 2, revise: 1,
  retire: 1, activate: 1, bothOpen: 1, bothInvalidate: 1
};
type Step = [Kind, number[]];
const REPLAY: Array<{ id: string; steps: Step[] }> | undefined = process.env.PART_MEASUREMENT_SEQUENCE_REPLAY
  ? JSON.parse(process.env.PART_MEASUREMENT_SEQUENCE_REPLAY)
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
  E: '決まりE[他の端末の入力を見ていない端末の保存で消さない]',
  E2: '決まりE2[他の端末が変えた個数を見ていない端末の保存で戻さない]',
  B: '決まりB[同じ測定対象に同じテンプレの生きた記録表は1枚]',
  G: '決まりG[無効化は1回だけ成功する]',
  J: '決まりJ[同時に開いた片方も断られない]'
};

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const PREFIX = `PMSEQ${Date.now().toString(36).toUpperCase()}`;
const RESOURCE = '021';
const FKOJUN = '10';
const VALUES = ['1', '2.5', '10'];

type Helpers = {
  resultKey(pieceIndex: number, itemId: string): string;
  parseQuantityInput(raw: string): number | null;
  buildChangedResultsPayload(
    qty: number, cells: Record<string, string>, items: { id: string }[], saved: Map<string, string | null | undefined>
  ): Array<{ pieceIndex: number; templateItemId: string; value: string | null }>;
  forgetUnconfirmedCells(
    saved: Map<string, string | null | undefined>, sent: Array<{ pieceIndex: number; templateItemId: string }>, qty: number
  ): void;
  buildAppendTemplatePickState(params: {
    sheet: SheetDto; session: SessionDto; resourceCd: string; scheduleFkojun: string | null | undefined; clientKey: string;
  }): Promise<PickContext | null>;
};
type AdminModel = {
  mapTemplateDtoToAdminFormFields(t: TemplateDto): { name: string; selfInspectionMode: string; items: unknown[] };
  buildTemplateItemsPayload(items: unknown[]): unknown[] | { error: string };
};

type TemplateDto = {
  id: string; templateScope: 'three_key' | 'fhincd_resource' | 'fhinmei_only'; fhincd: string; processGroup: string;
  resourceCd: string; fkojun?: string | null; name: string; isActive: boolean; items: Array<{ id: string }>;
};
type SheetDto = {
  id: string; status: 'DRAFT' | 'FINALIZED' | 'CANCELLED' | 'INVALIDATED'; productNo: string; fseiban: string;
  fhincd: string; fhinmei: string; machineName: string | null; resourceCdSnapshot: string; processGroupSnapshot: string;
  scannedBarcodeRaw: string | null; templateId: string; quantity: number | null; template: TemplateDto;
  results: Array<{ pieceIndex: number; templateItemId: string; value: string | null }>;
};
type SessionDto = { id: string; completedAt: string | null; sheets: Array<{ id: string; status: string; templateId: string }> };
type PickContext = {
  productNo: string; fseiban: string; fhincd: string; fhinmei: string; resourceCd: string; fkojun: string | null;
  processGroup: string; machineName: string | null; scheduleRowId: string | null; scannedBarcodeRaw: string | null;
  sessionId?: string; usedTemplateIds?: string[];
};
type Candidate = { matchKind: PartMeasurementTemplateMatchKind; selectable: boolean; template: TemplateDto };

/** 端末が開いている編集画面。読み直すまで古い。 */
type EditView = {
  sheet: SheetDto;
  session: SessionDto;
  cells: Record<string, string>;
  qtyInput: string;
  saved: Map<string, string | null | undefined>;
  unsaved: boolean;
  lockPrompt: boolean;
  lockedTag: string | null;
  fkojun: string | null | undefined;
  /** この画面が一度でも表示した「欄=値」と、この画面で打った欄 */
  shown: Set<string>;
  shownQuantities: Set<number | null>;
  touched: Set<string>;
  quantityTouched: boolean;
};
type Terminal = {
  key: string;
  deviceId: string;
  edit?: EditView;
  pick?: { ctx: PickContext; candidates: Candidate[] };
};

/** 期待値の模型(本体と独立) */
type MSheet = {
  templateId: string;
  status: SheetDto['status'];
  quantity: number | null;
  results: Map<string, { value: string; by: number }>;
  quantityBy: number | null;
  lock: { by: number; expired: boolean } | null;
  employee: boolean;
};
type MTemplate = {
  scope: 'THREE_KEY' | 'FHINCD_RESOURCE';
  resourceCd: string;
  fkojun: string;
  active: boolean;
  itemIds: string[];
};

type Fixed = { name: string; stage: number; steps: Step[]; known?: string[] };
const s = (kind: Kind, ...values: number[]): Step => [kind, values];
/** stage 0: 共通テンプレあり / 1: 流用の候補だけ / 2: 両方 */
const FIXED: Fixed[] = [
  {
    name: '照会から確定・無効化まで(返事の消失を含む)',
    stage: 0,
    steps: [s('open', 0), s('qty', 0, 2), s('fill', 0, 0), s('save', 0, 2), s('save', 0, 0), s('nfc', 0), s('finalize', 0, 1),
      s('finalList', 1), s('invalidate', 1), s('open', 0)]
  },
  {
    name: '別の端末が引き継ぎ、取消してから取り直す',
    stage: 0,
    steps: [s('open', 0), s('open', 1), s('qty', 1, 1), s('save', 1, 0), s('takeover', 1), s('qty', 1, 1), s('save', 1, 0),
      s('cancel', 1), s('open', 0)]
  },
  {
    name: '候補から流用して始め、別テンプレを追加する',
    stage: 2,
    steps: [s('open', 0), s('append', 0), s('pick', 0, 0), s('qty', 0, 1), s('fill', 0, 1), s('nfc', 0), s('finalize', 0, 0),
      s('adminList', 0), s('retire', 0), s('open', 1)]
  },
  {
    name: '期限切れのあと、古い画面の保存が他の端末の値を消す',
    stage: 0,
    known: [COUNT_ONLY.E],
    steps: [s('open', 0), s('qty', 0, 1), s('save', 0, 0), s('expire', 0), s('open', 1), s('type', 1, 0, 0), s('save', 1, 0),
      s('expire', 1), s('type', 0, 1, 1), s('save', 0, 0), s('type', 0, 1, 2), s('save', 0, 0)]
  },
  {
    name: '期限切れのあと、古い画面の保存が個数を戻して他の端末の行を消す',
    stage: 0,
    known: [COUNT_ONLY.E, COUNT_ONLY.E2],
    steps: [s('open', 0), s('qty', 0, 2), s('save', 0, 0), s('expire', 0), s('open', 1), s('qty', 1, 3), s('type', 1, 4, 0), s('save', 1, 0),
      s('expire', 1), s('type', 0, 0, 1), s('save', 0, 0)]
  }
];

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('部品測定の操作の並び', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  let db: typeof import('../../lib/prisma.js').prisma;
  let app: ReturnType<typeof Fastify>;
  let web: Helpers;
  let admin: AdminModel;
  let shouldClone: (kind: PartMeasurementTemplateMatchKind) => boolean;
  let adminToken = '';
  let userId = '';
  const devices: Array<{ id: string; apiKey: string }> = [];
  const employee = { id: '', tag: `${PREFIX}-tag` };
  let generation = 0;
  const stats = { runs: 0, saves: 0, commands: {} as Record<string, number>, refused: 0, known: {} as Record<string, number> };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../lib/prisma.js'));
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerPartMeasurementRoutes } = await import('../part-measurement/index.js');
    const helpers = await import('./helpers.js');
    const webSrc = resolve(process.cwd(), '../web/src');
    web = (await import(`${webSrc}/features/part-measurement/kioskPartMeasurementEditHelpers`)) as Helpers;
    admin = (await import(`${webSrc}/features/part-measurement/admin/partMeasurementTemplateAdminFormModel`)) as AdminModel;
    ({ shouldCloneTemplateBeforeSheet: shouldClone } = await import(`${webSrc}/features/part-measurement/template-pick/sheetClonePolicy`));
    app = Fastify();
    registerErrorHandler(app);
    await app.register(async (api) => registerPartMeasurementRoutes(api), { prefix: '/api' });

    for (const i of [0, 1]) devices.push(await helpers.createTestClientDevice(`${PREFIX}-client-${i}`));
    employee.id = (await helpers.createTestEmployee({ displayName: PREFIX, nfcTagUid: employee.tag })).id;
    const user = await helpers.createTestUser('ADMIN');
    userId = user.user.id;
    adminToken = user.token;
    await db.csvDashboard.upsert({
      where: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID },
      update: {},
      create: {
        id: PRODUCTION_SCHEDULE_DASHBOARD_ID, name: 'ProductionSchedule_Test', columnDefinitions: [],
        templateType: 'CARD_GRID', templateConfig: {}, ingestMode: 'DEDUP', dedupKeyColumns: ['ProductNo'],
        dateColumnName: 'registeredAt', enabled: true
      }
    });
    bridge.resolveTicket = async (body, key) => (await call('POST', '/resolve-ticket', key, body)).json();
  }, 60000);

  afterAll(async () => {
    if (db && userId) {
      const where = { fhincd: { startsWith: PREFIX } };
      await db.partMeasurementResult.deleteMany({ where: { sheet: where } });
      await db.partMeasurementSheet.deleteMany({ where });
      await db.partMeasurementSession.deleteMany({ where: { productNo: { startsWith: PREFIX } } });
      await db.partMeasurementTemplate.deleteMany({ where });
      await db.csvDashboardRow.deleteMany({ where: { dataHash: { startsWith: PREFIX } } });
      await db.employee.deleteMany({ where: { id: employee.id } });
      await db.clientDevice.deleteMany({ where: { id: { in: devices.map((d) => d.id) } } });
      await db.authSession.deleteMany({ where: { userId } });
      await db.user.deleteMany({ where: { id: userId } });
    }
    await app?.close();
    await db?.$disconnect();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  }, 60000);

  /** key が 'admin' なら管理画面(ログイン)、それ以外はキオスクの端末キー */
  function call(method: 'GET' | 'POST' | 'PATCH', path: string, key: string, payload?: unknown) {
    const headers: Record<string, string> =
      key === 'admin' ? { authorization: `Bearer ${adminToken}` } : { 'x-client-key': key };
    return app.inject({ method, url: `/api/part-measurement${path}`, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
  }

  class Screens {
    executed: Step[] = [];
    outcomes = '';
    terminals: Terminal[] = devices.map((d) => ({ key: d.apiKey, deviceId: d.id }));
    sheets = new Map<string, MSheet>();
    templates = new Map<string, MTemplate>();
    knownSeen = new Set<string>();
    adminList: TemplateDto[] = [];
    fhincd = '';
    productNo = '';
    fseiban = '';
    fhinmei = '';
    rowId = '';

    constructor(readonly stage: number) {}

    async setup() {
      generation += 1;
      this.fhincd = `${PREFIX}-${generation}`;
      this.productNo = `${PREFIX}-P${generation}`;
      this.fseiban = `${PREFIX}-S${generation}`;
      this.fhinmei = `測定品${PREFIX}`;
      this.rowId = (await db.csvDashboardRow.create({
        data: {
          csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
          occurredAt: new Date(),
          dataHash: this.productNo,
          rowData: {
            ProductNo: this.productNo, FSEIBAN: this.fseiban, FHINCD: this.fhincd, FSIGENCD: RESOURCE,
            FHINMEI: this.fhinmei, FKOJUN
          }
        }
      })).id;
      if (this.stage !== 1) await this.createTemplate('three_key', '');
      if (this.stage !== 0) await this.createTemplate('fhincd_resource', '');
    }

    async createTemplate(templateScope: 'three_key' | 'fhincd_resource', fkojun: string) {
      const items = [0, 1].map((i) => ({
        sortOrder: i, datumSurface: 'A面', measurementPoint: `点${i}`, measurementLabel: `寸法${i}`,
        unit: null, allowNegative: false, decimalPlaces: 2, displayMarker: null
      }));
      const res = await call('POST', '/templates', this.terminals[0]!.key, {
        templateScope, fhincd: this.fhincd, resourceCd: RESOURCE, fkojun, processGroup: 'cutting',
        name: `${this.fhincd} (cutting)`, items
      });
      this.expectStatus(res, 200, 'テンプレ登録');
      this.noteTemplate(res.json().template as TemplateDto, templateScope === 'three_key' ? fkojun : '');
    }

    /** 新しい版を模型に入れる。同じ系譜の旧版は無効になる。 */
    noteTemplate(t: TemplateDto, fkojun: string) {
      const scope = t.templateScope.toUpperCase() as MTemplate['scope'];
      for (const other of this.templates.values()) {
        if (other.scope === scope && other.fkojun === fkojun && other.resourceCd === t.resourceCd) {
          other.active = false;
        }
      }
      this.templates.set(t.id, {
        scope, resourceCd: t.resourceCd, fkojun, active: true, itemIds: t.items.map((i) => i.id)
      });
    }

    expectStatus(res: { statusCode: number; body: string }, status: number, what: string) {
      expect(res.statusCode, `決まりA[返事が模型どおり] ${what}: ${res.body.slice(0, 200)}`).toBe(status);
      if (status >= 400) stats.refused += 1;
    }

    known(rule: string, detail: string) {
      if (this.knownSeen.has(`${rule}|${detail}`)) return;
      this.knownSeen.add(`${rule}|${detail}`);
      stats.known[rule] = (stats.known[rule] ?? 0) + 1;
    }

    lockedFor(sheet: MSheet, t: number) {
      return sheet.lock !== null && !sheet.lock.expired && sheet.lock.by !== t;
    }

    activeThreeKey(fkojun: string) {
      return [...this.templates].find(([, t]) => t.active && t.scope === 'THREE_KEY' && t.fkojun === fkojun)?.[0];
    }

    syncCells(view: EditView, sheet: SheetDto) {
      view.cells = {};
      for (const r of sheet.results) if (r.value) view.cells[web.resultKey(r.pieceIndex, r.templateItemId)] = r.value;
      view.saved = new Map(Object.entries(view.cells));
      view.qtyInput = sheet.quantity != null ? String(sheet.quantity) : '';
      view.unsaved = false;
      view.touched.clear();
      view.quantityTouched = false;
      this.remember(view, sheet);
    }

    remember(view: EditView, sheet: SheetDto) {
      for (const [k, v] of Object.entries(view.cells)) view.shown.add(`${k}=${v}`);
      view.shownQuantities.add(sheet.quantity);
    }

    async load(t: number, sheetId: string, fkojun: string | null | undefined) {
      const res = await call('GET', `/sheets/${sheetId}`, this.terminals[t]!.key);
      this.expectStatus(res, 200, '記録表の読み込み');
      const { sheet, session } = res.json() as { sheet: SheetDto; session: SessionDto };
      const view: EditView = {
        sheet, session, cells: {}, qtyInput: '', saved: new Map(), unsaved: false, lockPrompt: false, lockedTag: null,
        fkojun, shown: new Set(), shownQuantities: new Set(), touched: new Set(), quantityTouched: false
      };
      this.syncCells(view, sheet);
      this.terminals[t]!.edit = view;
      this.terminals[t]!.pick = undefined;
    }

    /** 画面を離れる前の保存。保存できなければ画面に残る(ロック中は破棄して離れる)。 */
    async leaveEdit(t: number) {
      const view = this.terminals[t]!.edit;
      if (!view || view.sheet.status !== 'DRAFT' || !view.unsaved || view.lockPrompt) return true;
      if (web.parseQuantityInput(view.qtyInput) === null) return false;
      return this.flush(t, 0);
    }

    /** lost 0: 届く / 1: 依頼が届かない / 2: 返事が届かない。成功を画面が受け取れたら true。 */
    async flush(t: number, lost: number) {
      const view = this.terminals[t]!.edit!;
      const n = web.parseQuantityInput(view.qtyInput);
      const items = view.sheet.template.items;
      if (n === null) return false;
      const results = web.buildChangedResultsPayload(n, view.cells, items, view.saved);
      const forget = () => web.forgetUnconfirmedCells(view.saved, results, n);
      if (lost === 1) {
        forget();
        return false;
      }
      const sheetId = view.sheet.id;
      const model = this.sheets.get(sheetId)!;
      const status = model.status !== 'DRAFT' || this.lockedFor(model, t) ? 409 : 200;
      const res = await call('PATCH', `/sheets/${sheetId}`, this.terminals[t]!.key, {
        quantity: n, results: results.length > 0 ? results : undefined
      });
      this.expectStatus(res, status, '保存');
      if (status !== 200) {
        forget();
        if (res.json().errorCode === 'PART_MEASUREMENT_EDIT_LOCKED') view.lockPrompt = true;
        return false;
      }
      stats.saves += 1;
      this.applyPatch(t, sheetId, view, n, results);
      if (lost === 2) {
        forget();
        return false;
      }
      const { sheet, session } = res.json() as { sheet: SheetDto; session: SessionDto };
      view.sheet = sheet;
      view.session = session;
      view.unsaved = false;
      // 届いた入力は使い切る。以後に他の端末が変えた所を戻せば、知らずに上書きしたことになる。
      view.touched.clear();
      view.quantityTouched = false;
      view.saved = new Map(
        sheet.results.filter((r) => r.value).map((r) => [web.resultKey(r.pieceIndex, r.templateItemId), r.value])
      );
      return true;
    }

    applyPatch(
      t: number, sheetId: string, view: EditView, n: number,
      results: Array<{ pieceIndex: number; templateItemId: string; value: string | null }>
    ) {
      const model = this.sheets.get(sheetId)!;
      const destroy = (key: string) => {
        const old = model.results.get(key);
        if (old && old.by !== t && !view.touched.has(key) && !view.shown.has(`${key}=${old.value}`)) {
          this.known(COUNT_ONLY.E, `${sheetId}:${key}:${old.value}`);
        }
      };
      if (
        model.quantity !== n && model.quantityBy !== null && model.quantityBy !== t &&
        !view.quantityTouched && !view.shownQuantities.has(model.quantity)
      ) {
        this.known(COUNT_ONLY.E2, `${sheetId}:${model.quantity}`);
      }
      if (model.quantity !== n) model.quantityBy = t;
      model.quantity = n;
      for (const key of [...model.results.keys()]) {
        if (Number(key.split(':')[0]) >= n) {
          if (!view.quantityTouched) destroy(key);
          model.results.delete(key);
        }
      }
      for (const r of results) {
        const key = web.resultKey(r.pieceIndex, r.templateItemId);
        if (model.results.get(key)?.value === (r.value ?? undefined)) continue;
        destroy(key);
        if (r.value === null) model.results.delete(key);
        else model.results.set(key, { value: r.value, by: t });
      }
      model.lock = { by: t, expired: false };
    }

    async findOrOpen(t: number) {
      // 日程を照会 → 候補が1件ならそのまま find-or-open
      const key = this.terminals[t]!.key;
      const resolved = await call('POST', '/resolve-ticket', key, {
        productNo: this.productNo, processGroup: 'cutting', resourceCd: null
      });
      this.expectStatus(resolved, 200, '日程照会');
      const row = resolved.json().selected;
      expect(row?.scheduleRowId, '決まりH[照会は日程の行を返す]').toBe(this.rowId);
      return call('POST', '/sheets/find-or-open', key, {
        productNo: row.productNo, fseiban: row.fseiban, fhincd: row.fhincd, fhinmei: row.fhinmei,
        machineName: row.machineName, resourceCd: RESOURCE, processGroup: 'cutting', fkojun: String(row.fkojun),
        scannedBarcodeRaw: this.productNo, scheduleRowId: row.scheduleRowId
      });
    }

    async open(t: number) {
      const live = (status: string) =>
        [...this.sheets].filter(([, m]) => m.status === status).map(([id, m]) => ({ id, fkojun: this.templates.get(m.templateId)!.fkojun }));
      const drafts = live('DRAFT');
      const finals = live('FINALIZED');
      const pool = drafts.length ? drafts : finals;
      const templateId = templateFkojunLookupOrder(FKOJUN).map((fk) => this.activeThreeKey(fk)).find(Boolean);
      const mode = drafts.length ? 'resume_draft' : finals.length ? 'view_finalized' : templateId ? 'created_draft' : 'needs_template';
      const res = await this.findOrOpen(t);
      this.expectStatus(res, 200, '記録表を開く');
      const body = res.json();
      expect(body.mode, '決まりH[開き方が模型どおり]').toBe(mode);
      if (mode === 'resume_draft' || mode === 'view_finalized') {
        const preferred = pool.some((x) => x.fkojun === FKOJUN) ? pool.filter((x) => x.fkojun === FKOJUN) : pool;
        expect(preferred.map((x) => x.id), '決まりH[再開する表は生きた表]').toContain(body.sheet.id);
      }
      if (mode === 'created_draft') {
        expect(body.sheet.templateId, '決まりH[有効な版で作る]').toBe(templateId);
        this.newSheet(t, body.sheet.id, templateId!);
      }
      if (body.sheet) await this.load(t, body.sheet.id, FKOJUN);
      else {
        this.terminals[t]!.edit = undefined;
        await this.openPick(t, {
          productNo: body.header.productNo, fseiban: body.header.fseiban, fhincd: body.header.fhincd,
          fhinmei: body.header.fhinmei, resourceCd: body.header.resourceCd, fkojun: FKOJUN,
          processGroup: body.header.processGroup, machineName: body.header.machineName, scheduleRowId: this.rowId,
          scannedBarcodeRaw: this.productNo
        });
      }
    }

    newSheet(t: number, id: string, templateId: string) {
      this.sheets.set(id, {
        templateId, status: 'DRAFT', quantity: null, quantityBy: null, results: new Map(),
        lock: { by: t, expired: false }, employee: false
      });
    }

    expectedCandidates(ctx: PickContext) {
      return [...this.templates]
        .filter(([, t]) => t.active && (t.scope !== 'THREE_KEY' || templateFkojunLookupOrder(ctx.fkojun ?? '').includes(t.fkojun)))
        .filter(([, t]) => classifyCandidateMatch({
          scheduleFhincdNorm: this.fhincd, scheduleProcessGroup: 'CUTTING', scheduleResourceCdNorm: RESOURCE,
          scheduleFhinmei: this.fhinmei, templateScope: t.scope, templateFhincdNorm: this.fhincd,
          templateProcessGroup: t.scope === 'THREE_KEY' ? 'CUTTING' : 'CANDIDATE_FHINCD_RESOURCE', templateResourceCdNorm: t.resourceCd
        }) !== null)
        .map(([id]) => id);
    }

    async openPick(t: number, ctx: PickContext) {
      const query = new URLSearchParams({
        fhincd: ctx.fhincd, processGroup: ctx.processGroup, resourceCd: ctx.resourceCd,
        fkojun: ctx.fkojun ?? '', fhinmei: ctx.fhinmei
      });
      const res = await call('GET', `/templates/candidates?${query}`, this.terminals[t]!.key);
      this.expectStatus(res, 200, '候補の一覧');
      const candidates = res.json().candidates as Candidate[];
      expect(candidates.map((c) => c.template.id).sort(), '決まりH[候補は有効なテンプレだけ]').toEqual(this.expectedCandidates(ctx).sort());
      this.terminals[t]!.pick = { ctx, candidates };
    }

    async pick(t: number, index: number) {
      const { ctx, candidates } = this.terminals[t]!.pick!;
      const shown = candidates.filter((c) => c.selectable && !(ctx.usedTemplateIds ?? []).includes(c.template.id));
      const chosen = shown[index % shown.length];
      if (!chosen) return false;
      const key = this.terminals[t]!.key;
      const source = this.templates.get(chosen.template.id)!;
      let templateId = chosen.template.id;
      if (shouldClone(chosen.matchKind)) {
        const fkojun = ctx.fkojun ?? '';
        const existing = this.activeThreeKey(fkojun);
        const res = await call('POST', '/templates/clone-for-schedule-key', key, {
          sourceTemplateId: templateId, fhincd: ctx.fhincd, processGroup: ctx.processGroup, resourceCd: ctx.resourceCd, fkojun
        });
        this.expectStatus(res, source.active ? 200 : 404, '候補の流用');
        if (!source.active) return true;
        const body = res.json();
        expect(body.reusedExistingActive, '決まりH[同じキーがあれば作らない]').toBe(existing !== undefined);
        if (body.reusedExistingActive) {
          await this.openPick(t, ctx);
          return true;
        }
        this.noteTemplate(body.template, fkojun);
        templateId = body.template.id;
      }
      const target = this.templates.get(templateId)!;
      const duplicate = [...this.sheets.values()].some((m) => m.templateId === templateId && ['DRAFT', 'FINALIZED'].includes(m.status));
      const status = !target.active ? 404 : duplicate ? 409 : 200;
      const res = await call('POST', '/sheets', key, {
        productNo: ctx.productNo, fseiban: ctx.fseiban, fhincd: ctx.fhincd, fhinmei: ctx.fhinmei,
        machineName: ctx.machineName, resourceCdSnapshot: ctx.resourceCd, processGroup: ctx.processGroup, templateId,
        scannedBarcodeRaw: ctx.scannedBarcodeRaw ?? null, scheduleRowId: ctx.scheduleRowId ?? undefined,
        sessionId: ctx.sessionId ?? undefined
      });
      this.expectStatus(res, status, '記録表の作成');
      if (status === 200) {
        const id = res.json().sheet.id;
        this.newSheet(t, id, templateId);
        await this.load(t, id, ctx.fkojun);
      }
      return true;
    }

    async openFromList(t: number, status: 'DRAFT' | 'FINALIZED', index: number) {
      const path = status === 'DRAFT' ? '/sheets/drafts?limit=50' : `/sheets/finalized?fhincd=${this.fhincd}&limit=30`;
      const res = await call('GET', path, this.terminals[t]!.key);
      this.expectStatus(res, 200, '一覧');
      const ids = (res.json().sheets as Array<{ id: string; fhincd: string }>).filter((x) => x.fhincd === this.fhincd).map((x) => x.id);
      const expected = [...this.sheets].filter(([, m]) => m.status === status).map(([id]) => id);
      expect([...ids].sort(), '決まりI[一覧はその状態の表だけを全部出す]').toEqual(expected.sort());
      const id = ids[index % ids.length];
      if (!id) return false;
      // 一覧から開くと、日程の工順は編集画面へ渡らない
      await this.load(t, id, undefined);
      if (status === 'FINALIZED') {
        this.expectStatus(await call('GET', `/sheets/${id}/export.csv`, this.terminals[t]!.key), 200, 'CSV');
      }
      return true;
    }

    async run(t: number, view: EditView | undefined, kind: Kind, v: number[]): Promise<boolean> {
      const terminal = this.terminals[t]!;
      const model = view ? this.sheets.get(view.sheet.id)! : undefined;
      const readOnly = !view || view.lockPrompt || view.sheet.status !== 'DRAFT';
      switch (kind) {
        case 'open':
          if (!(await this.leaveEdit(t))) return true;
          await this.open(t);
          return true;
        case 'draftList':
        case 'finalList':
          if (!(await this.leaveEdit(t))) return true;
          return this.openFromList(t, kind === 'draftList' ? 'DRAFT' : 'FINALIZED', v[1] ?? 0);
        case 'reload':
          if (!view) return false;
          await this.load(t, view.sheet.id, view.fkojun);
          return true;
        case 'leave':
          if (!view || !(await this.leaveEdit(t))) return false;
          terminal.edit = undefined;
          return true;
        case 'type':
        case 'fill': {
          if (readOnly) return false;
          const count = web.parseQuantityInput(view.qtyInput) ?? 0;
          const keys = Array.from({ length: count }, (_, p) => view.sheet.template.items.map((i) => web.resultKey(p, i.id))).flat();
          const targets = kind === 'fill' ? keys.filter((k) => !view.cells[k]) : keys.slice((v[1] ?? 0) % (keys.length || 1), ((v[1] ?? 0) % (keys.length || 1)) + 1);
          if (targets.length === 0) return false;
          // type の3つ目の値が 3 なら欄を消す
          const value = kind === 'type' && (v[2] ?? 0) % 4 === 3 ? '' : VALUES[(v[kind === 'type' ? 2 : 1] ?? 0) % 3]!;
          for (const k of targets) {
            view.cells = { ...view.cells, [k]: value };
            view.touched.add(k);
            view.shown.add(`${k}=${value}`);
          }
          view.unsaved = true;
          return true;
        }
        case 'qty':
          if (readOnly) return false;
          view.qtyInput = String((v[1] ?? 1) % 4);
          view.quantityTouched = true;
          view.unsaved = true;
          return true;
        case 'save':
          if (!view || view.sheet.status !== 'DRAFT' || web.parseQuantityInput(view.qtyInput) === null) return false;
          await this.flush(t, (v[1] ?? 0) % 3);
          return true;
        case 'nfc': {
          if (!view || view.sheet.status !== 'DRAFT') return false;
          const status = model!.status !== 'DRAFT' || this.lockedFor(model!, t) ? 409 : 200;
          const res = await call('PATCH', `/sheets/${view.sheet.id}`, terminal.key, { employeeTagUid: employee.tag });
          this.expectStatus(res, status, '社員タグ');
          if (status === 200) {
            model!.employee = true;
            model!.lock = { by: t, expired: false };
            view.sheet = res.json().sheet;
            view.session = res.json().session;
          } else {
            view.lockPrompt = true;
            if (res.json().errorCode === 'PART_MEASUREMENT_EDIT_LOCKED') view.lockedTag = employee.tag;
          }
          return true;
        }
        case 'takeover': {
          if (!view || !view.lockPrompt || view.sheet.status !== 'DRAFT') return false;
          const status = model!.status !== 'DRAFT' ? 400 : 200;
          const res = await call('POST', `/sheets/${view.sheet.id}/transfer-edit-lock`, terminal.key, { confirm: true });
          this.expectStatus(res, status, '引き継ぎ');
          if (status !== 200) return true;
          model!.lock = { by: t, expired: false };
          view.sheet = res.json().sheet;
          view.session = res.json().session;
          view.lockPrompt = false;
          this.syncCells(view, view.sheet);
          if (view.lockedTag) {
            const patched = await call('PATCH', `/sheets/${view.sheet.id}`, terminal.key, { employeeTagUid: view.lockedTag });
            this.expectStatus(patched, 200, '引き継ぎ後の社員タグ');
            model!.employee = true;
            view.sheet = patched.json().sheet;
            view.lockedTag = null;
          }
          return true;
        }
        case 'finalize': {
          if (!view || view.sheet.status !== 'DRAFT') return false;
          const n = web.parseQuantityInput(view.qtyInput);
          if (n === null || n < 1) return false;
          if (!(await this.flush(t, 0))) return true;
          const m = model!;
          const filled = Array.from({ length: n }, (_, p) => this.templates.get(m.templateId)!.itemIds.map((i) => web.resultKey(p, i)))
            .flat().every((k) => m.results.has(k));
          const status = m.employee && filled ? 200 : 400;
          const res = await call('POST', `/sheets/${view.sheet.id}/finalize`, terminal.key);
          this.expectStatus(res, status, '確定');
          if (status !== 200) return true;
          m.status = 'FINALIZED';
          m.lock = null;
          if ((v[1] ?? 0) % 2 === 1) return true; // 返事が届かない: 画面は下書きのまま
          view.sheet = res.json().sheet;
          view.session = res.json().session;
          this.syncCells(view, view.sheet);
          return true;
        }
        case 'cancel': {
          if (!view || view.sheet.status !== 'DRAFT') return false;
          const status = model!.status !== 'DRAFT' || this.lockedFor(model!, t) ? 409 : 200;
          const res = await call('POST', `/sheets/${view.sheet.id}/cancel`, terminal.key, { reason: '点検の取消' });
          this.expectStatus(res, status, '下書き取消');
          if (status === 200) {
            model!.status = 'CANCELLED';
            model!.lock = null;
            terminal.edit = undefined;
          } else if (res.json().errorCode === 'PART_MEASUREMENT_EDIT_LOCKED') view.lockPrompt = true;
          return true;
        }
        case 'invalidate': {
          if (!view || view.sheet.status !== 'FINALIZED') return false;
          const status = model!.status === 'FINALIZED' ? 200 : 400;
          const res = await call('POST', `/sheets/${view.sheet.id}/invalidate`, terminal.key, { reason: '点検の無効化' });
          this.expectStatus(res, status, '無効化');
          if (status === 200) {
            model!.status = 'INVALIDATED';
            await this.load(t, view.sheet.id, view.fkojun);
          }
          return true;
        }
        case 'expire': {
          // 3分の放置にあたる
          const m = model ?? [...this.sheets.values()].find((x) => x.lock && !x.lock.expired);
          const id = [...this.sheets].find(([, x]) => x === m)?.[0];
          if (!id || !m?.lock || m.lock.expired) return false;
          await db.partMeasurementSheet.update({ where: { id }, data: { editLockExpiresAt: new Date(Date.now() - 1000) } });
          m.lock.expired = true;
          return true;
        }
        case 'append': {
          if (!view || view.session.completedAt || !(await this.leaveEdit(t))) return false;
          const ctx = await web.buildAppendTemplatePickState({
            sheet: view.sheet, session: view.session, resourceCd: view.sheet.resourceCdSnapshot,
            scheduleFkojun: view.fkojun, clientKey: terminal.key
          });
          if (!ctx) return true;
          terminal.edit = undefined;
          await this.openPick(t, ctx);
          return true;
        }
        case 'pick':
          if (!terminal.pick || view) return false;
          return this.pick(t, v[1] ?? 0);
        case 'newTemplate': {
          const ctx = terminal.pick?.ctx;
          if (!ctx || view) return false;
          await this.createTemplate('three_key', ctx.fkojun ?? '');
          terminal.pick = undefined;
          return true;
        }
        case 'adminList': {
          const res = await call('GET', `/templates?fhincd=${this.fhincd}&includeInactive=true`, 'admin');
          this.expectStatus(res, 200, '管理の一覧');
          this.adminList = res.json().templates;
          const states = Object.fromEntries(this.adminList.map((x) => [x.id, x.isActive]));
          expect(states, '決まりI[管理の一覧は全版と有効/無効を出す]').toEqual(
            Object.fromEntries([...this.templates].map(([id, x]) => [id, x.active]))
          );
          return true;
        }
        case 'revise':
        case 'retire':
        case 'activate': {
          // 管理画面の一覧は取り直すまで古い。「編集・削除」は有効版、「有効化」は無効版にだけ出る。
          const targets = this.adminList.filter((x) => x.isActive === (kind !== 'activate'));
          const source = targets[(v[1] ?? 0) % (targets.length || 1)];
          if (!source) return false;
          const m = this.templates.get(source.id)!;
          if (kind === 'revise') {
            const form = admin.mapTemplateDtoToAdminFormFields(source);
            const res = await call('POST', `/templates/${source.id}/revise`, 'admin', {
              name: form.name, visualTemplateId: null, selfInspectionMode: form.selfInspectionMode,
              selfInspectionFixedCount: null, items: admin.buildTemplateItemsPayload(form.items)
            });
            this.expectStatus(res, m.active ? 200 : 409, '改版');
            if (m.active) this.noteTemplate(res.json().template, m.fkojun);
          } else if (kind === 'retire') {
            const res = await call('POST', `/templates/${source.id}/retire`, 'admin');
            this.expectStatus(res, m.active ? 200 : 409, '削除');
            m.active = false;
          } else {
            const res = await call('POST', `/templates/${source.id}/activate`, 'admin');
            this.expectStatus(res, 200, '有効化');
            for (const other of this.templates.values()) {
              if (other.scope === m.scope && other.fkojun === m.fkojun && other.resourceCd === m.resourceCd) other.active = false;
            }
            m.active = true;
          }
          return true;
        }
        case 'bothOpen': {
          // 生きた表が無い時に、2台が同時に照会する
          if ([...this.sheets.values()].some((m) => m.status === 'DRAFT' || m.status === 'FINALIZED')) return false;
          const templateId = templateFkojunLookupOrder(FKOJUN).map((fk) => this.activeThreeKey(fk)).find(Boolean);
          if (!templateId) return false;
          if (!(await this.leaveEdit(0)) || !(await this.leaveEdit(1))) return true;
          const responses = await Promise.all([this.findOrOpen(0), this.findOrOpen(1)]);
          const created: Array<[number, string]> = [];
          let resumed = '';
          const duplicated: number[] = [];
          responses.forEach((res, i) => {
            const body = res.json();
            if (
              (res.statusCode === 409 && body.errorCode === 'PART_MEASUREMENT_TEMPLATE_ALREADY_IN_SESSION') ||
              (res.statusCode === 400 && body.errorCode === 'P2002' &&
                body.details?.driverAdapterError?.cause?.constraint?.index === 'PartMeasurementSession_unique_business_key')
            ) {
              duplicated.push(i);
              stats.refused += 1;
              return;
            }
            this.expectStatus(res, 200, '同時に開く');
            if (body.mode === 'created_draft') created.push([i, body.sheet.id]);
            else resumed = body.sheet.id;
          });
          for (const [i, id] of created) this.newSheet(i, id, templateId);
          expect(created.length, '決まりH[同時に開いても表はできる]').toBeGreaterThan(0);
          if (created.length > 1) this.known(COUNT_ONLY.B, created.map((c) => c[1]).join());
          if (duplicated.length > 0) {
            expect([duplicated.length, created.length], '決まりH[重複で断るのは片方だけで、もう片方は表ができる]').toEqual([1, 1]);
            this.known(COUNT_ONLY.J, created[0]![1]);
          }
          for (const i of [0, 1]) {
            if (duplicated.includes(i)) {
              // 画面は照会画面に残ってエラー文を出す。自動の再送はしない。
              this.terminals[i]!.edit = undefined;
              this.terminals[i]!.pick = undefined;
              continue;
            }
            await this.load(i, created.find((c) => c[0] === i)?.[1] ?? (resumed || created[0]![1]), FKOJUN);
          }
          return true;
        }
        case 'bothInvalidate': {
          const found = [...this.sheets].find(([, m]) => m.status === 'FINALIZED');
          if (!found) return false;
          // 2台とも確定一覧から同じ表を開いて、同時に無効化する
          const responses = await Promise.all(
            this.terminals.map((x, i) => call('POST', `/sheets/${found[0]}/invalidate`, x.key, { reason: `点検の無効化${i}` }))
          );
          const ok = responses.filter((r) => r.statusCode === 200).length;
          expect(ok, '決まりH[同時の無効化は少なくとも1回成功する]').toBeGreaterThan(0);
          for (const r of responses) if (r.statusCode !== 200) expect(r.statusCode, `決まりA[返事が模型どおり] 同時の無効化: ${r.body.slice(0, 200)}`).toBe(400);
          if (ok > 1) this.known(COUNT_ONLY.G, found[0]);
          found[1].status = 'INVALIDATED';
          for (const x of this.terminals) x.edit = undefined;
          return true;
        }
      }
    }

    /** DBの表が模型と同じで、常に成り立つ決まりを守っていること */
    async verify() {
      const rows = await db.partMeasurementSheet.findMany({ where: { fhincd: this.fhincd }, include: { results: true } });
      const actual = Object.fromEntries(rows.map((r) => [r.id, {
        status: r.status,
        quantity: r.quantity,
        employee: r.employeeId !== null,
        lock: r.status === 'DRAFT' && r.editLockClientDeviceId ? this.terminals.findIndex((x) => x.deviceId === r.editLockClientDeviceId) : null,
        results: r.results.map((x) => `${web.resultKey(x.pieceIndex, x.templateItemId)}=${x.value === null ? '' : String(x.value)}`).sort()
      }]));
      const expected = Object.fromEntries([...this.sheets].map(([id, m]) => [id, {
        status: m.status,
        quantity: m.quantity,
        employee: m.employee,
        lock: m.status === 'DRAFT' ? (m.lock?.by ?? null) : null,
        results: [...m.results].map(([k, x]) => `${k}=${x.value}`).sort()
      }]));
      expect(actual, '決まりA[表が模型どおり]').toEqual(expected);

      for (const r of rows.filter((x) => x.status === 'FINALIZED')) {
        expect(r.results.length, '決まりF[確定した表は全部の欄と担当者がある]').toBe((r.quantity ?? 0) * 2);
        expect(r.quantity! >= 1 && r.finalizedByEmployeeId !== null, '決まりF[確定した表は全部の欄と担当者がある]').toBe(true);
      }
      const templates = await db.partMeasurementTemplate.findMany({ where: { fhincd: this.fhincd } });
      expect(
        Object.fromEntries(templates.map((x) => [x.id, x.isActive])),
        '決まりA[テンプレの有効/無効が模型どおり]'
      ).toEqual(Object.fromEntries([...this.templates].map(([id, x]) => [id, x.active])));
      const activeKeys = templates.filter((x) => x.isActive).map((x) => `${x.templateScope}|${x.processGroup}|${x.resourceCd}|${x.fkojun ?? ''}`);
      expect(new Set(activeKeys).size, '決まりC[有効な版は系譜ごとに1つ]').toBe(activeKeys.length);

      const sessions = await db.partMeasurementSession.findMany({ where: { productNo: this.productNo } });
      for (const session of sessions) {
        const relevant = rows.filter((r) => r.sessionId === session.id && (r.status === 'DRAFT' || r.status === 'FINALIZED'));
        expect(session.completedAt !== null, '決まりD[全部確定した時だけ測定対象が完了]').toBe(
          relevant.length > 0 && relevant.every((r) => r.status === 'FINALIZED')
        );
      }
    }

    async step([kind, values]: Step) {
      const t = (values[0] ?? 0) % 2;
      this.executed.push([kind, values]);
      // 実行できなくても、保存の試みなどで端末の状態を変えた手順は、流し直しのために残す。
      const state = () => JSON.stringify(this.terminals, (_, x) => (x instanceof Map || x instanceof Set ? [...x] : x));
      const before = state();
      const ran = await this.run(t, this.terminals[t]!.edit, kind, values);
      if (ran) {
        stats.commands[kind] = (stats.commands[kind] ?? 0) + 1;
        await this.verify();
      } else if (state() === before) {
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
    let result: fc.RunDetails<unknown> | undefined;
    const arbs = KINDS.flatMap((kind) => {
      const arb = fc.array(fc.nat(11), { minLength: 3, maxLength: 3 }).map((values) => new Command([kind, values]));
      return Array.from({ length: WEIGHTS[kind] }, () => arb);
    });
    try {
      result = await fc.check(
        fc.asyncProperty(fc.nat(2), fc.commands(arbs, { maxCommands: MAX_COMMANDS, size: 'max' }), (stage, commands) => {
          const running = play(stage, async (t) => {
            try {
              // 最初はどちらかの端末が日程を照会する
              await t.step(['open', [0, 0, 0]]);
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
      );
    } finally {
      // 時間切れで打ち切った1通りは、終わるのを待ってから後片付けへ進む。
      await active?.catch(() => undefined);
      emit({
        type: 'random', seed: SEED, runs: stats.runs, saves: stats.saves, commands: stats.commands, refused: stats.refused,
        known: stats.known, interrupted: result?.interrupted ?? false,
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
