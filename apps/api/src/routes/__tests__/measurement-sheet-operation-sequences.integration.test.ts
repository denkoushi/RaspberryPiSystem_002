/**
 * 検査図面の「測定の票」(記録表)の操作を、本物の API と DB で2台の端末から組み合わせて流す。
 * 画面は KioskInspectionDrawingEditPage と usePartMeasurementSheetActions が覚える内容と送る内容を写した模型
 * (React なので動かさない。600ms の自動保存は、入力1回につき1回の送信にする)。
 */
import Fastify, { type FastifyInstance } from 'fastify';
import * as fc from 'fast-check';
import type { AsyncCommand } from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

const positive = (value: string | undefined, fallback: number) =>
  Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
const SEED = positive(process.env.MEASUREMENT_SHEET_SEQUENCE_SEED, 20270101);
const RUNS = positive(process.env.MEASUREMENT_SHEET_SEQUENCE_RUNS, 100);
const MAX_COMMANDS = 20;
const TIME_LIMIT_MS = positive(process.env.MEASUREMENT_SHEET_SEQUENCE_TIME_LIMIT_MS, 240_000);
type Step = [kind: Kind, values: number[]];
const REPLAY: { id: string; steps: Step[] }[] | undefined = process.env.MEASUREMENT_SHEET_SEQUENCE_REPLAY
  ? JSON.parse(process.env.MEASUREMENT_SHEET_SEQUENCE_REPLAY) : undefined;

// 同じ DB で並行して流すので、自分の行だけを作り、自分の行だけを消す。
const PREFIX = `MQ${process.pid.toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
/** 測定値の入力。空は消去、小数3桁と文字は保存を断られる。 */
const INPUTS = ['10', '9.9', '10.5', '10.01', '9.8', '10', '', '10.2', '10.123', 'abc'];
/** 社員証。0と1は有効、2は無効の社員、3は未登録。 */
const WHO = [0, 1, 0, 1, 2, 3];

const emit = (result: object) => process.stdout.write(`\nOPSEQ_RESULT ${JSON.stringify(result)}\n`);
const describeFailure = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  const rule = message.match(/決まり[^[\s]*\[[^\]]+\]/)?.[0]
    ?? message.split('\n')[0]!.replace(/[0-9a-f-]{8,}|\d+/g, '#').slice(0, 120);
  return { rule, message: message.slice(0, 600) };
};
const isDefect = (error: unknown, steps: Step[]) => steps.length > 0 && (
  error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError
  || (error instanceof Error && error.message.includes('決まり'))
);

let app: FastifyInstance;
let db: typeof import('../../lib/prisma.js').prisma;
let itemIds: string[] = [];
const devices: { id: string; apiKey: string }[] = [];
const employees: { id: string; tag: string; active: boolean }[] = [];
const stats = { runs: 0, saves: 0, commands: {} as Record<string, number>, refused: {} as Record<string, number> };
const count = (bag: Record<string, number>, key: string) => { bag[key] = (bag[key] ?? 0) + 1; };

type Values = Record<string, string>;
const number = (value: string | null | undefined) => value == null || value.trim() === '' ? null : Number(value);

async function snapshot(productNo: string) {
  const sheets = await db.partMeasurementSheet.findMany({
    where: { productNo }, orderBy: { createdAt: 'asc' }, include: { results: true, session: true }
  });
  return {
    completed: sheets.length ? !!sheets[0]!.session.completedAt : false,
    sheets: sheets.map((s) => ({
      id: s.id,
      status: s.status as string,
      quantity: s.quantity,
      employee: s.employeeId,
      finalizedBy: s.finalizedByEmployeeId,
      lock: s.editLockClientDeviceId,
      lockUntil: s.editLockExpiresAt?.getTime() ?? 0,
      values: Object.fromEntries(itemIds.map((id) => {
        const row = s.results.find((r) => r.pieceIndex === 0 && r.templateItemId === id);
        return [id, row?.value == null ? null : Number(row.value)];
      })) as Record<string, number | null>,
      rows: s.results.length
    }))
  };
}
type Snapshot = Awaited<ReturnType<typeof snapshot>>;
type Sheet = Snapshot['sheets'][number];

function checkRules(all: Snapshot) {
  const live = all.sheets.filter((s) => s.status === 'DRAFT' || s.status === 'FINALIZED');
  if (live.length > 1) throw new Error(`決まりG[同じ製造番号・テンプレで生きている票は1枚]: ${live.map((s) => s.status)}`);
  for (const s of all.sheets) {
    if (s.status === 'FINALIZED' && (Object.values(s.values).includes(null) || !s.employee || s.finalizedBy !== s.employee || s.lock)) {
      throw new Error(`決まりC[確定した票は値と社員が揃い、編集の占有が無い]: ${JSON.stringify(s)}`);
    }
  }
  const relevant = all.sheets.filter((s) => s.status === 'DRAFT' || s.status === 'FINALIZED');
  const completed = relevant.length > 0 && relevant.every((s) => s.status === 'FINALIZED');
  if (all.completed !== completed) throw new Error(`決まりH[まとまりの完了は票の状態と合う]: ${all.completed} / ${all.sheets.map((s) => s.status)}`);
}

type Body = { employeeTagUid?: string; quantity?: 1; results?: { pieceIndex: 0; templateItemId: string; value: string | null }[] };
type Request =
  | { type: 'patch'; sheetId: string; body: Body }
  | { type: 'finalize' | 'cancel' | 'invalidate'; sheetId: string }
  | { type: 'transfer'; sheetId: string; confirm: boolean }
  | { type: 'open' };
type Reason = [status: number, message: string];

const heldByOther = (sheet: Sheet, deviceId: string) =>
  sheet.status === 'DRAFT' && !!sheet.lock && sheet.lock !== deviceId && sheet.lockUntil > Date.now();

/** この要求を断ってよい理由。1つでも成り立てば断られるはず、無ければ受け付けるはず。 */
function reasons(sheet: Sheet, request: Exclude<Request, { type: 'open' }>, deviceId: string): Reason[] {
  const out: Reason[] = [];
  const add = (holds: boolean, status: number, message: string) => { if (holds) out.push([status, message]); };
  const locked = heldByOther(sheet, deviceId);
  const draft = sheet.status === 'DRAFT';
  if (request.type === 'patch') {
    const { employeeTagUid, results = [] } = request.body;
    if (employeeTagUid !== undefined) {
      const who = employees.find((e) => e.tag === employeeTagUid);
      add(!who, 404, '従業員が登録されていません');
      add(!!who && !who.active, 403, '有効な社員のみ');
    }
    add(!draft, 409, '下書き以外は更新できません');
    add(locked, 409, '別の端末で編集中');
    add(results.some((r) => r.value !== null && Number.isNaN(Number(r.value))), 400, '数値で入力');
    add(results.some((r) => (r.value?.split('.')[1]?.length ?? 0) > 2), 400, '小数桁数');
  } else if (request.type === 'finalize') {
    add(!draft, 409, '下書きのみ確定できます');
    add(locked, 409, '別の端末で編集中');
    add(draft && !sheet.employee, 400, '作業者（社員）のNFC');
    add(draft && Object.values(sheet.values).includes(null), 400, '未入力の測定値');
  } else if (request.type === 'cancel') {
    add(!draft, 409, '下書きのみ取消できます');
    add(locked, 409, '別の端末で編集中');
  } else if (request.type === 'invalidate') {
    add(sheet.status !== 'FINALIZED', 400, '確定済みのみ無効化できます');
  } else {
    add(!draft, 400, '下書きのみ編集ロックを譲渡できます');
    add(locked && !request.confirm, 409, '引き継ぎを確認してください');
  }
  return out;
}

/** 受け付けた要求の後の票。占有の期限は時刻で決まるので別に確かめる。 */
function applied(sheet: Sheet, request: Exclude<Request, { type: 'open' }>, deviceId: string): Sheet {
  const next: Sheet = { ...sheet, values: { ...sheet.values } };
  if (request.type === 'patch') {
    const { employeeTagUid, results } = request.body;
    if (employeeTagUid !== undefined) next.employee = employees.find((e) => e.tag === employeeTagUid)!.id;
    for (const r of results ?? []) next.values[r.templateItemId] = number(r.value);
    next.lock = deviceId;
    next.rows = Object.values(next.values).filter((v) => v !== null).length;
  } else if (request.type === 'finalize') {
    Object.assign(next, { status: 'FINALIZED', finalizedBy: sheet.employee, lock: null, lockUntil: 0 });
  } else if (request.type === 'cancel') {
    Object.assign(next, { status: 'CANCELLED', lock: null, lockUntil: 0 });
  } else if (request.type === 'invalidate') {
    next.status = 'INVALIDATED';
  } else {
    next.lock = deviceId;
  }
  return next;
}

const comparable = (sheet: Sheet) => JSON.stringify({ ...sheet, lockUntil: sheet.lock ? 'held' : 0 });

/** 1台の端末の、開いている画面が覚えている内容。開き直すと作り直す。 */
type Screen = {
  sheet: { id: string; status: string } | null;
  local: Values;
  /** 「別端末が編集中」を出した後。引き継ぐか読み直すまで入力できない。 */
  locked: boolean;
  pendingTag: string | null;
  last: Request | null;
};
const blank = (): Screen => ({ sheet: null, local: {}, locked: false, pendingTag: null, last: null });
const localFrom = (sheet: { results: { templateItemId: string; value: unknown }[] }): Values => Object.fromEntries(itemIds.map((id) => {
  const value = sheet.results.find((r) => r.templateItemId === id)?.value;
  return [id, value == null ? '' : String(value)];
}));

type Reply = { sheet: { id: string; status: string; results: { templateItemId: string; value: unknown }[] }; mode?: string };

class Terminals {
  readonly executed: Step[] = [];
  readonly screens = [blank(), blank()];
  private fault: null | 'drop-request' | 'drop-reply' = null;

  constructor(readonly productNo: string) {}

  private inject(dev: number, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
    return app.inject({
      method, url: `/api/part-measurement/${url}`, headers: { 'x-client-key': devices[dev]!.apiKey },
      ...(payload ? { payload } : {})
    });
  }

  /** 書き込みを1回送り、前後の DB を決まりと比べる。端末に返事が届かなければ undefined。 */
  private async send(dev: number, request: Request): Promise<Reply | undefined> {
    const screen = this.screens[dev]!;
    screen.last = request;
    const fault = this.fault;
    this.fault = null;
    stats.saves++;
    const before = await snapshot(this.productNo);
    const deviceId = devices[dev]!.id;
    const where = `端末${dev} ${request.type}${fault ? `(${fault})` : ''}`;
    if (fault === 'drop-request') return undefined;

    const response = request.type === 'open'
      ? await this.inject(dev, 'POST', 'sheets/find-or-open', {
        productNo: this.productNo, processGroup: 'cutting', resourceCd: '021', fseiban: this.productNo, fhincd: PREFIX, fhinmei: '品'
      })
      : await this.inject(dev, request.type === 'patch' ? 'PATCH' : 'POST',
        `sheets/${request.sheetId}${request.type === 'patch' ? '' : `/${request.type === 'transfer' ? 'transfer-edit-lock' : request.type}`}`,
        request.type === 'patch' ? request.body
          : request.type === 'transfer' ? { confirm: request.confirm }
            : request.type === 'finalize' ? {} : { reason: '試験' });
    if (response.statusCode >= 500) throw new Error(`決まりZ[サーバーが500を返さない]: ${where} ${response.body.slice(0, 300)}`);
    const after = await snapshot(this.productNo);
    const ok = response.statusCode < 300;
    const body = response.json() as Reply & { message?: string };
    const unchanged = JSON.stringify(after) === JSON.stringify(before);

    if (request.type === 'open') {
      if (!ok) throw new Error(`決まりR[票を開く要求は断られない]: ${response.statusCode} ${body.message}`);
      const existing = before.sheets.find((s) => s.status === 'DRAFT') ?? before.sheets.find((s) => s.status === 'FINALIZED');
      if (existing) {
        if (!unchanged || body.sheet.id !== existing.id) throw new Error(`決まりD[生きている票があれば同じ票を開き、何も変えない]: ${where}`);
      } else {
        const added = after.sheets.filter((s) => !before.sheets.some((b) => b.id === s.id));
        const kept = after.sheets.filter((s) => before.sheets.some((b) => b.id === s.id));
        if (added.length !== 1 || added[0]!.id !== body.sheet.id || added[0]!.status !== 'DRAFT' || added[0]!.quantity !== 1
          || added[0]!.rows !== 0 || added[0]!.lock !== deviceId || JSON.stringify(kept) !== JSON.stringify(before.sheets)) {
          throw new Error(`決まりD[票が無ければ空の下書きを1枚だけ作る]: ${where} ${JSON.stringify(added)}`);
        }
      }
    } else {
      const target = before.sheets.find((s) => s.id === request.sheetId)!;
      const expected = reasons(target, request, deviceId);
      if (ok && expected.length) {
        throw new Error(`決まりR[断る理由がある要求は受け付けない]: ${where} ${target.status} ${JSON.stringify(expected)}`);
      }
      if (!ok && !expected.some(([status, message]) => status === response.statusCode && body.message?.includes(message))) {
        throw new Error(`決まりR[理由の無い断り方をしない]: ${where} ${target.status} ${response.statusCode} ${body.message}`);
      }
      if (!ok) {
        count(stats.refused, `${response.statusCode} ${body.message}`);
        if (!unchanged) throw new Error(`決まりE[断った要求は何も変えない]: ${where} ${body.message}`);
      } else {
        const want = before.sheets.map((s) => s.id === target.id ? applied(s, request, deviceId) : s).map(comparable);
        const got = after.sheets.map(comparable);
        if (JSON.stringify(got) !== JSON.stringify(want)) {
          throw new Error(`決まりD[受け付けた要求の通りにだけ変わる]: ${where} 期待 ${want} 実際 ${got}`);
        }
        const now = after.sheets.find((s) => s.id === target.id)!;
        if ((request.type === 'patch' || request.type === 'transfer') && now.lockUntil <= Date.now()) {
          throw new Error(`決まりF[受け付けた端末が編集の占有を持つ]: ${where}`);
        }
      }
    }
    checkRules(after);
    if (fault === 'drop-reply') return undefined;
    if (!ok) {
      // 取消と確定と保存の失敗で、編集の占有の断りだけが引き継ぎの案内を出す。
      if (response.statusCode === 409 && body.message?.includes('別の端末で編集中') && screen.sheet?.status === 'DRAFT') screen.locked = true;
      return undefined;
    }
    return body;
  }

  private show(screen: Screen, reply: Reply) {
    screen.sheet = { id: reply.sheet.id, status: reply.sheet.status };
  }

  private resultsOf(screen: Screen): Body {
    return { quantity: 1, results: itemIds.map((id) => ({ pieceIndex: 0, templateItemId: id, value: screen.local[id]!.trim() || null })) };
  }

  private async apply(kind: Kind, [i = 0, n = 0]: number[]): Promise<boolean> {
    const dev = i % 2;
    const screen = this.screens[dev]!;
    const sheet = screen.sheet;
    const editable = sheet?.status === 'DRAFT' && !screen.locked;
    switch (kind) {
      case '開く': {
        const reply = await this.send(dev, { type: 'open' });
        if (!reply) return false;
        this.screens[dev] = { ...blank(), last: screen.last, sheet: { id: reply.sheet.id, status: reply.sheet.status }, local: localFrom(reply.sheet) };
        return true;
      }
      case '開き直し': {
        if (!sheet) return false;
        const response = await this.inject(dev, 'GET', `sheets/${sheet.id}`);
        if (response.statusCode !== 200) throw new Error(`決まりR[票の読み直しは断られない]: ${response.statusCode} ${response.body}`);
        const reply = response.json() as Reply;
        this.screens[dev] = { ...blank(), last: screen.last, sheet: { id: reply.sheet.id, status: reply.sheet.status }, local: localFrom(reply.sheet) };
        return true;
      }
      case '社員証': {
        if (!editable) return false;
        const who = employees[WHO[n % WHO.length]!];
        const tag = who?.tag ?? `${PREFIX}-unknown`;
        const reply = await this.send(dev, { type: 'patch', sheetId: sheet.id, body: { employeeTagUid: tag } });
        if (reply) this.show(screen, reply);
        else if (screen.locked) screen.pendingTag = tag;
        return !!reply;
      }
      case '入力': {
        if (!editable) return false;
        screen.local[itemIds[n % itemIds.length]!] = INPUTS[Math.floor(n / itemIds.length) % INPUTS.length]!;
        const reply = await this.send(dev, { type: 'patch', sheetId: sheet.id, body: this.resultsOf(screen) });
        if (reply) this.show(screen, reply);
        return !!reply;
      }
      case '確定': {
        if (!editable) return false;
        const saved = await this.send(dev, { type: 'patch', sheetId: sheet.id, body: this.resultsOf(screen) });
        if (!saved) return false; // 保存に失敗したら確定は送らない
        this.show(screen, saved);
        const reply = await this.send(dev, { type: 'finalize', sheetId: sheet.id });
        if (!reply) return false;
        this.show(screen, reply);
        const stored = (await snapshot(this.productNo)).sheets.find((s) => s.id === sheet.id)!;
        if (itemIds.some((id) => stored.values[id] !== number(screen.local[id]))) {
          throw new Error(`決まりI[確定した値は確定を押した画面の値]: ${JSON.stringify([stored.values, screen.local])}`);
        }
        return true;
      }
      case '取消・無効化': {
        if (!sheet || (sheet.status !== 'DRAFT' && sheet.status !== 'FINALIZED')) return false;
        const type = sheet.status === 'DRAFT' ? 'cancel' : 'invalidate';
        const reply = await this.send(dev, { type, sheetId: sheet.id });
        if (!reply) return false;
        if (type === 'cancel') screen.sheet = null; // 一覧へ移る
        else this.show(screen, reply);
        return true;
      }
      case '引き継ぐ': {
        // 画面は案内の「引き継ぐ」(confirm あり)。4回に1回は案内を経ない confirm なしの要求。
        const confirm = n % 4 !== 3;
        if (!sheet || (confirm && (!screen.locked || sheet.status !== 'DRAFT'))) return false;
        const reply = await this.send(dev, { type: 'transfer', sheetId: sheet.id, confirm });
        if (!reply) return false;
        const tag = screen.pendingTag;
        Object.assign(screen, { local: localFrom(reply.sheet), locked: false, pendingTag: null });
        this.show(screen, reply);
        if (tag) {
          const updated = await this.send(dev, { type: 'patch', sheetId: sheet.id, body: { employeeTagUid: tag } });
          if (updated) this.show(screen, updated);
        }
        return true;
      }
      case '3分経過': {
        const { count: expired } = await db.partMeasurementSheet.updateMany({
          where: { productNo: this.productNo, editLockExpiresAt: { not: null } },
          data: { editLockExpiresAt: new Date(Date.now() - 1000) }
        });
        return expired > 0;
      }
      case '再送': {
        // 同じ要求がもう一度届く。画面はその返事で内容を変えない。
        if (!screen.last) return false;
        return !!await this.send(dev, screen.last);
      }
      case '応答を失う': {
        this.fault = n % 2 ? 'drop-request' : 'drop-reply';
        return true;
      }
    }
  }

  /** 手順ごとの結果。効いた手順は 'o'、断られたか何もしなければ '-'。 */
  outcomes = '';

  async step([kind, values]: Step) {
    this.executed.push([kind, [...values]]);
    const done = await this.apply(kind, values);
    this.outcomes += done ? 'o' : '-';
    if (done) count(stats.commands, kind);
  }

  async statuses() {
    return (await snapshot(this.productNo)).sheets.map((s) => s.status);
  }
}

const KINDS = ['開く', '開き直し', '社員証', '入力', '確定', '取消・無効化', '引き継ぐ', '3分経過', '再送', '応答を失う'] as const;
type Kind = typeof KINDS[number];
const WEIGHTS: Record<Kind, number> = {
  開く: 3, 開き直し: 2, 社員証: 3, 入力: 6, 確定: 4, '取消・無効化': 2, 引き継ぐ: 3, '3分経過': 1, 再送: 2, 応答を失う: 2
};
/** 途中の段階から始めて、確定とその後まで届く回を増やす。values は [端末, 番号]。 */
const FILLED: Step[] = [['開く', [0]], ['社員証', [0, 0]], ['入力', [0, 0]], ['入力', [0, 1]]];
const STAGES: Step[][] = [[], [['開く', [0]], ['開く', [1]]], FILLED, [...FILLED, ['開く', [1]]]];
/** 手順、最後の票の状態、手順ごとの期待する結果(断られるべき手順は '-')。 */
const FIXED: [name: string, steps: Step[], statuses: string[], outcomes: string][] = [
  ['入力→確定→無効化→作り直し', [...FILLED, ['確定', [0]], ['再送', [0]], ['取消・無効化', [0]], ['再送', [0]], ['開く', [0]]],
    ['INVALIDATED', 'DRAFT'], 'ooooo-o-o'],
  ['取消→再送→作り直し', [...FILLED, ['開く', [1]], ['取消・無効化', [0]], ['再送', [0]], ['入力', [1, 2]], ['確定', [1]], ['開く', [1]]],
    ['CANCELLED', 'DRAFT'], 'oooooo---o'],
  ['別の端末は断られ、引き継いで確定', [...FILLED, ['開く', [1]], ['社員証', [1, 1]], ['引き継ぐ', [1, 3]], ['引き継ぐ', [1, 0]],
    ['入力', [0, 2]], ['入力', [1, 3]], ['取消・無効化', [0]], ['確定', [1]], ['引き継ぐ', [0, 0]], ['確定', [0]]], ['FINALIZED'], 'ooooo--o-o-o--'],
  ['占有が切れた後は別の端末が保存できる', [...FILLED, ['開く', [1]], ['3分経過', []], ['入力', [1, 2]], ['入力', [0, 4]],
    ['確定', [0]], ['引き継ぐ', [0, 0]], ['確定', [0]]], ['FINALIZED'], 'ooooooo--oo'],
  ['応答を失っても確定は1回', [...FILLED, ['応答を失う', [0, 1]], ['入力', [0, 2]], ['確定', [0]], ['応答を失う', [0, 0]], ['再送', [0]],
    ['確定', [0]], ['開き直し', [0]]], ['FINALIZED'], 'ooooo-oo--o'],
  ['開く・取消の応答を失う', [['応答を失う', [0, 0]], ['開く', [0]], ['開く', [0]], ['応答を失う', [0, 0]], ['取消・無効化', [0]],
    ['取消・無効化', [0]], ['開く', [0]]], ['CANCELLED', 'DRAFT'], 'o-oo--o'],
  ['無効・未登録の社員証と、断られる値', [['開く', [0]], ['社員証', [0, 4]], ['社員証', [0, 5]], ['入力', [0, 16]], ['確定', [0]],
    ['入力', [0, 18]], ['入力', [0, 0]], ['入力', [0, 1]], ['確定', [0]], ['社員証', [0, 1]], ['確定', [0]]], ['FINALIZED'], 'o-----oo-oo']
];

let runNumber = 0;
/** 1通りを、新しい製造番号で流す。 */
async function play(run: (terminals: Terminals) => Promise<unknown>) {
  const terminals = new Terminals(`${PREFIX}-${++runNumber}`);
  stats.runs++;
  await run(terminals);
  return terminals;
}

class Command implements AsyncCommand<object, Terminals> {
  constructor(private readonly kind: Kind, private readonly values: number[]) {}
  check = () => true;
  run = (_model: object, terminals: Terminals) => terminals.step([this.kind, this.values]);
  toString = () => `${this.kind}(${this.values.join(',')})`;
  [fc.cloneMethod] = () => new Command(this.kind, this.values);
}

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('測定の票の操作の並び', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  let templateId: string;
  let visualTemplateId: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../lib/prisma.js'));
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerPartMeasurementRoutes } = await import('../part-measurement/index.js');
    const helpers = await import('./helpers.js');
    app = Fastify();
    registerErrorHandler(app);
    await app.register(async (api) => registerPartMeasurementRoutes(api), { prefix: '/api' });

    for (const dev of [0, 1]) devices.push(await helpers.createTestClientDevice(`${PREFIX}-client-${dev}`));
    for (const who of [0, 1, 2]) {
      const tag = `${PREFIX}-tag-${who}`;
      const employee = await helpers.createTestEmployee({ displayName: `${PREFIX}-${who}`, nfcTagUid: tag });
      if (who === 2) await db.employee.update({ where: { id: employee.id }, data: { status: 'INACTIVE' } });
      employees.push({ id: employee.id, tag, active: who !== 2 });
    }
    visualTemplateId = (await db.partMeasurementVisualTemplate.create({
      data: { name: 'measurement-sheet-sequences', drawingImageRelativePath: `${PREFIX}.png`, searchDigits: '' }
    })).id;
    const item = { datumSurface: 'A面', measurementPoint: '点', markerXRatio: 0.2, markerYRatio: 0.3, decimalPlaces: 2,
      nominalValue: 10, lowerLimit: 9.8, upperLimit: 10.2 };
    const template = await db.partMeasurementTemplate.create({
      data: {
        fhincd: PREFIX, processGroup: 'CUTTING', resourceCd: '021', name: PREFIX, visualTemplateId,
        items: { create: [{ ...item, sortOrder: 0, measurementLabel: '外径' }, { ...item, sortOrder: 1, measurementLabel: '内径' }] }
      },
      include: { items: { orderBy: { sortOrder: 'asc' } } }
    });
    templateId = template.id;
    itemIds = template.items.map((row) => row.id);
  }, 60000);

  afterAll(async () => {
    // 準備の途中で落ちたときは消さない。
    if (db && templateId) {
      const bySheet = { fhincd: PREFIX };
      await db.partMeasurementResult.deleteMany({ where: { sheet: bySheet } });
      await db.partMeasurementSheet.deleteMany({ where: bySheet });
      await db.partMeasurementSession.deleteMany({ where: { productNo: { startsWith: `${PREFIX}-` } } });
      await db.partMeasurementTemplate.deleteMany({ where: { id: templateId } });
      await db.partMeasurementVisualTemplate.deleteMany({ where: { id: visualTemplateId } });
      await db.employee.deleteMany({ where: { id: { in: employees.map((e) => e.id) } } });
      await db.clientDevice.deleteMany({ where: { id: { in: devices.map((d) => d.id) } } });
    }
    await app?.close();
    await db?.$disconnect();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  }, 120000);

  it.skipIf(REPLAY).each(FIXED)('決まった手順: %s', async (_name, steps, statuses, outcomes) => {
    const terminals = await play(async (t) => { for (const step of steps) await t.step(step); });
    expect(terminals.outcomes).toEqual(outcomes);
    expect(await terminals.statuses()).toEqual(statuses);
  }, 120000);

  it.skipIf(REPLAY)('自動で作る操作の並び', async () => {
    Object.assign(stats, { runs: 0, saves: 0, commands: {}, refused: {} });
    const started = Date.now();
    let last: { steps: Step[]; error: unknown } | undefined;
    let other: unknown;
    let active: Promise<unknown> | undefined;
    const commandArbitraries = KINDS.flatMap((kind) => Array.from({ length: WEIGHTS[kind] }, () =>
      fc.tuple(fc.nat(1), fc.nat(39)).map(([i, n]) => new Command(kind, [i, n]))));
    try {
      await fc.assert(fc.asyncProperty(
        fc.nat(STAGES.length - 1),
        fc.commands(commandArbitraries, { maxCommands: MAX_COMMANDS, size: 'max' }),
        (stage, commands) => active = play(async (terminals) => {
          try {
            for (const step of STAGES[STAGES.length - 1 - stage]!) await terminals.step(step);
            await fc.asyncModelRun(() => ({ model: {}, real: terminals }), commands);
          } catch (error) {
            const steps = [...terminals.executed];
            if (!isDefect(error, steps)) other = error;
            else if (!last || steps.length <= last.steps.length) last = { steps, error };
            throw error;
          }
        }).then(() => undefined) // fast-check は void 以外の戻り値を不合格にする
      ), { numRuns: RUNS, seed: SEED, interruptAfterTimeLimit: TIME_LIMIT_MS, markInterruptAsFailure: false, endOnFailure: false });
    } finally {
      await (active as Promise<unknown> | undefined)?.catch(() => undefined);
      console.log(`測定の票 ${stats.runs} 通り、成功: ${JSON.stringify(stats.commands)}、断られた: ${JSON.stringify(stats.refused)}`);
      emit({
        type: 'random', seed: SEED, runs: stats.runs, saves: stats.saves, commands: stats.commands,
        interrupted: Date.now() - started >= TIME_LIMIT_MS,
        failure: last ? { ...describeFailure(last.error), steps: last.steps } : null,
        error: other ? (other instanceof Error ? other.message : String(other)).slice(0, 600) : null
      });
    }
    if (last) throw last.error;
  }, 900000);

  it.skipIf(!REPLAY)('渡された手順の再生', async () => {
    const failed: string[] = [];
    for (const { id, steps } of REPLAY!) {
      let terminals: Terminals | undefined;
      try {
        await play(async (t) => { terminals = t; for (const step of steps) await t.step(step); });
        emit({ type: 'replay', id, ok: true });
      } catch (error) {
        failed.push(id);
        emit(isDefect(error, terminals?.executed ?? [])
          ? { type: 'replay', id, ok: false, ...describeFailure(error) }
          : { type: 'replay', id, error: describeFailure(error).message });
      }
    }
    expect(failed).toEqual([]);
  }, 900000);
});
