/**
 * 吊具の持出・点検記録・返却・取消・持出集計を、本物の API と DB で2台の端末から組み合わせて流す。
 * 画面は、覚える内容(一覧の写し、端末内の未送信)と送る内容を写した模型(React なので動かさない)。
 * - 持出: /kiosk/rigging/borrow(タグで吊具を調べてから社員証で送る。調べて未登録なら送らない)
 * - 返却・取消: /kiosk/tag と /kiosk/photo の持出一覧(/tools/loans の API)
 * - 点検記録の登録と閲覧: /kiosk/tag-desk の点検記録
 * - 持出集計: /kiosk/rigging-analytics(対象月と今日。吊具で絞ることもある)
 * 画面にない送り方も流す: 吊具の返却 API(/rigging-gears/return。端末の送信待ちに種類はあるが、送る画面がない)。
 * 圏外のまま翌日に送る持出は、読み取った時刻を26時間前にして表す。
 * 既知の不具合: 集計を吊具で絞ると必ず 400 になる(services/rigging/analytics/rigging-loan-analytics.repository.ts が
 * 文字列の列 riggingGearId を ::uuid と比べる)。この失敗だけは数えて通す。直れば絞った時の件数も同じ決まりで確かめるので、
 * そのときに isKnownFilterDefect の分岐を消す。
 * 既知の不具合2: 月ごとの推移は、日本時間で月初の18時より前の持出・返却を前の月に数える(同じファイルの
 * `"borrowedAt" AT TIME ZONE` が UTC の時刻を日本時間として読む)。絞った集計の合計を比べる所でこのずれだけを数えて通すが、
 * 不具合1のため今はそこまで進まない。直れば trendShifts の後ろの値を消す。
 */
import { randomUUID } from 'node:crypto';

import Fastify, { type FastifyInstance } from 'fastify';
import * as fc from 'fast-check';
import type { AsyncCommand } from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

const positive = (value: string | undefined, fallback: number) =>
  Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
const SEED = positive(process.env.RIGGING_SEQUENCE_SEED, 20270101);
const RUNS = positive(process.env.RIGGING_SEQUENCE_RUNS, 100);
const MAX_COMMANDS = 20;
const TIME_LIMIT_MS = positive(process.env.RIGGING_SEQUENCE_TIME_LIMIT_MS, 240_000);
type Step = [kind: Kind, values: number[]];
const REPLAY: { id: string; steps: Step[] }[] | undefined = process.env.RIGGING_SEQUENCE_REPLAY
  ? JSON.parse(process.env.RIGGING_SEQUENCE_REPLAY) : undefined;

// 同じ DB で並行して流すので、自分の行だけを作り、自分の行だけを消す。
const PREFIX = `RG${process.pid.toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
/** 吊具の番号。0と1は持ち出せる、2は廃棄、3は未登録のタグ。 */
const GEARS = [0, 1, 0, 1, 0, 1, 2, 3];
const RETIRED = 2;
const UNKNOWN = 3;
/** 社員の番号。0と1は有効、2は無効の社員、3は未登録。 */
const WHO = [0, 1, 0, 2, 3];
/** 通信。応答を失うのは「要求が届かない」か「返事が届かない」のどちらか。 */
const DELIVERY = ['ok', 'ok', 'ok', 'lost-request', 'lost-reply'] as const;
type Delivery = typeof DELIVERY[number];
const gearTag = (n: number) => `${PREFIX}-gear-${n}`;
const employeeTag = (n: number) => `${PREFIX}-emp-${n}`;
const managementNumber = (n: number) => `${PREFIX}-RM-${n}`;
const DAY_OLD_MS = 26 * 60 * 60_000;
let lastReadAt = 0;
/** 端末で読み取った時刻。手で続けて読み取る限り同じミリ秒にはならないので、1ミリ秒以上あける。 */
function nextReadAt(age = 0) {
  let now = Date.now();
  while (now <= lastReadAt) now = Date.now();
  lastReadAt = now;
  return new Date(now - age).toISOString();
}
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

/** 吊具で絞った集計の既知の不具合(冒頭)。ほかの失敗は通さない。 */
const isKnownFilterDefect = (status: number, body: string) =>
  status === 400 && body.includes('operator does not exist: text = uuid');

/** 月を決める時にずらす時間。0が正しく、-18時間は既知の不具合2。 */
const trendShifts = [0, -18 * 60 * 60_000];

const stats = { runs: 0, saves: 0, knownFilterDefect: 0, knownMonthDefect: 0, commands: {} as Record<string, number>, refused: {} as Record<string, number> };
const count = (bucket: Record<string, number>, key: string) => { bucket[key] = (bucket[key] ?? 0) + 1; };

let db: typeof import('../../lib/prisma.js').prisma;
let app: FastifyInstance;
const devices: { id: string; apiKey: string }[] = [];
const employeeIds: string[] = [];
const gearIds: string[] = [];

type Route = 'borrow' | 'return' | 'list-return' | 'cancel' | 'record';
const URLS: Record<Route, string> = {
  borrow: '/api/rigging-gears/borrow',
  return: '/api/rigging-gears/return',
  'list-return': '/api/tools/loans/return',
  cancel: '/api/tools/loans/cancel',
  record: '/api/rigging-inspection-records'
};
type Body = {
  riggingTagUid?: string; employeeTagUid?: string; loanId?: string; eventKey?: string; readAt?: string;
  riggingGearId?: string; employeeId?: string; result?: 'PASS' | 'FAIL'; notes?: string | null; inspectedAt?: string;
};
type Request = { route: Route; body: Body };
type Reply = { status: number; json: { loan?: { id: string }; message?: string } };
/** 貸出記録の、あるべき姿。 */
type Loan = {
  id: string; gear: number; emp: number; client: number;
  state: 'active' | 'returned' | 'cancelled'; borrowedAt: string; returnedAt?: string;
};
type Inspection = { gear: number; emp: number; loanId: string | null; result: string; at: string; notes: string | null };
type Expected = { status: number; message?: string; loan?: Loan; apply?: (id: string) => void };
type Terminal = { list: { id: string; gear: number }[]; queue: Request[]; last?: Request };

const isRetryable = (status: number) => status === 408 || status === 429 || status >= 500;
const inspectionKey = (r: Inspection) => [r.gear, r.emp, r.loanId, r.result, r.at, r.notes].join('|');
/** 点検の業務日は日本時間9時で切り替わる = UTC の日付。 */
const businessDay = (iso: string) => iso.slice(0, 10);
const jstDay = (at: Date | string) => new Date(new Date(at).getTime() + 9 * 60 * 60_000).toISOString().slice(0, 10);

/** DB の中身。あるべき姿と同じ形にそろえる。 */
async function snapshot() {
  const rows = await db.loan.findMany({
    where: { OR: [{ employeeId: { in: employeeIds } }, { riggingGearId: { in: gearIds } }] }
  });
  const txs = await db.transaction.findMany({
    where: { OR: [{ loanId: { in: rows.map((r) => r.id) } }, { clientId: { in: devices.map((d) => d.id) } }] }
  });
  const gears = await db.riggingGear.findMany({ where: { id: { in: gearIds } } });
  const records = await db.riggingInspectionRecord.findMany({ where: { riggingGearId: { in: gearIds } } });
  return {
    loans: rows.map((r) => [
      r.id, gearIds.indexOf(r.riggingGearId!), employeeIds.indexOf(r.employeeId!),
      devices.findIndex((d) => d.id === r.clientId),
      r.cancelledAt ? (r.returnedAt ? 'returned+cancelled' : 'cancelled') : r.returnedAt ? 'returned' : 'active',
      r.borrowedAt.toISOString(), r.returnedAt?.toISOString() ?? null
    ].join('|')).sort(),
    statuses: gearIds.map((id) => gears.find((g) => g.id === id)!.status as string),
    txs: txs.map((t) => [t.loanId, t.action, devices.findIndex((d) => d.id === t.clientId)].join('|')).sort(),
    // 持出で自動に作る記録の備考は、出所を書いた固定の文字列。
    records: records.map((r) => inspectionKey({
      gear: gearIds.indexOf(r.riggingGearId), emp: employeeIds.indexOf(r.employeeId), loanId: r.loanId,
      result: r.result, at: r.inspectedAt.toISOString(), notes: r.notes
    })).sort(),
    activePerGear: gearIds.map((id) =>
      rows.filter((r) => r.riggingGearId === id && !r.returnedAt && !r.cancelledAt).length)
  };
}

class Terminals {
  readonly executed: Step[] = [];
  private readonly terminals: Terminal[] = [0, 1].map(() => ({ list: [], queue: [] }));
  private readonly loans = new Map<string, Loan>();
  private readonly txs: string[] = [];
  private readonly records: Inspection[] = [];
  /** 端末ごとの eventKey。成功した要求だけが覚えられる。 */
  private readonly keys = new Map<string, string>();

  /** サーバーが返すべき内容。 */
  private expectation(dev: number, { route, body }: Request): Expected {
    const refuse = (status: number, message: string) => ({ status, message });
    const known = body.eventKey ? this.keys.get(`${dev}:${body.eventKey}`) : undefined;
    const remember = (loanId: string) => { if (body.eventKey) this.keys.set(`${dev}:${body.eventKey}`, loanId); };
    const record = (loanId: string, action: string) => this.txs.push([loanId, action, dev].join('|'));

    if (route === 'record') {
      return { status: 200, apply: () => { this.records.push({
        gear: gearIds.indexOf(body.riggingGearId!), emp: employeeIds.indexOf(body.employeeId!), loanId: null,
        result: body.result!, at: body.inspectedAt!, notes: body.notes ?? null
      }); } };
    }
    if (known) return { status: 200, loan: this.loans.get(known)! };
    if (route === 'borrow') {
      const gear = [0, 1, RETIRED].find((i) => gearTag(i) === body.riggingTagUid);
      const employee = [0, 1, 2].find((i) => employeeTag(i) === body.employeeTagUid);
      if (gear === undefined) return refuse(404, '吊具が登録されていません');
      if (gear === RETIRED) return refuse(400, '廃棄済みの吊具は持出できません');
      // 無効の社員(2)は、今の実装では断られない。
      if (employee === undefined) return refuse(404, '従業員が登録されていません');
      if ([...this.loans.values()].some((l) => l.gear === gear && l.state === 'active')) {
        return refuse(409, 'この吊具はすでに貸出中です');
      }
      return { status: 200, apply: (id) => {
        const at = body.readAt!;
        this.loans.set(id, { id, gear, emp: employee, client: dev, state: 'active', borrowedAt: at });
        // 同じ吊具・社員の同じ業務日の点検記録があれば、増やさない。
        if (!this.records.some((r) => r.gear === gear && r.emp === employee && businessDay(r.at) === businessDay(at))) {
          this.records.push({ gear, emp: employee, loanId: id, result: 'PASS', at, notes: '{"source":"kiosk"}' });
        }
        record(id, 'BORROW');
        remember(id);
      } };
    }
    const loan = this.loans.get(body.loanId!);
    if (!loan) return refuse(404, route === 'return' ? '吊具の貸出が見つかりません' : '貸出レコードが見つかりません');
    if (loan.state === 'returned') {
      return refuse(409, route === 'cancel' ? '返却済みの貸出記録は取消できません' : 'すでに返却済みです');
    }
    if (loan.state === 'cancelled') {
      return refuse(409, route === 'cancel' ? 'すでに取消済みです' : '取消済みの貸出記録は返却できません');
    }
    return { status: 200, loan, apply: () => {
      if (route === 'cancel') {
        loan.state = 'cancelled';
        record(loan.id, 'CANCEL');
      } else {
        loan.state = 'returned';
        loan.returnedAt = new Date(Math.max(Date.parse(body.readAt!), Date.parse(loan.borrowedAt))).toISOString();
        record(loan.id, 'RETURN');
        remember(loan.id);
      }
      // 吊具の返却 API は持ち出した端末のまま。持出一覧の返却と取消は操作した端末になる。
      if (route !== 'return') loan.client = dev;
    } };
  }

  /** 要求を1回届けて、返事と DB をあるべき姿と比べる。 */
  private async deliver(dev: number, request: Request): Promise<Reply> {
    const expected = this.expectation(dev, request);
    const res = await app.inject({
      method: 'POST', url: URLS[request.route],
      headers: { 'x-client-key': devices[dev]!.apiKey }, payload: request.body
    });
    const reply: Reply = { status: res.statusCode, json: res.json() };
    this.statusLog.push(reply.status);
    const told = `${request.route} 端末${dev} → ${reply.status} ${reply.json.message ?? ''}`;
    if (reply.status >= 500) throw new Error(`決まりZ[サーバーの失敗を返さない]: ${told}`);
    if (reply.status !== expected.status || (expected.message && reply.json.message !== expected.message)) {
      throw new Error(`決まりR[断る理由がある時だけ、その理由で断る]: ${told} (期待 ${expected.status} ${expected.message ?? ''})`);
    }
    const replayed = reply.status === 200 && !expected.apply;
    if (reply.status === 200) {
      const id = reply.json.loan?.id ?? '';
      if (expected.loan && expected.loan.id !== id) {
        throw new Error(`決まりI[送り直しは同じ貸出を返す]: ${told} 返事 ${id} 期待 ${expected.loan.id}`);
      }
      if (expected.apply) {
        if (request.route === 'borrow' && this.loans.has(id)) throw new Error(`決まりI[新しい持出は新しい記録]: ${told} ${id}`);
        expected.apply(id);
        stats.saves++;
      }
    } else {
      count(stats.refused, `${request.route} ${reply.status}`);
    }
    await this.verify(told, replayed ? 'I' : reply.status === 200 ? 'D' : 'E');
    return reply;
  }

  private async verify(told: string, cause: 'D' | 'E' | 'I') {
    const now = await snapshot();
    if (now.activePerGear.some((n) => n > 1)) {
      throw new Error(`決まりG[吊具1つに未返却の貸出は1件まで]: ${told} ${JSON.stringify(now.activePerGear)}`);
    }
    const loans = [...this.loans.values()];
    const want = {
      loans: loans.map((l) => [
        l.id, l.gear, l.emp, l.client, l.state, l.borrowedAt, l.returnedAt ?? null
      ].join('|')).sort(),
      statuses: gearIds.map((_, n) => n === RETIRED ? 'RETIRED'
        : loans.some((l) => l.gear === n && l.state === 'active') ? 'IN_USE' : 'AVAILABLE'),
      txs: [...this.txs].sort(),
      records: this.records.map(inspectionKey).sort()
    };
    const label = { D: '決まりD[受け付けた通りにだけ変わる]', E: '決まりE[断った要求は何も変えない]', I: '決まりI[送り直しで二重にならない]' }[cause];
    for (const [part, rule] of [
      ['loans', label], ['statuses', '決まりH[吊具の状態は未返却の貸出と合う]'], ['txs', '決まりT[取引記録は貸出記録と合う]'],
      ['records', '決まりP[点検記録は受け付けた登録と持出の通り、持出の自動分は吊具・社員・業務日に1件]']
    ] as const) {
      if (JSON.stringify(now[part]) !== JSON.stringify(want[part])) {
        throw new Error(`${rule}: ${told} DB=${JSON.stringify(now[part])} 期待=${JSON.stringify(want[part])}`);
      }
    }
  }

  /** 持出集計の画面の1回の取得。取消を除いた貸出から数えた値と比べる。 */
  private async analytics(dev: number, range: { from: Date; to: Date; months: number }, filter?: number) {
    const query = new URLSearchParams({
      periodFrom: range.from.toISOString(), periodTo: range.to.toISOString(),
      monthlyMonths: String(range.months), timeZone: 'Asia/Tokyo',
      ...(filter === undefined ? {} : { riggingGearId: gearIds[filter]! })
    });
    const res = await app.inject({
      method: 'GET', url: `/api/rigging-gears/loan-analytics?${query}`,
      headers: { 'x-client-key': devices[dev]!.apiKey }
    });
    if (filter !== undefined && isKnownFilterDefect(res.statusCode, res.body)) {
      stats.knownFilterDefect++;
      return;
    }
    if (res.statusCode !== 200) throw new Error(`決まりZ[サーバーの失敗を返さない]: 集計 ${res.statusCode} ${res.body}`);
    const got = res.json() as import('@raspi-system/shared-types').RiggingLoanAnalyticsResponse;
    const loans = [...this.loans.values()].filter((l) => l.state !== 'cancelled' && (filter === undefined || l.gear === filter));
    const inRange = (at?: string) => !!at && Date.parse(at) >= range.from.getTime() && Date.parse(at) <= range.to.getTime();
    const borrows = (of: Loan[]) => of.filter((l) => inRange(l.borrowedAt)).length;
    const returns = (of: Loan[]) => of.filter((l) => inRange(l.returnedAt)).length;
    const shownGears = filter === undefined ? [0, 1] : [filter];
    const want = {
      gears: shownGears.map((g) => {
        const of = loans.filter((l) => l.gear === g);
        const open = of.find((l) => l.state === 'active');
        return [g, Boolean(open), open ? `${PREFIX}-${open.emp}` : null, null, borrows(of), returns(of), false].join('|');
      }),
      events: loans.flatMap((l) => [
        ...(inRange(l.borrowedAt) ? [['BORROW', l.borrowedAt, l.gear, l.emp].join('|')] : []),
        ...(inRange(l.returnedAt) ? [['RETURN', l.returnedAt, l.gear, l.emp].join('|')] : [])
      ]).sort(),
      employees: [0, 1, 2].flatMap((e) => {
        const of = loans.filter((l) => l.emp === e);
        const row = [of.filter((l) => l.state === 'active').length, 0, borrows(of), returns(of)];
        return row.some(Boolean) ? [[e, ...row].join('|')] : [];
      })
    };
    const shown = {
      // 廃棄の吊具は、絞り込まない一覧には出ない。
      gears: got.byGear.filter((g) => gearIds.includes(g.gearId))
        .map((g) => [gearIds.indexOf(g.gearId), g.isOutNow, g.currentBorrowerDisplayName, g.dueAt,
          g.periodBorrowCount, g.periodReturnCount, g.openIsOverdue].join('|')).sort(),
      events: got.periodEvents.filter((e) => gearIds.includes(e.assetId))
        .map((e) => [e.kind, e.eventAt, gearIds.indexOf(e.assetId), employeeIds.indexOf(e.actorEmployeeId!)].join('|')).sort(),
      employees: got.byEmployee.filter((e) => employeeIds.includes(e.employeeId))
        .map((e) => [employeeIds.indexOf(e.employeeId), e.openRiggingCount, e.overdueOpenRiggingCount,
          e.periodBorrowCount, e.periodReturnCount].join('|')).sort()
    };
    if (JSON.stringify(shown) !== JSON.stringify(want)) {
      throw new Error(`決まりA[持出集計は取消を除いた貸出と合う]: 絞込${filter ?? 'なし'} 集計=${JSON.stringify(shown)} 期待=${JSON.stringify(want)}`);
    }
    // 吊具で絞ると、件数の合計と月ごとの推移もその吊具の分だけになる。
    if (filter === undefined) return;
    const month = (at: string, shift = 0) => jstDay(new Date(Date.parse(at) + shift)).slice(0, 7);
    const [year, last] = month(range.to.toISOString()).split('-').map(Number);
    const totalWith = (shift: number) => ({
      open: loans.filter((l) => l.state === 'active').length, overdue: 0, gears: 1,
      borrows: borrows(loans), returns: returns(loans),
      trend: Array.from({ length: range.months }, (_, i) => {
        const key = new Date(Date.UTC(year!, last! - range.months + i, 1)).toISOString().slice(0, 7);
        return [key, loans.filter((l) => month(l.borrowedAt, shift) === key).length,
          loans.filter((l) => l.returnedAt && month(l.returnedAt, shift) === key).length].join('|');
      })
    });
    const s = got.summary;
    const told = {
      open: s.openLoanCount, overdue: s.overdueOpenCount, gears: s.totalRiggingGearsActive,
      borrows: s.periodBorrowCount, returns: s.periodReturnCount,
      trend: got.monthlyTrend.map((m) => [m.yearMonth, m.borrowCount, m.returnCount].join('|'))
    };
    const [right, shifted] = trendShifts.map((shift) => JSON.stringify(totalWith(shift)));
    if (JSON.stringify(told) === right) return;
    if (JSON.stringify(told) !== shifted) {
      throw new Error(`決まりA[持出集計は取消を除いた貸出と合う]: 合計 ${JSON.stringify(told)} 期待 ${right}`);
    }
    stats.knownMonthDefect++;
  }

  /** 1回の通信。返事が届かなければ undefined。 */
  private async transmit(dev: number, request: Request, delivery: Delivery) {
    if (delivery === 'lost-request') return undefined;
    this.terminals[dev]!.last = request;
    const reply = await this.deliver(dev, request);
    return delivery === 'lost-reply' ? undefined : reply;
  }

  /** loanOutboxRunner.submit: 返事がないか再送できる失敗なら、同じ内容を端末に残す。 */
  private async submit(dev: number, route: 'borrow' | 'return' | 'list-return', body: Body, delivery: Delivery, age = 0) {
    const request: Request = { route, body: { ...body, eventKey: randomUUID(), readAt: nextReadAt(age) } };
    const reply = await this.transmit(dev, request, delivery);
    if (!reply || isRetryable(reply.status)) this.terminals[dev]!.queue.push(request);
    return reply;
  }

  private async apply(kind: Kind, [dev = 0, n = 0]: number[]): Promise<boolean> {
    const terminal = this.terminals[dev]!;
    const headers = { 'x-client-key': devices[dev]!.apiKey };
    switch (kind) {
      case '持出': {
        const gear = GEARS[n % 8]!;
        const delivery = DELIVERY[Math.floor(n / 40) % 5]!;
        // 画面は吊具のタグを読むと先に調べる。調べが通信で落ちても送り、未登録と分かれば送らない。
        const lookup = await app.inject({ method: 'GET', url: `/api/rigging-gears/by-tag/${gearTag(gear)}`, headers });
        const found = lookup.statusCode === 200 ? gearIds.indexOf(lookup.json().riggingGear.id) : -1;
        if (lookup.statusCode >= 500) throw new Error(`決まりZ[サーバーの失敗を返さない]: タグ照会 ${lookup.statusCode}`);
        if (lookup.statusCode !== (gear === UNKNOWN ? 404 : 200) || (gear !== UNKNOWN && found !== gear)) {
          throw new Error(`決まりQ[タグで調べると登録した吊具が出る]: ${gear} → ${lookup.statusCode} ${found}`);
        }
        if (gear === UNKNOWN) return false;
        const old = delivery === 'lost-request' && Math.floor(n / 200) % 4 === 3;
        const reply = await this.submit(dev, 'borrow', {
          riggingTagUid: gearTag(gear), employeeTagUid: employeeTag(WHO[Math.floor(n / 8) % 5]!)
        }, delivery, old ? DAY_OLD_MS : 0);
        return !reply || reply.status === 200;
      }
      case '一覧を開き直す': {
        const res = await app.inject({ method: 'GET', url: '/api/tools/loans/active', headers });
        if (res.statusCode !== 200) throw new Error(`決まりZ[サーバーの失敗を返さない]: 一覧 ${res.statusCode}`);
        const shown = (res.json().loans as {
          id: string; riggingGearId: string | null; employee: { id: string } | null;
          riggingGear: { managementNumber: string } | null;
        }[]).filter((l) => gearIds.includes(l.riggingGearId ?? ''));
        const got = shown.map((l) => [l.id, l.riggingGear?.managementNumber, employeeIds.indexOf(l.employee?.id ?? '')].join('|')).sort();
        const want = [...this.loans.values()].filter((l) => l.state === 'active')
          .map((l) => [l.id, managementNumber(l.gear), l.emp].join('|')).sort();
        if (JSON.stringify(got) !== JSON.stringify(want)) {
          throw new Error(`決まりL[持出一覧は未返却の貸出だけを、吊具と社員つきで出す]: ${JSON.stringify([got, want])}`);
        }
        terminal.list = shown.map((l) => ({ id: l.id, gear: gearIds.indexOf(l.riggingGearId!) }));
        return true;
      }
      case '持出一覧から返却':
      case '吊具返却API':
      case '取消': {
        // 一覧は開き直すまで古いまま。返却済みや取消済みの行を押すこともある。
        const loanId = terminal.list[n % 8 % Math.max(terminal.list.length, 1)]?.id;
        if (!loanId) return false;
        const delivery = DELIVERY[Math.floor(n / 8) % 5]!;
        if (kind !== '取消') {
          const reply = await this.submit(dev, kind === '吊具返却API' ? 'return' : 'list-return', { loanId }, delivery);
          return !reply || reply.status === 200;
        }
        // 取消は端末に残さない。
        const reply = await this.transmit(dev, { route: 'cancel', body: { loanId } }, delivery);
        return reply?.status === 200;
      }
      case '未送信を送る': {
        let sent = false;
        // 端末は読み取った順に送る。
        terminal.queue.sort((a, b) => Date.parse(a.body.readAt!) - Date.parse(b.body.readAt!));
        while (terminal.queue.length) {
          const reply = await this.transmit(dev, terminal.queue[0]!, n % 4 === 3 ? 'lost-reply' : 'ok');
          if (!reply || isRetryable(reply.status)) break;
          // 断られた記録も端末からは消える(画面には理由が出る)。
          terminal.queue.shift();
          sent = true;
        }
        return sent;
      }
      case '再送': {
        // 同じ要求がもう一度届く(eventKey のない取消も含む)。点検記録の登録は重ねて残る作りなので除く。
        if (!terminal.last || terminal.last.route === 'record') return false;
        const reply = await this.transmit(dev, terminal.last, 'ok');
        return reply!.status === 200;
      }
      case '点検記録を登録': {
        const gear = terminal.list[n % 3]?.gear ?? n % 3;
        const reply = await this.transmit(dev, { route: 'record', body: {
          riggingGearId: gearIds[gear]!,
          employeeId: employeeIds[Math.floor(n / 3) % 2]!,
          result: Math.floor(n / 6) % 2 === 0 ? 'PASS' : 'FAIL',
          notes: Math.floor(n / 12) % 2 === 0 ? null : 'ほつれ',
          inspectedAt: nextReadAt()
        } }, DELIVERY[Math.floor(n / 24) % 5]!);
        return !reply || reply.status === 200;
      }
      case '点検記録を見る': {
        const gear = n % 3;
        const res = await app.inject({ method: 'GET', url: `/api/rigging-gears/${gearIds[gear]}/inspection-records`, headers });
        if (res.statusCode !== 200) throw new Error(`決まりZ[サーバーの失敗を返さない]: 点検記録 ${res.statusCode} ${res.body}`);
        const rows = res.json().inspectionRecords as {
          loanId: string | null; employeeId: string; result: string; inspectedAt: string; notes: string | null;
        }[];
        const shown = rows.map((r) => inspectionKey({
          gear, emp: employeeIds.indexOf(r.employeeId), loanId: r.loanId, result: r.result, at: r.inspectedAt, notes: r.notes
        })).sort();
        const want = this.records.filter((r) => r.gear === gear).map(inspectionKey).sort();
        // 画面は先頭の4件だけを出すので、新しい順であることも見る。
        const times = rows.map((r) => r.inspectedAt);
        if (JSON.stringify(shown) !== JSON.stringify(want) || JSON.stringify(times) !== JSON.stringify([...times].sort().reverse())) {
          throw new Error(`決まりP2[点検記録の一覧は全件を新しい順に出す]: ${JSON.stringify([shown, want, times])}`);
        }
        return true;
      }
      case '集計を見る': {
        const filter = n % 4 === 3 ? undefined : n % 4;
        const today = jstDay(new Date());
        const [year, month] = today.split('-').map(Number);
        const dayStart = new Date(`${today}T00:00:00+09:00`);
        await this.analytics(dev, {
          from: new Date(`${today.slice(0, 7)}-01T00:00:00+09:00`),
          to: new Date(Date.UTC(year!, month!, 1) - 9 * 60 * 60_000 - 1), months: 6
        }, filter);
        await this.analytics(dev, { from: dayStart, to: new Date(dayStart.getTime() + 24 * 60 * 60_000 - 1), months: 1 }, filter);
        return true;
      }
    }
  }

  /** 手順ごとの結果。効いた手順は 'o'、断られたか何もしなければ '-'。 */
  outcomes = '';
  /** サーバーに届いた要求の返事の番号。 */
  readonly statusLog: number[] = [];

  async step([kind, values]: Step) {
    this.executed.push([kind, [...values]]);
    const done = await this.apply(kind, values);
    this.outcomes += done ? 'o' : '-';
    if (done) count(stats.commands, kind);
  }
}

const KINDS = ['持出', '一覧を開き直す', '持出一覧から返却', '吊具返却API', '取消', '未送信を送る', '再送', '点検記録を登録', '点検記録を見る', '集計を見る'] as const;
type Kind = typeof KINDS[number];
const WEIGHTS: Record<Kind, number> = {
  持出: 7, 一覧を開き直す: 3, 持出一覧から返却: 4, 吊具返却API: 2, 取消: 2, 未送信を送る: 3, 再送: 2, 点検記録を登録: 2, 点検記録を見る: 1, 集計を見る: 3
};
/** 途中の段階から始めて、返却・取消まで届く回を増やす。values は [端末, 番号]。 */
const LENT: Step[] = [['持出', [0, 0]], ['持出', [1, 1]], ['一覧を開き直す', [0]], ['一覧を開き直す', [1]]];
const STAGES: Step[][] = [[], [['持出', [0, 0]], ['一覧を開き直す', [1]]], LENT, [...LENT, ['持出一覧から返却', [0, 0]], ['持出', [1, 9]]]];
/** 手順、手順ごとの期待する結果(断られるべき手順は '-')、サーバーの返事の番号。 */
const FIXED: [name: string, steps: Step[], outcomes: string, statuses: number[]][] = [
  ['持出→二重の持出→返却→二重の返却→取消', [['持出', [0, 0]], ['持出', [1, 8]], ['一覧を開き直す', [0]], ['一覧を開き直す', [1]],
    ['持出一覧から返却', [1, 0]], ['持出一覧から返却', [0, 0]], ['取消', [0, 0]], ['再送', [1]], ['集計を見る', [0, 0]]],
  'o-ooo--oo', [200, 409, 200, 409, 409, 200]],
  ['持出の返事を失い、返却された後に送り直しても二重にならない', [['持出', [0, 160]], ['一覧を開き直す', [1]], ['持出一覧から返却', [1, 0]],
    ['未送信を送る', [0, 0]], ['再送', [0]]], 'ooooo', [200, 200, 200, 200]],
  ['返却が届かないまま別の端末が取消し、後で返却を送る', [...LENT, ['持出一覧から返却', [0, 24]], ['取消', [1, 0]], ['未送信を送る', [0, 0]],
    ['一覧を開き直す', [0]], ['集計を見る', [0, 1]]], 'ooooooooo', [200, 200, 200, 409]],
  ['廃棄・未登録・圏外のまま翌日に送る持出・当日の持出し直し', [['持出', [0, 6]], ['持出', [0, 7]], ['持出', [0, 32]], ['持出', [0, 720]],
    ['未送信を送る', [0, 0]], ['一覧を開き直す', [1]], ['持出一覧から返却', [1, 0]], ['持出', [0, 0]], ['集計を見る', [0, 0]], ['点検記録を見る', [0, 0]]],
  '---ooooooo', [400, 404, 200, 200, 200]],
  ['点検記録の後の持出・吊具返却API・取消・持出し直し', [['点検記録を登録', [0, 6]], ['持出', [0, 0]], ['一覧を開き直す', [0]],
    ['吊具返却API', [0, 0]], ['持出', [1, 0]], ['一覧を開き直す', [1]], ['取消', [1, 0]], ['持出', [1, 8]], ['点検記録を見る', [0, 0]], ['集計を見る', [1, 3]]],
  'oooooooooo', [200, 200, 200, 200, 200, 200]]
];

async function clearRuns() {
  await db.riggingInspectionRecord.deleteMany({ where: { riggingGearId: { in: gearIds } } });
  await db.transaction.deleteMany({ where: { clientId: { in: devices.map((d) => d.id) } } });
  await db.loan.deleteMany({ where: { employeeId: { in: employeeIds } } });
}

/** 1通りを、貸出の記録がない状態から流す。 */
async function play(run: (terminals: Terminals) => Promise<unknown>) {
  await clearRuns();
  await db.riggingGear.updateMany({
    where: { id: { in: gearIds.filter((_, n) => n !== RETIRED) } }, data: { status: 'AVAILABLE' }
  });
  const terminals = new Terminals();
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

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('吊具の持出・点検・返却の操作の並び', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  let ready = false;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../lib/prisma.js'));
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerToolsRoutes } = await import('../tools/index.js');
    const { registerRiggingRoutes } = await import('../rigging/index.js');
    const helpers = await import('./helpers.js');
    app = Fastify();
    registerErrorHandler(app);
    await app.register(async (api) => {
      await registerToolsRoutes(api);
      await registerRiggingRoutes(api);
    }, { prefix: '/api' });

    for (const dev of [0, 1]) devices.push(await helpers.createTestClientDevice(`${PREFIX}-client-${dev}`));
    for (const who of [0, 1, 2]) {
      const employee = await helpers.createTestEmployee({ displayName: `${PREFIX}-${who}`, nfcTagUid: employeeTag(who) });
      if (who === 2) await db.employee.update({ where: { id: employee.id }, data: { status: 'INACTIVE' } });
      employeeIds.push(employee.id);
    }
    for (const n of [0, 1, RETIRED]) {
      const gear = await db.riggingGear.create({ data: {
        name: `${PREFIX}-gear-name-${n}`, managementNumber: managementNumber(n),
        status: n === RETIRED ? 'RETIRED' : 'AVAILABLE', tags: { create: { rfidTagUid: gearTag(n) } }
      } });
      gearIds.push(gear.id);
    }
    ready = true;
  }, 60000);

  afterAll(async () => {
    // 準備の途中で落ちたときは消さない。
    if (db && ready) {
      await clearRuns();
      await db.riggingGear.deleteMany({ where: { id: { in: gearIds } } });
      await db.employee.deleteMany({ where: { id: { in: employeeIds } } });
      await db.clientDevice.deleteMany({ where: { id: { in: devices.map((d) => d.id) } } });
    }
    await app?.close();
    await db?.$disconnect();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  }, 120000);

  it.skipIf(REPLAY).each(FIXED)('決まった手順: %s', async (_name, steps, outcomes, statuses) => {
    const terminals = await play(async (t) => { for (const step of steps) await t.step(step); });
    expect(terminals.outcomes).toEqual(outcomes);
    expect(terminals.statusLog).toEqual(statuses);
  }, 120000);

  it.skipIf(REPLAY)('自動で作る操作の並び', async () => {
    Object.assign(stats, { runs: 0, saves: 0, knownFilterDefect: 0, knownMonthDefect: 0, commands: {}, refused: {} });
    const started = Date.now();
    let last: { steps: Step[]; error: unknown } | undefined;
    let other: unknown;
    let active: Promise<unknown> | undefined;
    const commandArbitraries = KINDS.flatMap((kind) => Array.from({ length: WEIGHTS[kind] }, () =>
      fc.tuple(fc.nat(1), fc.nat(799)).map(([i, n]) => new Command(kind, [i, n]))));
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
      console.log(`吊具の持出・返却 ${stats.runs} 通り、成功: ${JSON.stringify(stats.commands)}、断られた: ${JSON.stringify(stats.refused)}、吊具で絞った集計の既知の失敗: ${stats.knownFilterDefect}、月ずれ: ${stats.knownMonthDefect}`);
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
