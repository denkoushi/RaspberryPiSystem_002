/**
 * 検査図面の「測定の票」(記録表)の操作を、本物の API と DB で2台の端末から組み合わせて流す。
 * 画面は KioskInspectionDrawingEditPage と usePartMeasurementSheetActions が覚える内容と送る内容を写した模型
 * (React なので動かさない。600ms の自動保存は、入力1回につき1回の送信にする)。
 * 送る中身と返事の反映は、画面と同じ MeasurementSheetDraft が決める。
 * 他の端末が保存して、この画面に出していない値は、保存で消えない(食い違いとして断られ、何も変わらない)。
 */
import Fastify, { type FastifyInstance } from 'fastify';
import * as fc from 'fast-check';
import type { AsyncCommand } from 'fast-check';
import { resolve } from 'node:path';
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
/** expiredSaves は占有が切れた後にサーバーへ届いた測定値の保存、conflicts は食い違いで断られた保存。 */
const stats = {
  runs: 0, saves: 0, commands: {} as Record<string, number>, refused: {} as Record<string, number>, expiredSaves: 0, conflicts: 0
};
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
      rows: s.results.filter((r) => r.value !== null).length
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

type Body = {
  employeeTagUid?: string; quantity?: number;
  results?: { pieceIndex: number; templateItemId: string; value: string | null }[];
  base?: unknown;
};
type Conflict = { quantity?: number | null; cells: { pieceIndex: number; templateItemId: string; value: string | null }[] };
type Draft = {
  cells: Record<string, string>;
  quantityInput: string;
  reset(sheet: Reply['sheet']): void;
  buildPatch(items: { id: string }[]): Body;
  hasUnsaved(items: { id: string }[]): boolean;
  merge(sheet: Reply['sheet'], sent?: Body): boolean;
  markUnconfirmed(sent: Body): void;
  resolveConflict(conflict: Conflict, keep: 'saved' | 'mine'): void;
};
let web: {
  MeasurementSheetDraft: new () => Draft;
  resultKey(pieceIndex: number, itemId: string): string;
  readMeasurementSheetConflict(e: unknown): Conflict | null;
};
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
  draft: Draft;
  /** この画面が出した「票の欄=値」 */
  shown: Set<string>;
  /** 食い違いで断られ、どちらを残すか選ぶのを待っている */
  conflict: Conflict | null;
  /** 保存の返事で他の端末の値が画面に入った回数 */
  othersChanged: number;
  /** 「別端末が編集中」を出した後。引き継ぐか読み直すまで入力できない。 */
  locked: boolean;
  pendingTag: string | null;
  /** 最後に送った要求と、送った画面が出していた値 */
  last: { request: Request; shown: Set<string> } | null;
};
const blank = (): Screen => ({
  sheet: null, draft: new web.MeasurementSheetDraft(), shown: new Set(), conflict: null, othersChanged: 0,
  locked: false, pendingTag: null, last: null
});
const items = () => itemIds.map((id) => ({ id }));

type Reply = {
  sheet: {
    id: string; status: string; quantity: number | null; results: { pieceIndex: number; templateItemId: string; value: unknown }[];
  };
  mode?: string;
};

/** 画面に出ている値を覚える。 */
function remember(screen: Screen) {
  for (const id of itemIds) {
    const value = number(screen.draft.cells[web.resultKey(0, id)]);
    if (value !== null) screen.shown.add(`${screen.sheet?.id}:${id}=${value}`);
  }
}

function opened(reply: Reply, last: Screen['last']): Screen {
  const screen: Screen = { ...blank(), last, sheet: { id: reply.sheet.id, status: reply.sheet.status } };
  screen.draft.reset(reply.sheet);
  screen.draft.quantityInput = '1';
  remember(screen);
  return screen;
}

class Terminals {
  readonly executed: Step[] = [];
  readonly screens = [blank(), blank()];
  private fault: null | 'drop-request' | 'drop-reply' = null;
  /** 直前の要求は、端末に返事が届かなかった */
  private lost = false;
  /** 「票:欄」の値を最後に変えた端末 */
  private changedBy = new Map<string, number>();

  constructor(readonly productNo: string) {}

  private inject(dev: number, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
    return app.inject({
      method, url: `/api/part-measurement/${url}`, headers: { 'x-client-key': devices[dev]!.apiKey },
      ...(payload ? { payload } : {})
    });
  }

  /** 書き込みを1回送り、前後の DB を決まりと比べる。端末に返事が届かなければ undefined。 */
  private async send(dev: number, request: Request, resend?: Screen['last']): Promise<Reply | undefined> {
    const screen = this.screens[dev]!;
    const shown = resend?.shown ?? screen.shown;
    screen.last = { request, shown };
    const fault = this.fault;
    this.fault = null;
    this.lost = fault !== null;
    stats.saves++;
    const before = await snapshot(this.productNo);
    const deviceId = devices[dev]!.id;
    const where = `端末${dev} ${request.type}${fault ? `(${fault})` : ''}`;
    if (fault === 'drop-request') return undefined;
    if (request.type === 'patch' && request.body.results) {
      const target = before.sheets.find((s) => s.id === request.sheetId)!;
      if (target.lock && target.lockUntil <= Date.now()) stats.expiredSaves++;
    }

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
      const results = request.type === 'patch' ? request.body.results ?? [] : [];
      const key = (id: string) => `${target.id}:${id}`;
      const conflict = web.readMeasurementSheetConflict({ response: { status: response.statusCode, data: response.json() } });
      if (conflict) {
        stats.conflicts++;
        if (expected.some(([status]) => status !== 400)) {
          throw new Error(`決まりR[先に断る理由がある要求は食い違いにしない]: ${where} ${JSON.stringify(expected)}`);
        }
        const wrong = conflict.quantity !== undefined
          || conflict.cells.some((c) => number(c.value) !== target.values[c.templateItemId]);
        if (wrong) throw new Error(`決まりK[食い違いは今の値を知らせる]: ${where} ${JSON.stringify([conflict, target.values])}`);
        if (!resend && !conflict.cells.some((c) => this.changedBy.get(key(c.templateItemId)) === 1 - dev)) {
          throw new Error(`決まりK[他の端末が変えていない保存は断らない]: ${where} ${JSON.stringify(conflict)}`);
        }
        count(stats.refused, `${response.statusCode} ${body.message}`);
        if (!unchanged) throw new Error(`決まりE[断った要求は何も変えない]: ${where} ${body.message}`);
        checkRules(after);
        // 再送の返事で、画面は内容を変えない。
        if (!fault && !resend) screen.conflict = conflict;
        return undefined;
      }
      if (ok) {
        const hidden = results.filter((r) => {
          const current = target.values[r.templateItemId];
          return current !== null && current !== number(r.value) && this.changedBy.get(key(r.templateItemId)) === 1 - dev
            && !shown.has(`${key(r.templateItemId)}=${current}`);
        });
        if (hidden.length) {
          throw new Error(`決まりJ[他の端末が入れ、画面に出していない値は保存で消えない]: ${where} ${JSON.stringify([hidden, target.values])}`);
        }
        for (const r of results) {
          if (number(r.value) !== target.values[r.templateItemId]) this.changedBy.set(key(r.templateItemId), dev);
        }
      }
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

  /** 画面の保存。送る中身と、返事の有る無しごとの扱いは MeasurementSheetDraft に任せる。 */
  private async save(dev: number): Promise<Reply | undefined> {
    const screen = this.screens[dev]!;
    const patch = screen.draft.buildPatch(items());
    const reply = await this.send(dev, { type: 'patch', sheetId: screen.sheet!.id, body: patch });
    if (!reply) {
      if (this.lost) screen.draft.markUnconfirmed(patch);
      return undefined;
    }
    if (screen.draft.merge(reply.sheet, patch)) screen.othersChanged++;
    this.show(screen, reply);
    remember(screen);
    return reply;
  }

  private async apply(kind: Kind, [i = 0, n = 0]: number[]): Promise<boolean> {
    const dev = i % 2;
    const screen = this.screens[dev]!;
    const sheet = screen.sheet;
    // 食い違いの確認を出している間は、入力も社員証も確定もできない。
    const editable = sheet?.status === 'DRAFT' && !screen.locked && !screen.conflict;
    switch (kind) {
      case '開く': {
        const reply = await this.send(dev, { type: 'open' });
        if (!reply) return false;
        this.screens[dev] = opened(reply, screen.last);
        return true;
      }
      case '開き直し': {
        if (!sheet) return false;
        const response = await this.inject(dev, 'GET', `sheets/${sheet.id}`);
        if (response.statusCode !== 200) throw new Error(`決まりR[票の読み直しは断られない]: ${response.statusCode} ${response.body}`);
        this.screens[dev] = opened(response.json() as Reply, screen.last);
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
        const value = INPUTS[Math.floor(n / itemIds.length) % INPUTS.length]!;
        const id = itemIds[n % itemIds.length]!;
        screen.draft.cells = { ...screen.draft.cells, [web.resultKey(0, id)]: value };
        remember(screen);
        return !!await this.save(dev);
      }
      case '確定': {
        if (!editable) return false;
        const pressed = { ...screen.draft.cells };
        const othersChanged = screen.othersChanged;
        if (!await this.save(dev)) return false; // 保存に失敗したら確定は送らない
        if (screen.othersChanged !== othersChanged) return false; // 他の端末の値が入ったら、確かめるまで確定は送らない
        const reply = await this.send(dev, { type: 'finalize', sheetId: sheet.id });
        if (!reply) return false;
        this.show(screen, reply);
        const stored = (await snapshot(this.productNo)).sheets.find((s) => s.id === sheet.id)!;
        if (itemIds.some((id) => stored.values[id] !== number(pressed[web.resultKey(0, id)]))) {
          throw new Error(`決まりI[確定した値は確定を押した画面の値]: ${JSON.stringify([stored.values, pressed])}`);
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
        Object.assign(screen, { locked: false, pendingTag: null });
        this.show(screen, reply);
        screen.draft.merge(reply.sheet);
        remember(screen);
        if (tag) {
          const updated = await this.send(dev, { type: 'patch', sheetId: sheet.id, body: { employeeTagUid: tag } });
          if (updated) this.show(screen, updated);
        }
        // 引き継いだ画面は、残っている入力を自動保存する。
        if (!screen.conflict && screen.draft.hasUnsaved(items())) await this.save(dev);
        return true;
      }
      case '食い違いの選択': {
        const { conflict } = screen;
        if (!conflict || !sheet) return false;
        screen.draft.resolveConflict(conflict, n % 2 ? 'mine' : 'saved');
        screen.conflict = null;
        // 確認に出した値は、この画面が見た値
        for (const c of conflict.cells) {
          if (c.value !== null) screen.shown.add(`${sheet.id}:${c.templateItemId}=${Number(c.value)}`);
        }
        remember(screen);
        return !!await this.save(dev);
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
        return !!await this.send(dev, screen.last.request, screen.last);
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

const KINDS = ['開く', '開き直し', '社員証', '入力', '確定', '取消・無効化', '引き継ぐ', '3分経過', '再送', '応答を失う', '食い違いの選択'] as const;
type Kind = typeof KINDS[number];
const WEIGHTS: Record<Kind, number> = {
  開く: 3, 開き直し: 2, 社員証: 3, 入力: 6, 確定: 4, '取消・無効化': 2, 引き継ぐ: 3, '3分経過': 2, 再送: 2, 応答を失う: 2, 食い違いの選択: 4
};
/** 途中の段階から始めて、確定とその後まで届く回を増やす。values は [端末, 番号]。 */
const FILLED: Step[] = [['開く', [0]], ['社員証', [0, 0]], ['入力', [0, 0]], ['入力', [0, 1]]];
/** 端末0の画面が知らないうちに、端末1が値を変えた所。 */
const STALE: Step[] = [...FILLED, ['開く', [1]], ['3分経過', []], ['入力', [1, 2]], ['3分経過', []]];
const STAGES: Step[][] = [[], [['開く', [0]], ['開く', [1]]], FILLED, [...FILLED, ['開く', [1]]], STALE];
/** 手順、最後の票の状態、手順ごとの期待する結果(断られるべき手順は '-')。 */
const FIXED: [name: string, steps: Step[], statuses: string[], outcomes: string][] = [
  ['入力→確定→無効化→作り直し', [...FILLED, ['確定', [0]], ['再送', [0]], ['取消・無効化', [0]], ['再送', [0]], ['開く', [0]]],
    ['INVALIDATED', 'DRAFT'], 'ooooo-o-o'],
  ['取消→再送→作り直し', [...FILLED, ['開く', [1]], ['取消・無効化', [0]], ['再送', [0]], ['入力', [1, 2]], ['確定', [1]], ['開く', [1]]],
    ['CANCELLED', 'DRAFT'], 'oooooo---o'],
  ['別の端末は断られ、引き継いで確定', [...FILLED, ['開く', [1]], ['社員証', [1, 1]], ['引き継ぐ', [1, 3]], ['引き継ぐ', [1, 0]],
    ['入力', [0, 2]], ['入力', [1, 3]], ['取消・無効化', [0]], ['確定', [1]], ['引き継ぐ', [0, 0]], ['確定', [0]]], ['FINALIZED'], 'ooooo--o-o-o--'],
  ['占有が切れた後は別の端末が保存できる', [...FILLED, ['開く', [1]], ['3分経過', []], ['入力', [1, 2]], ['入力', [0, 4]],
    ['確定', [0]], ['引き継ぐ', [0, 0]], ['確定', [0]], ['食い違いの選択', [0, 1]], ['確定', [0]]], ['FINALIZED'], 'ooooooo--o-oo'],
  ['古い画面の同じ欄の保存は断り、保存済みの値か自分の値を選ぶ', [...STALE, ['入力', [0, 4]], ['確定', [0]], ['食い違いの選択', [0, 0]],
    ['3分経過', []], ['入力', [1, 4]], ['3分経過', []], ['入力', [0, 0]], ['食い違いの選択', [0, 1]], ['確定', [0]]],
    ['FINALIZED'], 'oooooooo--oooo-oo'],
  ['他の端末の値が入った確定は送らず、確かめてから確定する', [...STALE, ['確定', [0]], ['確定', [0]]], ['FINALIZED'], 'oooooooo-o'],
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
    const draftModule = `${resolve(process.cwd(), '../web/src')}/features/part-measurement/measurementSheetDraft`;
    web = (await import(draftModule)) as typeof web;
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
    Object.assign(stats, { runs: 0, saves: 0, commands: {}, refused: {}, expiredSaves: 0, conflicts: 0 });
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
      console.log(`占有切れの後の保存 ${stats.expiredSaves}、食い違い ${stats.conflicts}`);
      console.log(`測定の票 ${stats.runs} 通り、成功: ${JSON.stringify(stats.commands)}、断られた: ${JSON.stringify(stats.refused)}`);
      emit({
        type: 'random', seed: SEED, runs: stats.runs, saves: stats.saves, commands: stats.commands,
        interrupted: Date.now() - started >= TIME_LIMIT_MS,
        failure: last ? { ...describeFailure(last.error), steps: last.steps } : null,
        error: other ? (other instanceof Error ? other.message : String(other)).slice(0, 600) : null
      });
    }
    if (last) throw last.error;
    expect(stats.expiredSaves, '占有が切れた後の保存が起きている').toBeGreaterThan(0);
    expect(stats.conflicts, '食い違いが起きている').toBeGreaterThan(0);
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
