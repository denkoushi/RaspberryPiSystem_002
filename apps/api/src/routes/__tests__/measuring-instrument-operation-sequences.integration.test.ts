/**
 * 計測機器の持出・点検記録・返却・取消を、本物の API と DB で2台の端末から組み合わせて流す。
 * 画面(/kiosk/instruments/borrow、持出画面の持出一覧、/admin/tools/inspection-records)は、
 * 覚える内容(一覧の写し、端末内の未送信)と送る内容を写した模型(React なので動かさない)。
 * 画面にない送り方も流す: 計測機器の返却 API(その画面は今は開けない)と、タグなし機器の NG 持出(画面は送らない)。
 */
import { randomUUID } from 'node:crypto';

import Fastify, { type FastifyInstance } from 'fastify';
import * as fc from 'fast-check';
import type { AsyncCommand } from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

const positive = (value: string | undefined, fallback: number) =>
  Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
const SEED = positive(process.env.MEASURING_INSTRUMENT_SEQUENCE_SEED, 20270101);
const RUNS = positive(process.env.MEASURING_INSTRUMENT_SEQUENCE_RUNS, 100);
const MAX_COMMANDS = 20;
const TIME_LIMIT_MS = positive(process.env.MEASURING_INSTRUMENT_SEQUENCE_TIME_LIMIT_MS, 240_000);
type Step = [kind: Kind, values: number[]];
const REPLAY: { id: string; steps: Step[] }[] | undefined = process.env.MEASURING_INSTRUMENT_SEQUENCE_REPLAY
  ? JSON.parse(process.env.MEASURING_INSTRUMENT_SEQUENCE_REPLAY) : undefined;

// 同じ DB で並行して流すので、自分の行だけを作り、自分の行だけを消す。
const PREFIX = `MI${process.pid.toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
/** 機器の番号。0と1はタグあり、2はタグなし(一覧から選ぶ)、3は廃棄、4は未登録のタグ。 */
const INSTRUMENTS = [0, 1, 0, 1, 2, 3, 4];
const TAGLESS = 2;
const RETIRED = 3;
/** 社員の番号。0と1は有効、2は無効の社員、3は未登録。 */
const WHO = [0, 1, 0, 2, 3];
/** 通信。応答を失うのは「要求が届かない」か「返事が届かない」のどちらか。 */
const DELIVERY = ['ok', 'ok', 'ok', 'lost-request', 'lost-reply'] as const;
type Delivery = typeof DELIVERY[number];
const instrumentTag = (n: number) => `${PREFIX}-inst-${n}`;
const employeeTag = (n: number) => `${PREFIX}-emp-${n}`;
let lastReadAt = 0;
/**
 * 端末で読み取った時刻。手で続けて読み取る限り同じミリ秒にはならないので、1ミリ秒以上あける。
 * （同じ計測機器で同じ時刻の持出が2件あると、集計の記録の一意の組が重なり、2件目が残らない。）
 */
function nextReadAt() {
  let now = Date.now();
  while (now <= lastReadAt) now = Date.now();
  lastReadAt = now;
  return new Date(now).toISOString();
}
const managementNumber = (n: number) => `${PREFIX}-MN-${n}`;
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

const stats = { runs: 0, saves: 0, commands: {} as Record<string, number>, refused: {} as Record<string, number> };
const count = (bucket: Record<string, number>, key: string) => { bucket[key] = (bucket[key] ?? 0) + 1; };

let db: typeof import('../../lib/prisma.js').prisma;
let loanEvents: import('../../services/measuring-instruments/measuring-instrument-loan-event.service.js').MeasuringInstrumentLoanEventService;
let app: FastifyInstance;
let adminToken: string;
const devices: { id: string; apiKey: string }[] = [];
const employeeIds: string[] = [];
const instrumentIds: string[] = [];
const genreIds: string[] = [];
/** 0と1は機器のジャンルの項目、2は別のジャンルの項目。 */
const pointIds: string[] = [];

type Route = 'borrow' | 'return' | 'list-return' | 'cancel' | 'record';
const URLS: Record<Exclude<Route, 'record'>, string> = {
  borrow: '/api/measuring-instruments/borrow',
  return: '/api/measuring-instruments/return',
  'list-return': '/api/tools/loans/return',
  cancel: '/api/tools/loans/cancel'
};
type Body = {
  instrumentTagUid?: string; instrumentId?: string; employeeTagUid?: string; inspectionItemIds?: string[];
  loanId?: string; eventKey?: string; readAt?: string;
  employeeId?: string; inspectionItemId?: string; result?: 'PASS' | 'FAIL'; inspectedAt?: string;
};
type Request = { route: Route; body: Body; instrument?: number };
type Reply = { status: number; json: { loan?: { id: string }; message?: string } };
/** 貸出記録の、あるべき姿。 */
type Loan = {
  id: string; instrument: number; emp: number; client: number;
  state: 'active' | 'returned' | 'cancelled'; borrowedAt: string; returnedAt?: string;
};
type Expected = { status: number; message?: string; loan?: Loan; apply?: (id: string) => void };
type Terminal = { list: { id: string; instrument: number }[]; queue: Request[]; last?: Request };

const isRetryable = (status: number) => status === 408 || status === 429 || status >= 500;
const recordKey = (instrument: number, loanId: string | null, emp: number, point: number, result: string, at: string) =>
  [instrument, loanId, emp, point, result, at].join('|');

/** DB の中身。あるべき姿と同じ形にそろえる。 */
async function snapshot() {
  const rows = await db.loan.findMany({
    where: { OR: [{ employeeId: { in: employeeIds } }, { measuringInstrumentId: { in: instrumentIds } }] }
  });
  const loanIds = rows.map((r) => r.id);
  const txs = await db.transaction.findMany({
    where: { OR: [{ loanId: { in: loanIds } }, { clientId: { in: devices.map((d) => d.id) } }] }
  });
  const instruments = await db.measuringInstrument.findMany({ where: { id: { in: instrumentIds } } });
  const records = await db.inspectionRecord.findMany({ where: { measuringInstrumentId: { in: instrumentIds } } });
  const events = await db.measuringInstrumentLoanEvent.findMany({ where: { managementNumber: { startsWith: `${PREFIX}-` } } });
  return {
    loans: rows.map((r) => [
      r.id, instrumentIds.indexOf(r.measuringInstrumentId!), employeeIds.indexOf(r.employeeId!),
      devices.findIndex((d) => d.id === r.clientId),
      r.cancelledAt ? (r.returnedAt ? 'returned+cancelled' : 'cancelled') : r.returnedAt ? 'returned' : 'active',
      r.borrowedAt.toISOString(), r.returnedAt?.toISOString() ?? null
    ].join('|')).sort(),
    statuses: instrumentIds.map((id) => instruments.find((i) => i.id === id)!.status as string),
    txs: txs.map((t) => [t.loanId, t.action, devices.findIndex((d) => d.id === t.clientId)].join('|')).sort(),
    records: records.map((r) => recordKey(
      instrumentIds.indexOf(r.measuringInstrumentId), r.loanId, employeeIds.indexOf(r.employeeId),
      pointIds.indexOf(r.inspectionItemId), r.result, r.inspectedAt.toISOString()
    )).sort(),
    events: events.map((e) => [(e.raw as { loanId?: string }).loanId, e.action, e.eventAt.toISOString()].join('|')).sort(),
    activePerInstrument: instrumentIds.map((id) =>
      rows.filter((r) => r.measuringInstrumentId === id && !r.returnedAt && !r.cancelledAt).length)
  };
}

class Terminals {
  readonly executed: Step[] = [];
  private readonly terminals: Terminal[] = [0, 1].map(() => ({ list: [], queue: [] }));
  private readonly loans = new Map<string, Loan>();
  private readonly txs: string[] = [];
  private readonly records: string[] = [];
  /** 端末ごとの eventKey。成功した要求だけが覚えられる。 */
  private readonly keys = new Map<string, string>();

  /** サーバーが返すべき内容。 */
  private expectation(dev: number, { route, body, instrument }: Request): Expected {
    const refuse = (status: number, message: string) => ({ status, message });
    const known = body.eventKey ? this.keys.get(`${dev}:${body.eventKey}`) : undefined;
    const remember = (loanId: string) => { if (body.eventKey) this.keys.set(`${dev}:${body.eventKey}`, loanId); };
    const record = (loanId: string, action: string) => this.txs.push([loanId, action, dev].join('|'));

    if (route === 'record') {
      const point = pointIds.indexOf(body.inspectionItemId!);
      if (point === 2) return refuse(400, '点検項目と計測機器ジャンルの整合が取れていません');
      return { status: 200, apply: () => { this.records.push(recordKey(
        instrument!, body.loanId ?? null, employeeIds.indexOf(body.employeeId!), point, body.result!, body.inspectedAt!
      )); } };
    }
    if (known) return { status: 200, loan: this.loans.get(known)! };
    if (route === 'borrow') {
      const n = body.instrumentId ? instrumentIds.indexOf(body.instrumentId)
        : [0, 1, RETIRED].find((i) => instrumentTag(i) === body.instrumentTagUid);
      const employee = [0, 1, 2].find((i) => employeeTag(i) === body.employeeTagUid);
      if (n === undefined) return refuse(404, '計測機器が登録されていません');
      if (n === RETIRED) return refuse(400, '廃棄済みの計測機器は持出できません');
      // 無効の社員(2)は、今の実装では断られない。
      if (employee === undefined) return refuse(404, '従業員が登録されていません');
      if ([...this.loans.values()].some((l) => l.instrument === n && l.state === 'active')) {
        return refuse(409, 'この計測機器はすでに貸出中です');
      }
      const points = (body.inspectionItemIds ?? []).map((id) => pointIds.indexOf(id));
      if (points.includes(2)) return refuse(400, '計測機器の点検項目が一致しません');
      return { status: 200, apply: (id) => {
        this.loans.set(id, { id, instrument: n, emp: employee, client: dev, state: 'active', borrowedAt: body.readAt! });
        // 送った点検項目は、持出の時刻の合格として1件ずつ残る。NG は何も送らない。
        for (const point of new Set(points)) this.records.push(recordKey(n, id, employee, point, 'PASS', body.readAt!));
        record(id, 'BORROW');
        remember(id);
      } };
    }
    const loan = this.loans.get(body.loanId!);
    if (!loan) return refuse(404, '貸出レコードが見つかりません');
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
      // 計測機器の返却画面は持ち出した端末のまま。持出一覧の返却と取消は操作した端末になる。
      if (route !== 'return') loan.client = dev;
    } };
  }

  /** 要求を1回届けて、返事と DB をあるべき姿と比べる。 */
  private async deliver(dev: number, request: Request): Promise<Reply> {
    const expected = this.expectation(dev, request);
    const res = await app.inject({
      method: 'POST',
      url: request.route === 'record'
        ? `/api/measuring-instruments/${instrumentIds[request.instrument!]}/inspection-records`
        : URLS[request.route],
      // 点検記録の画面は管理者のログイン、ほかは端末の鍵。
      headers: request.route === 'record'
        ? { authorization: `Bearer ${adminToken}` } : { 'x-client-key': devices[dev]!.apiKey },
      payload: request.body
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
    if (now.activePerInstrument.some((n) => n > 1)) {
      throw new Error(`決まりG[1台の機器に未返却の貸出は1件まで]: ${told} ${JSON.stringify(now.activePerInstrument)}`);
    }
    const loans = [...this.loans.values()];
    const want = {
      loans: loans.map((l) => [
        l.id, l.instrument, l.emp, l.client, l.state, l.borrowedAt, l.returnedAt ?? null
      ].join('|')).sort(),
      statuses: instrumentIds.map((_, n) => n === RETIRED ? 'RETIRED'
        : loans.some((l) => l.instrument === n && l.state === 'active') ? 'IN_USE' : 'AVAILABLE'),
      txs: [...this.txs].sort(),
      records: [...this.records].sort(),
      events: loans.flatMap((l) => [
        [l.id, '持ち出し', l.borrowedAt].join('|'),
        ...(l.returnedAt ? [[l.id, '返却', l.returnedAt].join('|')] : [])
      ]).sort()
    };
    const label = { D: '決まりD[受け付けた通りにだけ変わる]', E: '決まりE[断った要求は何も変えない]', I: '決まりI[送り直しで二重にならない]' }[cause];
    for (const [part, rule] of [
      ['loans', label], ['statuses', '決まりH[機器の状態は未返却の貸出と合う]'], ['txs', '決まりT[取引記録は貸出記録と合う]'],
      ['records', '決まりP[点検記録は受け付けた点検の通り]'], ['events', '決まりS[持出・返却の集計の記録は貸出と1件ずつ合う]']
    ] as const) {
      if (JSON.stringify(now[part]) !== JSON.stringify(want[part])) {
        throw new Error(`${rule}: ${told} DB=${JSON.stringify(now[part])} 期待=${JSON.stringify(want[part])}`);
      }
    }
    // サイネージの「今日の持出中」。
    const shown = (await loanEvents.getTodayBorrowedRowsJst())
      .map((row) => String(row.loanId)).filter((id) => this.loans.has(id));
    const closed = shown.filter((id) => this.loans.get(id)!.state !== 'active');
    if (closed.length) throw new Error(`決まりS2[返却・取消した貸出は持出中に出ない]: ${told} ${JSON.stringify(closed)}`);
  }

  /** 1回の通信。返事が届かなければ undefined。 */
  private async transmit(dev: number, request: Request, delivery: Delivery) {
    if (delivery === 'lost-request') return undefined;
    this.terminals[dev]!.last = request;
    const reply = await this.deliver(dev, request);
    return delivery === 'lost-reply' ? undefined : reply;
  }

  /** loanOutboxRunner.submit: 返事がないか再送できる失敗なら、同じ内容を端末に残す。 */
  private async submit(dev: number, route: 'borrow' | 'return' | 'list-return', body: Body, delivery: Delivery) {
    const request: Request = { route, body: { ...body, eventKey: randomUUID(), readAt: nextReadAt() } };
    const reply = await this.transmit(dev, request, delivery);
    if (!reply || isRetryable(reply.status)) this.terminals[dev]!.queue.push(request);
    return reply;
  }

  private async apply(kind: Kind, [dev = 0, n = 0]: number[]): Promise<boolean> {
    const terminal = this.terminals[dev]!;
    const headers = { 'x-client-key': devices[dev]!.apiKey };
    switch (kind) {
      case '持出':
      case 'NG持出': {
        const instrument = INSTRUMENTS[n % 7]!;
        const body: Body = { employeeTagUid: employeeTag(WHO[Math.floor(n / 7) % 5]!) };
        // タグのない機器は一覧から選ぶので ID を送る。
        if (instrument === TAGLESS) body.instrumentId = instrumentIds[TAGLESS]!;
        else body.instrumentTagUid = instrumentTag(instrument);
        if (kind === '持出') {
          // 4回に1回ずつ: 点検項目を読み込めないまま圏外で持ち出す(項目なし)、読み込んだ後に項目がジャンルから外れた。
          const points = Math.floor(n / 175) % 4;
          body.inspectionItemIds = points === 2 ? [] : points === 3 ? [pointIds[0]!, pointIds[2]!] : pointIds.slice(0, 2);
        }
        const reply = await this.submit(dev, 'borrow', body, DELIVERY[Math.floor(n / 35) % 5]!);
        return !reply || reply.status === 200;
      }
      case '一覧を開き直す': {
        const res = await app.inject({ method: 'GET', url: '/api/tools/loans/active', headers });
        if (res.statusCode !== 200) throw new Error(`決まりZ[サーバーの失敗を返さない]: 一覧 ${res.statusCode}`);
        const shown = (res.json().loans as { id: string; measuringInstrumentId: string | null }[])
          .filter((l) => instrumentIds.includes(l.measuringInstrumentId ?? ''));
        const active = [...this.loans.values()].filter((l) => l.state === 'active').map((l) => l.id);
        if (JSON.stringify(shown.map((l) => l.id).sort()) !== JSON.stringify(active.sort())) {
          throw new Error(`決まりL[持出一覧は未返却の貸出だけ]: ${JSON.stringify([shown.map((l) => l.id), active])}`);
        }
        terminal.list = shown.map((l) => ({ id: l.id, instrument: instrumentIds.indexOf(l.measuringInstrumentId!) }));
        return true;
      }
      case '返却':
      case '持出一覧から返却':
      case '取消': {
        // 一覧は開き直すまで古いまま。返却済みや取消済みの行を押すこともある。
        const loanId = terminal.list[n % 8 % Math.max(terminal.list.length, 1)]?.id;
        if (!loanId) return false;
        const delivery = DELIVERY[Math.floor(n / 8) % 5]!;
        if (kind !== '取消') {
          const reply = await this.submit(dev, kind === '返却' ? 'return' : 'list-return', { loanId }, delivery);
          return !reply || reply.status === 200;
        }
        // 取消は端末に残さない。
        const reply = await this.transmit(dev, { route: 'cancel', body: { loanId } }, delivery);
        return reply?.status === 200;
      }
      case '未送信を送る': {
        let sent = false;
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
        // 同じ要求がもう一度届く(eventKey のない取消も含む)。
        if (!terminal.last) return false;
        const reply = await this.transmit(dev, terminal.last, 'ok');
        return reply!.status === 200;
      }
      case '点検記録を登録': {
        const row = terminal.list[n % 3];
        const instrument = row?.instrument ?? n % 3;
        const reply = await this.transmit(dev, { route: 'record', instrument, body: {
          ...(row && Math.floor(n / 3) % 2 === 0 ? { loanId: row.id } : {}),
          employeeId: employeeIds[Math.floor(n / 6) % 2]!,
          inspectionItemId: pointIds[Math.floor(n / 12) % 3]!,
          result: Math.floor(n / 36) % 2 === 0 ? 'PASS' : 'FAIL',
          inspectedAt: new Date().toISOString()
        } }, 'ok');
        return reply!.status === 200;
      }
      case '点検記録を見る': {
        const instrument = n % 3;
        const res = await app.inject({
          method: 'GET', url: `/api/measuring-instruments/${instrumentIds[instrument]}/inspection-records`,
          headers: { authorization: `Bearer ${adminToken}` }
        });
        if (res.statusCode !== 200) throw new Error(`決まりZ[サーバーの失敗を返さない]: 点検記録 ${res.statusCode} ${res.body}`);
        const shown = (res.json().inspectionRecords as {
          loanId: string | null; employeeId: string; inspectionItemId: string; result: string; inspectedAt: string;
        }[]).map((r) => recordKey(instrument, r.loanId, employeeIds.indexOf(r.employeeId),
          pointIds.indexOf(r.inspectionItemId), r.result, r.inspectedAt)).sort();
        const want = this.records.filter((r) => r.startsWith(`${instrument}|`)).sort();
        if (JSON.stringify(shown) !== JSON.stringify(want)) {
          throw new Error(`決まりP[点検記録は受け付けた点検の通り]: 一覧 ${JSON.stringify([shown, want])}`);
        }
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

const KINDS = ['持出', 'NG持出', '一覧を開き直す', '返却', '持出一覧から返却', '取消', '未送信を送る', '再送', '点検記録を登録', '点検記録を見る'] as const;
type Kind = typeof KINDS[number];
const WEIGHTS: Record<Kind, number> = {
  持出: 6, NG持出: 2, 一覧を開き直す: 3, 返却: 3, 持出一覧から返却: 3, 取消: 2, 未送信を送る: 3, 再送: 2, 点検記録を登録: 1, 点検記録を見る: 1
};
/** 途中の段階から始めて、返却・取消まで届く回を増やす。values は [端末, 番号]。 */
const LENT: Step[] = [['持出', [0, 0]], ['持出', [1, 1]], ['一覧を開き直す', [0]], ['一覧を開き直す', [1]]];
const STAGES: Step[][] = [[], [['持出', [0, 0]], ['一覧を開き直す', [1]]], LENT, [...LENT, ['持出', [0, 4]], ['一覧を開き直す', [1]]]];
/** 手順、手順ごとの期待する結果(断られるべき手順は '-')、サーバーの返事の番号。 */
const FIXED: [name: string, steps: Step[], outcomes: string, statuses: number[]][] = [
  ['持出→二重の持出→返却→二重の返却→取消', [['持出', [0, 0]], ['持出', [1, 7]], ['一覧を開き直す', [0]], ['一覧を開き直す', [1]],
    ['返却', [1, 0]], ['返却', [0, 0]], ['取消', [0, 0]], ['再送', [1]], ['点検記録を見る', [1, 0]]],
  'o-ooo--oo', [200, 409, 200, 409, 409, 200]],
  ['持出の返事を失い、返却された後に送り直しても二重にならない', [['持出', [0, 140]], ['一覧を開き直す', [1]], ['返却', [1, 0]],
    ['未送信を送る', [0, 0]], ['再送', [0]]], 'ooooo', [200, 200, 200, 200]],
  ['返却が届かないまま別の端末が取消し、後で返却を送る', [...LENT, ['返却', [0, 24]], ['取消', [1, 0]], ['未送信を送る', [0, 0]],
    ['一覧を開き直す', [0]]], 'oooooooo', [200, 200, 200, 409]],
  ['NG・タグなし・持出一覧から返却・取消', [['NG持出', [0, 0]], ['持出', [1, 4]], ['一覧を開き直す', [0]], ['持出一覧から返却', [0, 0]],
    ['取消', [0, 1]], ['持出', [0, 0]], ['持出', [1, 4]]],
  'ooooooo', [200, 200, 200, 200, 200, 200]],
  ['廃棄・未登録・点検項目の不一致', [['持出', [0, 5]], ['持出', [0, 6]], ['持出', [0, 28]], ['持出', [0, 525]],
    ['点検記録を登録', [0, 24]], ['点検記録を登録', [0, 0]]], '-----o', [400, 404, 404, 400, 400, 200]]
];

async function clearRuns() {
  await db.inspectionRecord.deleteMany({ where: { measuringInstrumentId: { in: instrumentIds } } });
  await db.measuringInstrumentLoanEvent.deleteMany({ where: { managementNumber: { startsWith: `${PREFIX}-` } } });
  await db.transaction.deleteMany({ where: { clientId: { in: devices.map((d) => d.id) } } });
  await db.loan.deleteMany({ where: { employeeId: { in: employeeIds } } });
}

/** 1通りを、貸出の記録がない状態から流す。 */
async function play(run: (terminals: Terminals) => Promise<unknown>) {
  await clearRuns();
  await db.measuringInstrument.updateMany({
    where: { id: { in: instrumentIds.filter((_, n) => n !== RETIRED) } }, data: { status: 'AVAILABLE' }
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

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('計測機器の持出・点検・返却の操作の並び', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  let userId: string | undefined;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../lib/prisma.js'));
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerToolsRoutes } = await import('../tools/index.js');
    const { registerMeasuringInstrumentRoutes } = await import('../measuring-instruments/index.js');
    const { MeasuringInstrumentLoanEventService } =
      await import('../../services/measuring-instruments/measuring-instrument-loan-event.service.js');
    const helpers = await import('./helpers.js');
    loanEvents = new MeasuringInstrumentLoanEventService();
    app = Fastify();
    registerErrorHandler(app);
    await app.register(async (api) => {
      await registerToolsRoutes(api);
      await registerMeasuringInstrumentRoutes(api);
    }, { prefix: '/api' });

    for (const dev of [0, 1]) devices.push(await helpers.createTestClientDevice(`${PREFIX}-client-${dev}`));
    for (const who of [0, 1, 2]) {
      const employee = await helpers.createTestEmployee({ displayName: `${PREFIX}-${who}`, nfcTagUid: employeeTag(who) });
      if (who === 2) await db.employee.update({ where: { id: employee.id }, data: { status: 'INACTIVE' } });
      employeeIds.push(employee.id);
    }
    for (const g of [0, 1]) {
      genreIds.push((await db.measuringInstrumentGenre.create({ data: { name: `${PREFIX}-genre-${g}` } })).id);
    }
    for (const [order, genreId] of [genreIds[0]!, genreIds[0]!, genreIds[1]!].entries()) {
      pointIds.push((await db.inspectionItem.create({
        data: { genreId, name: `${PREFIX}-point-${order}`, content: '外観', criteria: '傷がない', method: '目視', order }
      })).id);
    }
    for (const n of [0, 1, TAGLESS, RETIRED]) {
      const instrument = await db.measuringInstrument.create({ data: {
        name: `${PREFIX}-instrument-${n}`, managementNumber: managementNumber(n), genreId: genreIds[0]!,
        status: n === RETIRED ? 'RETIRED' : 'AVAILABLE',
        ...(n === TAGLESS ? {} : { tags: { create: { rfidTagUid: instrumentTag(n) } } })
      } });
      instrumentIds.push(instrument.id);
    }
    const admin = await helpers.createTestUser('ADMIN');
    userId = admin.user.id;
    adminToken = admin.token;
  }, 60000);

  afterAll(async () => {
    // 準備の途中で落ちたときは消さない。
    if (db && userId) {
      await clearRuns();
      await db.measuringInstrument.deleteMany({ where: { id: { in: instrumentIds } } });
      await db.measuringInstrumentGenre.deleteMany({ where: { id: { in: genreIds } } });
      await db.employee.deleteMany({ where: { id: { in: employeeIds } } });
      await db.clientDevice.deleteMany({ where: { id: { in: devices.map((d) => d.id) } } });
      await db.user.deleteMany({ where: { id: userId } });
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
    Object.assign(stats, { runs: 0, saves: 0, commands: {}, refused: {} });
    const started = Date.now();
    let last: { steps: Step[]; error: unknown } | undefined;
    let other: unknown;
    let active: Promise<unknown> | undefined;
    const commandArbitraries = KINDS.flatMap((kind) => Array.from({ length: WEIGHTS[kind] }, () =>
      fc.tuple(fc.nat(1), fc.nat(699)).map(([i, n]) => new Command(kind, [i, n]))));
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
      console.log(`計測機器の持出・返却 ${stats.runs} 通り、成功: ${JSON.stringify(stats.commands)}、断られた: ${JSON.stringify(stats.refused)}`);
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
