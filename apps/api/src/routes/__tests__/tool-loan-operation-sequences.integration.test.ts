/**
 * 工具の持出・返却・取消・写真持出を、本物の API と DB で2台の端末から組み合わせて流す。
 * 画面(/kiosk/tag、/kiosk/photo、/admin/tools/history)は、覚える内容(一覧の写し、端末内の未送信)と
 * 送る内容を写した模型(React なので動かさない)。写真の自動ラベル付けは呼ばれないように差し替える。
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Fastify, { type FastifyInstance } from 'fastify';
import * as fc from 'fast-check';
import type { AsyncCommand } from 'fast-check';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

vi.mock('../../services/tools/photo-tool-label/photo-tool-label.scheduler.js', () => ({
  getPhotoToolLabelScheduler: () => ({ runOnce: async () => undefined })
}));

const positive = (value: string | undefined, fallback: number) =>
  Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
const SEED = positive(process.env.TOOL_LOAN_SEQUENCE_SEED, 20270101);
const RUNS = positive(process.env.TOOL_LOAN_SEQUENCE_RUNS, 100);
const MAX_COMMANDS = 20;
const TIME_LIMIT_MS = positive(process.env.TOOL_LOAN_SEQUENCE_TIME_LIMIT_MS, 240_000);
type Step = [kind: Kind, values: number[]];
const REPLAY: { id: string; steps: Step[] }[] | undefined = process.env.TOOL_LOAN_SEQUENCE_REPLAY
  ? JSON.parse(process.env.TOOL_LOAN_SEQUENCE_REPLAY) : undefined;

// 同じ DB で並行して流すので、自分の行だけを作り、自分の行だけを消す。
const PREFIX = `TL${process.pid.toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
/** 工具の番号。0と1は使える、2は廃棄、3は未登録。 */
const ITEMS = [0, 1, 0, 1, 2, 3];
const RETIRED = 2;
/** 社員の番号。0と1は有効、2は無効の社員、3は未登録。 */
const WHO = [0, 1, 0, 2, 3];
/** 通信。応答を失うのは「要求が届かない」か「返事が届かない」のどちらか。 */
const DELIVERY = ['ok', 'ok', 'ok', 'lost-request', 'lost-reply'] as const;
type Delivery = typeof DELIVERY[number];
const itemTag = (n: number) => `${PREFIX}-item-${n}`;
const employeeTag = (n: number) => `${PREFIX}-emp-${n}`;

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
let app: FastifyInstance;
let adminToken: string;
let photo: string;
const devices: { id: string; apiKey: string }[] = [];
const employeeIds: string[] = [];
const itemIds: string[] = [];

type Route = 'borrow' | 'return' | 'cancel' | 'photo-borrow';
type Request = { route: Route; body: Record<string, string>; idempotencyKey?: string };
type Reply = { status: number; json: { loan?: { id: string }; message?: string; code?: string; errorCode?: string } };
/** 貸出記録の、あるべき姿。item が null は写真持出。 */
type Loan = {
  id: string; item: number | null; emp: number; client: number; keyed: boolean;
  state: 'active' | 'returned' | 'cancelled'; borrowedAt?: string; returnedAt?: string;
};
type Expected = { status: number; message?: string; loan?: Loan; apply?: (loanId: string) => void };
type Terminal = {
  list: string[]; queue: Request[]; photos: { request: Request; needsCheck: boolean }[]; last?: Request;
};

const isRetryable = (status: number) => status === 408 || status === 429 || status >= 500;

/** DB の中身。あるべき姿と同じ形にそろえる。 */
async function snapshot() {
  const rows = await db.loan.findMany({ where: { OR: [{ employeeId: { in: employeeIds } }, { itemId: { in: itemIds } }] } });
  const txs = await db.transaction.findMany({
    where: { OR: [{ loanId: { in: rows.map((r) => r.id) } }, { clientId: { in: devices.map((d) => d.id) } }] }
  });
  const items = await db.item.findMany({ where: { id: { in: itemIds } } });
  return {
    loans: rows.map((r) => [
      r.id, r.itemId ? itemIds.indexOf(r.itemId) : null, employeeIds.indexOf(r.employeeId),
      devices.findIndex((d) => d.id === r.clientId),
      r.cancelledAt ? (r.returnedAt ? 'returned+cancelled' : 'cancelled') : r.returnedAt ? 'returned' : 'active',
      // 写真持出の持出時刻はサーバーが決めるので比べない。
      r.itemId ? r.borrowedAt.toISOString() : null,
      r.itemId ? r.returnedAt?.toISOString() ?? null : null
    ].join('|')).sort(),
    items: itemIds.map((id) => items.find((i) => i.id === id)!.status as string),
    txs: txs.map((t) => [t.loanId, t.action, devices.findIndex((d) => d.id === t.clientId)].join('|')).sort(),
    activePerItem: itemIds.map((id) => rows.filter((r) => r.itemId === id && !r.returnedAt && !r.cancelledAt).length)
  };
}

class Terminals {
  readonly executed: Step[] = [];
  private readonly terminals: Terminal[] = [0, 1].map(() => ({ list: [], queue: [], photos: [] }));
  private readonly loans = new Map<string, Loan>();
  private readonly txs: string[] = [];
  /** 端末ごとの eventKey と Idempotency-Key。成功した要求だけが覚えられる。 */
  private readonly keys = new Map<string, string>();

  /** サーバーが返すべき内容。 */
  private expectation(dev: number, { route, body, idempotencyKey }: Request): Expected {
    const key = idempotencyKey ?? body.eventKey;
    const known = key ? this.keys.get(`${dev}:${key}`) : undefined;
    const refuse = (status: number, message: string) => ({ status, message });
    const remember = (loanId: string) => { if (key) this.keys.set(`${dev}:${key}`, loanId); };
    const record = (loanId: string, action: string) => this.txs.push([loanId, action, dev].join('|'));
    const employee = [0, 1, 2].find((n) => employeeTag(n) === body.employeeTagUid);

    if (route === 'photo-borrow') {
      if (employee === undefined) return refuse(404, '対象従業員が登録されていません');
      if (known) return { status: 200, loan: this.loans.get(known)! };
      return { status: 200, apply: (id) => {
        this.loans.set(id, { id, item: null, emp: employee, client: dev, keyed: !!idempotencyKey, state: 'active' });
        record(id, 'BORROW');
        remember(id);
      } };
    }
    if (known) return { status: 200, loan: this.loans.get(known)! };
    if (route === 'borrow') {
      const item = [0, 1, 2].find((n) => itemTag(n) === body.itemTagUid);
      if (item === undefined) return refuse(404, '対象アイテムが登録されていません');
      if (item === RETIRED) return refuse(400, '廃棄済みアイテムは持出できません');
      // 無効の社員(2)は、今の実装では断られない。
      if (employee === undefined) return refuse(404, '対象従業員が登録されていません');
      if ([...this.loans.values()].some((l) => l.item === item && l.state === 'active')) {
        return refuse(409, 'このアイテムはすでに貸出中です');
      }
      return { status: 200, apply: (id) => {
        this.loans.set(id, { id, item, emp: employee, client: dev, keyed: false, state: 'active', borrowedAt: body.readAt });
        record(id, 'BORROW');
        remember(id);
      } };
    }
    const loan = this.loans.get(body.loanId!);
    if (!loan) return refuse(404, '貸出レコードが見つかりません');
    if (loan.state === 'returned') {
      return refuse(409, route === 'return' ? 'すでに返却済みです' : '返却済みの貸出記録は取消できません');
    }
    if (loan.state === 'cancelled') {
      return refuse(409, route === 'return' ? '取消済みの貸出記録は返却できません' : 'すでに取消済みです');
    }
    return { status: 200, loan, apply: () => {
      if (route === 'return') {
        loan.state = 'returned';
        if (loan.item !== null) {
          loan.returnedAt = new Date(Math.max(Date.parse(body.readAt!), Date.parse(loan.borrowedAt!))).toISOString();
        }
        record(loan.id, 'RETURN');
        remember(loan.id);
      } else {
        loan.state = 'cancelled';
        record(loan.id, 'CANCEL');
      }
      // 冪等キーのある写真持出は、持ち出した端末のまま。ほかは操作した端末になる。
      if (!loan.keyed) loan.client = dev;
    } };
  }

  /** 要求を1回届けて、返事と DB をあるべき姿と比べる。 */
  private async deliver(dev: number, request: Request): Promise<Reply> {
    const expected = this.expectation(dev, request);
    const res = await app.inject({
      method: 'POST',
      url: `/api/tools/loans/${request.route}`,
      headers: {
        'x-client-key': devices[dev]!.apiKey,
        ...(request.idempotencyKey ? { 'idempotency-key': request.idempotencyKey } : {})
      },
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
      const id = reply.json.loan!.id;
      if (expected.loan && expected.loan.id !== id) {
        throw new Error(`決まりI[送り直しは同じ貸出を返す]: ${told} 返事 ${id} 期待 ${expected.loan.id}`);
      }
      if (expected.apply) {
        if (!expected.loan && this.loans.has(id)) throw new Error(`決まりI[新しい持出は新しい記録]: ${told} ${id}`);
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
    if (now.activePerItem.some((n) => n > 1)) {
      throw new Error(`決まりG[1つの工具に未返却の貸出は1件まで]: ${told} ${JSON.stringify(now.activePerItem)}`);
    }
    const loans = [...this.loans.values()];
    const want = {
      loans: loans.map((l) => [
        l.id, l.item, l.emp, l.client, l.state, l.item === null ? null : l.borrowedAt,
        l.item === null ? null : l.returnedAt ?? null
      ].join('|')).sort(),
      items: [0, 1, 2].map((n) => n === RETIRED ? 'RETIRED'
        : loans.some((l) => l.item === n && l.state === 'active') ? 'IN_USE' : 'AVAILABLE'),
      txs: [...this.txs].sort()
    };
    const label = { D: '決まりD[受け付けた通りにだけ変わる]', E: '決まりE[断った要求は何も変えない]', I: '決まりI[送り直しで二重にならない]' }[cause];
    for (const [part, rule] of [['loans', label], ['items', '決まりH[工具の状態は未返却の貸出と合う]'], ['txs', '決まりT[取引記録は貸出記録と合う]']] as const) {
      if (JSON.stringify(now[part]) !== JSON.stringify(want[part])) {
        throw new Error(`${rule}: ${told} DB=${JSON.stringify(now[part])} 期待=${JSON.stringify(want[part])}`);
      }
    }
  }

  /** 1回の通信。返事が届かなければ undefined。 */
  private async transmit(dev: number, request: Request, delivery: Delivery) {
    if (delivery === 'lost-request') return undefined;
    this.terminals[dev]!.last = request;
    const reply = await this.deliver(dev, request);
    return delivery === 'lost-reply' ? undefined : reply;
  }

  /** loanOutboxRunner.submit: 返事がないか再送できる失敗なら、同じ内容を端末に残す。 */
  private async submit(dev: number, route: 'borrow' | 'return', body: Record<string, string>, delivery: Delivery) {
    const request: Request = { route, body: { ...body, eventKey: randomUUID(), readAt: new Date().toISOString() } };
    const reply = await this.transmit(dev, request, delivery);
    if (!reply || isRetryable(reply.status)) this.terminals[dev]!.queue.push(request);
    return reply;
  }

  private async tagBorrow(dev: number, first: string, second: string, delivery: Delivery) {
    const reply = await this.submit(dev, 'borrow', { itemTagUid: first, employeeTagUid: second }, delivery);
    // 画面は、未登録と言われたら、タグを入れ替えて1回だけ送り直す。
    if (reply?.json.message && /アイテムが登録されていません|従業員が登録されていません/.test(reply.json.message)) {
      const swapped = await this.submit(dev, 'borrow', { itemTagUid: second, employeeTagUid: first }, 'ok');
      return swapped!.status === 200;
    }
    return !reply || reply.status === 200;
  }

  private async apply(kind: Kind, [dev = 0, n = 0]: number[]): Promise<boolean> {
    const terminal = this.terminals[dev]!;
    switch (kind) {
      case 'タグ持出':
      case '逆順タグ持出': {
        const item = itemTag(ITEMS[n % 6]!);
        const employee = employeeTag(WHO[Math.floor(n / 6) % 5]!);
        const [first, second] = kind === 'タグ持出' ? [item, employee] : [employee, item];
        return this.tagBorrow(dev, first, second, DELIVERY[Math.floor(n / 30) % 5]!);
      }
      case '一覧を開き直す': {
        const res = await app.inject({ method: 'GET', url: '/api/tools/loans/active', headers: { 'x-client-key': devices[dev]!.apiKey } });
        if (res.statusCode !== 200) throw new Error(`決まりZ[サーバーの失敗を返さない]: 一覧 ${res.statusCode}`);
        const shown = (res.json().loans as { id: string; employee: { id: string } }[])
          .filter((l) => employeeIds.includes(l.employee.id)).map((l) => l.id);
        const active = [...this.loans.values()].filter((l) => l.state === 'active').map((l) => l.id);
        if (JSON.stringify([...shown].sort()) !== JSON.stringify(active.sort())) {
          throw new Error(`決まりL[持出一覧は未返却の貸出だけ]: ${JSON.stringify([shown, active])}`);
        }
        terminal.list = shown;
        return true;
      }
      case '返却':
      case '取消': {
        // 一覧は開き直すまで古いまま。返却済みや取消済みの行を押すこともある。
        const loanId = terminal.list[n % 8 % Math.max(terminal.list.length, 1)];
        if (!loanId) return false;
        const delivery = DELIVERY[Math.floor(n / 8) % 5]!;
        if (kind === '返却') {
          const reply = await this.submit(dev, 'return', { loanId }, delivery);
          return !reply || reply.status === 200;
        }
        const reply = await this.transmit(dev, { route: 'cancel', body: { loanId } }, delivery);
        return reply?.status === 200;
      }
      case '写真持出': {
        const request: Request = { route: 'photo-borrow', body: { employeeTagUid: employeeTag(WHO[n % 5]!), photoData: photo } };
        // 3回に1回は端末内保存を使わない設定(1回だけ送る。冪等キーは付けない)。
        const local = Math.floor(n / 5) % 3 !== 2;
        if (local) request.idempotencyKey = randomUUID();
        const reply = await this.transmit(dev, request, DELIVERY[Math.floor(n / 15) % 5]!);
        if (local && (!reply || isRetryable(reply.status))) terminal.photos.push({ request, needsCheck: false });
        return reply?.status === 200 || (local && !reply);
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
        for (const entry of [...terminal.photos]) {
          if (entry.needsCheck) continue;
          const reply = await this.transmit(dev, entry.request, 'ok');
          if (reply!.status === 200) terminal.photos.splice(terminal.photos.indexOf(entry), 1);
          else entry.needsCheck = true;
          sent = true;
        }
        return sent;
      }
      case '写真の要確認を再送': {
        const entry = terminal.photos.find((p) => p.needsCheck);
        if (!entry) return false;
        const reply = await this.transmit(dev, entry.request, 'ok');
        if (reply!.status === 200) terminal.photos.splice(terminal.photos.indexOf(entry), 1);
        return reply!.status === 200;
      }
      case '再送': {
        // 同じ要求がもう一度届く(冪等キーのない取消・写真持出も含む)。
        if (!terminal.last) return false;
        const reply = await this.transmit(dev, terminal.last, 'ok');
        return reply!.status === 200;
      }
      case '履歴を見る': {
        const res = await app.inject({
          method: 'GET', url: `/api/tools/transactions?clientId=${devices[dev]!.id}&pageSize=100`,
          headers: { authorization: `Bearer ${adminToken}` }
        });
        if (res.statusCode !== 200) throw new Error(`決まりZ[サーバーの失敗を返さない]: 履歴 ${res.statusCode} ${res.body}`);
        const page = res.json() as { total: number; transactions: { action: string; loan: { id: string } }[] };
        const shown = page.transactions.map((t) => [t.loan.id, t.action, dev].join('|')).sort();
        const want = this.txs.filter((t) => t.endsWith(`|${dev}`)).sort();
        if (page.total !== want.length || JSON.stringify(shown) !== JSON.stringify(want)) {
          throw new Error(`決まりT[取引記録は貸出記録と合う]: 履歴 ${JSON.stringify([shown, want])}`);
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

const KINDS = ['タグ持出', '逆順タグ持出', '一覧を開き直す', '返却', '取消', '写真持出', '未送信を送る', '写真の要確認を再送', '再送', '履歴を見る'] as const;
type Kind = typeof KINDS[number];
const WEIGHTS: Record<Kind, number> = {
  タグ持出: 6, 逆順タグ持出: 1, 一覧を開き直す: 3, 返却: 5, 取消: 2, 写真持出: 2, 未送信を送る: 3, 写真の要確認を再送: 1, 再送: 2, 履歴を見る: 1
};
/** 途中の段階から始めて、返却・取消まで届く回を増やす。values は [端末, 番号]。 */
const LENT: Step[] = [['タグ持出', [0, 0]], ['タグ持出', [1, 1]], ['一覧を開き直す', [0]], ['一覧を開き直す', [1]]];
const STAGES: Step[][] = [[], [['タグ持出', [0, 0]], ['一覧を開き直す', [1]]], LENT, [...LENT, ['写真持出', [0, 0]], ['一覧を開き直す', [1]]]];
/** 手順、手順ごとの期待する結果(断られるべき手順は '-')、サーバーの返事の番号。 */
const FIXED: [name: string, steps: Step[], outcomes: string, statuses: number[]][] = [
  ['持出→二重の持出→返却→二重の返却→取消', [...LENT.slice(0, 1), ['タグ持出', [1, 6]], ['一覧を開き直す', [0]], ['一覧を開き直す', [1]],
    ['返却', [1, 0]], ['返却', [0, 0]], ['取消', [0, 0]], ['再送', [1]], ['履歴を見る', [1]]],
  'o-ooo--oo', [200, 409, 200, 409, 409, 200]],
  ['持出の返事を失い、返却された後に送り直しても二重にならない', [['タグ持出', [0, 120]], ['一覧を開き直す', [1]], ['返却', [1, 0]],
    ['未送信を送る', [0, 0]], ['再送', [0]]], 'ooooo', [200, 200, 200, 200]],
  ['返却が届かないまま別の端末が取消し、後で返却を送る', [...LENT, ['返却', [0, 24]], ['取消', [1, 0]], ['未送信を送る', [0, 0]],
    ['一覧を開き直す', [0]]], 'oooooooo', [200, 200, 200, 409]],
  ['逆順・無効・未登録・廃棄', [['逆順タグ持出', [0, 0]], ['タグ持出', [0, 4]], ['タグ持出', [0, 5]], ['タグ持出', [0, 25]],
    ['タグ持出', [0, 19]]], 'o---o', [404, 200, 400, 404, 404, 404, 404, 200]],
  ['写真持出の返事を失って送り直し、返却後に再送', [['写真持出', [0, 60]], ['未送信を送る', [0, 0]], ['一覧を開き直す', [1]],
    ['返却', [1, 0]], ['再送', [0]], ['写真持出', [0, 10]], ['再送', [0]], ['写真持出', [0, 4]]],
  'ooooooo-', [200, 200, 200, 200, 200, 200, 404]]
];

/** 1通りを、貸出の記録がない状態から流す。 */
async function play(run: (terminals: Terminals) => Promise<unknown>) {
  await db.transaction.deleteMany({ where: { clientId: { in: devices.map((d) => d.id) } } });
  await db.loan.deleteMany({ where: { employeeId: { in: employeeIds } } });
  await db.item.updateMany({ where: { id: { in: [itemIds[0]!, itemIds[1]!] } }, data: { status: 'AVAILABLE' } });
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

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('工具の持出・返却の操作の並び', () => {
  const originalEnv = Object.fromEntries(['DATABASE_URL', 'PHOTO_STORAGE_DIR', 'FILE_STORAGE_ROOT']
    .map((key) => [key, process.env[key]]));
  let storage: string | undefined;
  let userId: string | undefined;

  beforeAll(async () => {
    storage = await mkdtemp(path.join(tmpdir(), 'tool-loan-sequences-'));
    Object.assign(process.env, { DATABASE_URL: url, PHOTO_STORAGE_DIR: storage, FILE_STORAGE_ROOT: storage });
    ({ prisma: db } = await import('../../lib/prisma.js'));
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerToolsRoutes } = await import('../tools/index.js');
    const helpers = await import('./helpers.js');
    app = Fastify();
    registerErrorHandler(app);
    await app.register(async (api) => registerToolsRoutes(api), { prefix: '/api' });

    for (const dev of [0, 1]) devices.push(await helpers.createTestClientDevice(`${PREFIX}-client-${dev}`));
    for (const who of [0, 1, 2]) {
      const employee = await helpers.createTestEmployee({ displayName: `${PREFIX}-${who}`, nfcTagUid: employeeTag(who) });
      if (who === 2) await db.employee.update({ where: { id: employee.id }, data: { status: 'INACTIVE' } });
      employeeIds.push(employee.id);
    }
    for (const n of [0, 1, RETIRED]) {
      const item = await helpers.createTestItem({ nfcTagUid: itemTag(n), status: n === RETIRED ? 'RETIRED' : 'AVAILABLE' });
      itemIds.push(item.id);
    }
    const admin = await helpers.createTestUser('ADMIN');
    userId = admin.user.id;
    adminToken = admin.token;
    photo = (await sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 240, g: 240, b: 240 } } })
      .jpeg().toBuffer()).toString('base64');
  }, 60000);

  afterAll(async () => {
    // 準備の途中で落ちたときは消さない。
    if (db && userId) {
      await db.transaction.deleteMany({ where: { clientId: { in: devices.map((d) => d.id) } } });
      await db.loan.deleteMany({ where: { employeeId: { in: employeeIds } } });
      await db.item.deleteMany({ where: { id: { in: itemIds } } });
      await db.employee.deleteMany({ where: { id: { in: employeeIds } } });
      await db.clientDevice.deleteMany({ where: { id: { in: devices.map((d) => d.id) } } });
      await db.user.deleteMany({ where: { id: userId } });
    }
    await app?.close();
    await db?.$disconnect();
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (storage) await rm(storage, { recursive: true, force: true });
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
      fc.tuple(fc.nat(1), fc.nat(599)).map(([i, n]) => new Command(kind, [i, n]))));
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
      console.log(`工具の持出・返却 ${stats.runs} 通り、成功: ${JSON.stringify(stats.commands)}、断られた: ${JSON.stringify(stats.refused)}`);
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
