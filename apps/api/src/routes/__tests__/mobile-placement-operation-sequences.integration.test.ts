/**
 * 配膳スマホの「置く」「移す」と、部品検索・タブレットの配膳画面の「消す」を、本物の API と DB で
 * 2台のスマホと1台のタブレットから組み合わせて流す。
 * 画面(HaizenHub、haizenOutboxRunner、placementDeleteOutboxRunner、KioskHaizenPage)は、覚える内容
 * (分配一覧の写し、読んだ伝票、端末内の未送信と要確認)と送る内容を写した模型(React なので動かさない)。
 *
 * 画面にない送り方:
 * - 枝番・clientRecordId・読んだ時刻のない登録、PATCH の移動、expectedUpdatedAt のない削除は送らない。
 * - 部品検索の一覧は、端末内の写し(mobile-local-data)の代わりに haizen-overview から作る。
 *
 * まだ確かめていない範囲: 同時に届く要求、端末の時計のずれと7日より古い未送信、照合タブ(送る内容は同じ)、
 * 日程の完了で一覧から消える動き、1つの注文番号に製番が複数の場合、棚マスタの追加と削除、
 * mobile-local-data の写しの版、Zero2W の読み取り。
 */
import { randomUUID } from 'node:crypto';

import Fastify, { type FastifyInstance } from 'fastify';
import * as fc from 'fast-check';
import type { AsyncCommand } from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

const positive = (value: string | undefined, fallback: number) =>
  Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
const SEED = positive(process.env.MOBILE_PLACEMENT_SEQUENCE_SEED, 20270101);
const RUNS = positive(process.env.MOBILE_PLACEMENT_SEQUENCE_RUNS, 100);
const MAX_COMMANDS = 30;
const TIME_LIMIT_MS = positive(process.env.MOBILE_PLACEMENT_SEQUENCE_TIME_LIMIT_MS, 240_000);
type Step = [kind: Kind, values: number[]];
const REPLAY: { id: string; steps: Step[] }[] | undefined = process.env.MOBILE_PLACEMENT_SEQUENCE_REPLAY
  ? JSON.parse(process.env.MOBILE_PLACEMENT_SEQUENCE_REPLAY) : undefined;

// 同じ DB で並行して流すので、自分の行だけを作り、自分の行だけを消す。注文番号は数字10桁。
const BASE = `${String(process.pid % 100_000).padStart(5, '0')}${String(Math.floor(Math.random() * 10_000)).padStart(4, '0')}`;
const PREFIX = `MPSEQ${BASE}`;
type SlipKind = 'manufacturing_order' | 'purchase_order';
/** 伝票。known でないものは日程にも購買データにも無い。 */
const SLIPS: { no: string; kind: SlipKind; known: boolean }[] = [
  { no: `${BASE}0`, kind: 'manufacturing_order', known: true },
  { no: `${BASE}1`, kind: 'purchase_order', known: true },
  { no: `${BASE}2`, kind: 'manufacturing_order', known: true },
  { no: `${BASE}3`, kind: 'manufacturing_order', known: false },
  { no: `${BASE}4`, kind: 'purchase_order', known: false }
];
const SLIP_PICK = [0, 0, 1, 2, 0, 1, 3, 4];
const SHELVES = [0, 1, 2].map((n) => `${PREFIX}-shelf-${n}`);
/** 同じ枝番に当たりやすくする。 */
const BRANCH_PICK = [0, 1, 0, 1, 2];
/** 通信。応答を失うのは「要求が届かない」か「返事が届かない」のどちらか。 */
const DELIVERY = ['ok', 'ok', 'ok', 'lost-request', 'lost-reply'] as const;
type Delivery = typeof DELIVERY[number];
const NOT_FOUND: Record<SlipKind, string> = {
  manufacturing_order: '製造order番号に一致するスケジュール行がありません',
  purchase_order: 'この注文番号は購買データにありません'
};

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

const stats = {
  runs: 0, saves: 0, commands: {} as Record<string, number>, refused: {} as Record<string, number>,
  known: {} as Record<string, number>
};
const count = (bucket: Record<string, number>, key: string) => { bucket[key] = (bucket[key] ?? 0) + 1; };

let db: typeof import('../../lib/prisma.js').prisma;
let app: FastifyInstance;
/** 0と1はスマホ、2はタブレット。 */
const devices: { id: string; apiKey: string }[] = [];
const TABLET = 2;

type Record_ = {
  clientRecordId: string; slipKind: SlipKind; number: string; shelfCode: string; branchNo: number;
  scannedAt: string; status: 'pending' | 'needs_check';
};
/** 現在の配置の、あるべき姿。stamp は今の棚を決めた伝票の読み取り時刻。 */
type State = { id: string; order: string; branchNo: number; shelf: string; stamp: number; version: number };
type Event = { cid: string; order: string; branchNo: number; shelf: string; placedAt: number };
/** 最初に受け付けたときの扱い。 */
type First = Event & { stale: boolean; blocker?: string };
type Row = { id: string; order: string; branchNo: number; shelf: string; version: number; updatedAt: string };
type Branch = { branchNo: number; shelf: string };
type Terminal = {
  online: boolean;
  slip?: { slip: number; readAt: string; preset?: { branchNo: number; shelf: string } };
  saved: Map<string, Branch[]>;
  queue: Record_[];
  rows: Row[];
  deletes: Row[];
};

const opposite = (a: number, b: number) => (a === 0) !== (b === 0);
const related = (order: string, branchNo: number) => (item: { order: string; branchNo: number }) =>
  item.order === order && (item.branchNo === branchNo || opposite(item.branchNo, branchNo));

class Terminals {
  readonly executed: Step[] = [];
  private readonly terminals: Terminal[] = [0, 1, 2].map(() => ({ online: true, saved: new Map(), queue: [], rows: [], deletes: [] }));
  private states: State[] = [];
  private readonly events = new Map<string, First>();
  /** 「消す」で消えた配置。 */
  private readonly removed: State[] = [];
  private clock = 0;
  /** 手順ごとの結果。効いた手順は 'o'、断られたか何もしなければ '-'。 */
  outcomes = '';
  /** サーバーに届いた送信と削除の返事の番号。 */
  readonly statusLog: number[] = [];

  /** 伝票を読んだ時刻。後の読み取りほど必ず新しい。 */
  private readTime() {
    this.clock = Math.max(Date.now(), this.clock + 1);
    return new Date(this.clock).toISOString();
  }

  private async request(dev: number, method: 'GET' | 'POST' | 'DELETE', path: string, payload?: object) {
    const res = await app.inject({
      method, url: `/api/mobile-placement/${path}`, headers: { 'x-client-key': devices[dev]!.apiKey },
      ...(payload ? { payload } : {})
    });
    if (res.statusCode >= 500) throw new Error(`決まりZ[サーバーの失敗を返さない]: ${method} ${path} ${res.statusCode} ${res.body}`);
    return { status: res.statusCode, json: res.json() };
  }

  /** DB の中身が、あるべき姿と同じか。 */
  private async verify(told: string, rule: string) {
    const orders = SLIPS.map((s) => s.no);
    const states = await db.orderPlacementBranchState.findMany({ where: { manufacturingOrderBarcodeRaw: { in: orders } } });
    const events = await db.orderPlacementEvent.findMany({ where: { manufacturingOrderBarcodeRaw: { in: orders } } });
    for (const order of orders) {
      const branches = states.filter((s) => s.manufacturingOrderBarcodeRaw === order).map((s) => s.branchNo);
      if (branches.includes(0) && branches.some((n) => n > 0)) {
        throw new Error(`決まりG[分配なしと番号の分配は同時に残らない]: ${told} ${order} ${JSON.stringify(branches)}`);
      }
    }
    const got = states.map((s) => [s.id, s.manufacturingOrderBarcodeRaw, s.branchNo, s.shelfCodeRaw].join('|')).sort();
    const want = this.states.map((s) => [s.id, s.order, s.branchNo, s.shelf].join('|')).sort();
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      throw new Error(`${rule}: ${told} DB=${JSON.stringify(got)} 期待=${JSON.stringify(want)}`);
    }
    const gotEvents = events.map((e) => [
      e.clientRecordId, e.manufacturingOrderBarcodeRaw, e.branchNo, e.shelfCodeRaw, e.placedAt.getTime()
    ].join('|')).sort();
    const wantEvents = [...this.events.values()].map((e) => [e.cid, e.order, e.branchNo, e.shelf, e.placedAt].join('|')).sort();
    if (JSON.stringify(gotEvents) !== JSON.stringify(wantEvents)) {
      throw new Error(`決まりT[受け付けた送信1件につき履歴は1件]: ${told} DB=${JSON.stringify(gotEvents)} 期待=${JSON.stringify(wantEvents)}`);
    }
  }

  /** 登録を1回届けて、返事と DB をあるべき姿と比べる。返り値は返事の番号。 */
  private async deliver(dev: number, record: Record_) {
    const { number: order, branchNo, shelfCode: shelf, clientRecordId: cid } = record;
    const placedAt = Date.parse(record.scannedAt);
    const res = await this.request(dev, 'POST', 'register-order-placement', {
      suggestedShelfCodes: SHELVES, pickedVia: 'tile', pickMs: 1000, shelfCodeRaw: shelf,
      manufacturingOrderBarcodeRaw: order, clientRecordId: cid, slipKind: record.slipKind, placedAt: record.scannedAt, branchNo
    });
    this.statusLog.push(res.status);
    const told = `端末${dev} ${order} 分配${branchNo} ${shelf} → ${res.status} ${res.json.action ?? res.json.message ?? ''}`;
    const first = this.events.get(cid);
    const state = this.states.find((s) => s.order === order && s.branchNo === branchNo);
    const slip = SLIPS.find((s) => s.no === order)!;
    const refused = !first && !state && !slip.known;
    const expectedStatus = refused ? 404 : 200;
    if (res.status !== expectedStatus || (refused && res.json.message !== NOT_FOUND[slip.kind])) {
      throw new Error(`決まりR[断る理由がある時だけ、その理由で断る]: ${told} (期待 ${expectedStatus})`);
    }
    if (refused) {
      count(stats.refused, '送信 404');
      await this.verify(told, '決まりE[断った要求は何も変えない]');
      return res.status;
    }
    const action = res.json.action as string;
    const answered = res.json.branchState as { id: string; branchNo: number; shelfCodeRaw: string };
    if (first) {
      // 送り直し: 何も変えない。今の配置を返すなら、その棚は今の棚。
      const current = this.states.find((s) => s.id === answered.id);
      // 今の同じ分配か、最初に古いとした相手の分配が残っていれば、それを返す。
      const blocker = this.states.find((s) => s.id === first.blocker);
      const due = state ?? blocker;
      if ((due && answered.id !== due.id) || (answered.id && (!current || current.shelf !== answered.shelfCodeRaw))) {
        throw new Error(`決まりI[送り直しは今の配置を返す]: ${told} 返事 ${JSON.stringify(answered)}`);
      }
      if (due && (action === 'stale') !== first.stale) {
        throw new Error(`決まりI[送り直しは最初と同じ扱いを返す]: ${told} 最初は${first.stale ? '古い' : '反映'}`);
      }
      if (!due && first.stale && action !== 'stale') {
        throw new Error(`決まりI[消された後に古いと返した送り直しも古いと返す]: ${told}`);
      }
      await this.verify(told, '決まりI[送り直しで二重にならず、何も変わらない]');
      return res.status;
    }

    const conflicts = state ? [] : this.states.filter((s) => s.order === order && opposite(s.branchNo, branchNo));
    const staleConflict = !state && conflicts.some((s) => placedAt < s.stamp);
    const newerRemoved = this.removed.filter(related(order, branchNo)).some((s) => placedAt < s.stamp);
    const stale = state ? placedAt < state.stamp : staleConflict || newerRemoved;
    const expectedAction = stale ? 'stale' : !state ? 'created' : state.shelf === shelf ? 'unchanged' : 'moved';
    if (action !== expectedAction) {
      throw new Error(`決まりN[後に読んだ伝票の棚が残る]: ${told} (期待 ${expectedAction})`);
    }
    const blocker = staleConflict ? [...conflicts].sort((a, b) => b.stamp - a.stamp)[0]?.id : undefined;
    this.events.set(cid, { cid, order, branchNo, shelf, placedAt, stale, blocker });
    stats.saves++;
    if (stale) {
      const current = state ?? this.states.find((s) => s.id === answered.id);
      if (current && (current.id !== answered.id || current.shelf !== answered.shelfCodeRaw)) {
        throw new Error(`決まりN[古いと返すときは今の棚を返す]: ${told} 返事 ${JSON.stringify(answered)}`);
      }
    } else if (state) {
      Object.assign(state, { shelf, stamp: placedAt, version: state.version + 1 });
    } else {
      this.states = this.states.filter((s) => !conflicts.includes(s));
      this.states.push({ id: answered.id, order, branchNo, shelf, stamp: placedAt, version: 0 });
    }
    if (!stale && (answered.branchNo !== branchNo || answered.shelfCodeRaw !== shelf)) {
      throw new Error(`決まりD[送った通りに置く]: ${told} 返事 ${JSON.stringify(answered)}`);
    }
    await this.verify(told, '決まりD[受け付けた通りにだけ変わる]');
    return res.status;
  }

  /** haizenOutboxRunner の1件の送信。端末に残るなら 'pending'。 */
  private async send(dev: number, record: Record_, delivery: Delivery) {
    const terminal = this.terminals[dev]!;
    if (!terminal.online || delivery === 'lost-request') return 'pending';
    const status = await this.deliver(dev, record);
    if (delivery === 'lost-reply') return 'pending';
    if (status >= 400) {
      record.status = 'needs_check';
      return 'needs_check';
    }
    terminal.queue.splice(terminal.queue.indexOf(record), 1);
    return 'sent';
  }

  private pending(dev: number) {
    return this.terminals[dev]!.queue.filter((r) => r.status === 'pending').sort((a, b) => a.scannedAt.localeCompare(b.scannedAt));
  }

  /** 部品検索とタブレットの一覧の開き直し。 */
  private async openList(dev: number) {
    const terminal = this.terminals[dev]!;
    if (!terminal.online) return false;
    const res = await this.request(dev, 'GET', 'haizen-overview');
    const rows = (res.json.rows as { id: string; manufacturingOrderBarcodeRaw: string; branchNo: number; shelfCodeRaw: string; updatedAt: string }[])
      .filter((r) => SLIPS.some((s) => s.no === r.manufacturingOrderBarcodeRaw));
    const got = rows.map((r) => [r.id, r.manufacturingOrderBarcodeRaw, r.branchNo, r.shelfCodeRaw].join('|')).sort();
    const want = this.states.map((s) => [s.id, s.order, s.branchNo, s.shelf].join('|')).sort();
    if (res.status !== 200 || JSON.stringify(got) !== JSON.stringify(want)) {
      throw new Error(`決まりL[一覧は今の配置だけ]: ${res.status} ${JSON.stringify(got)} 期待=${JSON.stringify(want)}`);
    }
    // まだ送れていない削除の行は、端末では隠れたまま。
    terminal.rows = rows.filter((r) => !terminal.deletes.some((d) => d.id === r.id)).map((r) => ({
      id: r.id, order: r.manufacturingOrderBarcodeRaw, branchNo: r.branchNo, shelf: r.shelfCodeRaw,
      version: this.states.find((s) => s.id === r.id)!.version, updatedAt: r.updatedAt
    }));
    return true;
  }

  /** 削除を1回届ける。 */
  private async deliverDelete(dev: number, row: Row) {
    const state = this.states.find((s) => s.id === row.id);
    const expected = !state ? 404 : state.version !== row.version ? 409 : 200;
    const res = await this.request(dev, 'DELETE',
      `order-placement-branches/${row.id}?expectedUpdatedAt=${encodeURIComponent(row.updatedAt)}`);
    this.statusLog.push(res.status);
    const told = `端末${dev} 削除 ${row.order} 分配${row.branchNo} → ${res.status} ${res.json.message ?? ''}`;
    if (res.status !== expected) {
      throw new Error(`決まりV[見た後で変わった配置は消さず、無い配置は無いと返す]: ${told} (期待 ${expected})`);
    }
    if (res.status === 200) {
      const tombstone = await db.orderPlacementBranchTombstone.findUnique({
        where: { manufacturingOrderBarcodeRaw_branchNo: { manufacturingOrderBarcodeRaw: state!.order, branchNo: state!.branchNo } }
      });
      if (!tombstone) throw new Error(`決まりD[消した時刻の墓標を残す]: ${told}`);
      const deletedAt = tombstone.deletedAt.getTime();
      this.clock = Math.max(this.clock, deletedAt);
      this.removed.push({ ...state!, stamp: deletedAt });
      this.states = this.states.filter((s) => s !== state);
      stats.saves++;
    } else {
      count(stats.refused, `削除 ${res.status}`);
    }
    await this.verify(told, res.status === 200 ? '決まりD[受け付けた通りにだけ変わる]' : '決まりE[断った要求は何も変えない]');
    return res.status;
  }

  /** placementDeleteOutboxRunner.flush */
  private async flushDeletes(dev: number, delivery: Delivery) {
    const terminal = this.terminals[dev]!;
    let sent = false;
    while (terminal.online && terminal.deletes.length) {
      if (delivery === 'lost-request') break;
      await this.deliverDelete(dev, terminal.deletes[0]!);
      if (delivery === 'lost-reply') break;
      // 409 と 404 も端末からは消える。
      terminal.deletes.shift();
      sent = true;
    }
    return sent;
  }

  /** 画面が出している分配一覧。写しがなければ undefined(ボタンは絞られない)。 */
  private shownBranches(dev: number, order: string): Branch[] | undefined {
    let branches = this.terminals[dev]!.saved.get(order);
    if (!branches) return undefined;
    for (const record of this.pending(dev)) {
      if (record.number !== order) continue;
      branches = branches.filter((b) => b.branchNo !== record.branchNo && !opposite(b.branchNo, record.branchNo));
      branches = [...branches, { branchNo: record.branchNo, shelf: record.shelfCode }];
    }
    return branches;
  }

  /** 伝票を読んだときの分配一覧の取得。届かなければ前の写しのまま。 */
  private async fetchBranches(dev: number, order: string, delivery: Delivery) {
    const terminal = this.terminals[dev]!;
    if (!terminal.online || delivery === 'lost-request') return;
    const res = await this.request(dev, 'GET', `order-placement-branches?manufacturingOrder=${order}`);
    const got = (res.json.branches as { id: string; branchNo: number; shelfCodeRaw: string }[])
      .map((b) => [b.id, b.branchNo, b.shelfCodeRaw].join('|')).sort();
    const states = this.states.filter((s) => s.order === order);
    const want = states.map((s) => [s.id, s.branchNo, s.shelf].join('|')).sort();
    if (res.status !== 200 || JSON.stringify(got) !== JSON.stringify(want)) {
      throw new Error(`決まりL[一覧は今の配置だけ]: 分配一覧 ${res.status} ${JSON.stringify(got)} 期待=${JSON.stringify(want)}`);
    }
    if (delivery !== 'lost-reply') terminal.saved.set(order, states.map((s) => ({ branchNo: s.branchNo, shelf: s.shelf })));
  }

  private async apply(kind: Kind, [dev = 0, n = 0]: number[]): Promise<boolean> {
    const terminal = this.terminals[dev]!;
    const delivery = DELIVERY[Math.floor(n / 15) % 5]!;
    switch (kind) {
      case '伝票を読む': {
        const slip = SLIP_PICK[n % SLIP_PICK.length]!;
        terminal.slip = { slip, readAt: this.readTime() };
        await this.fetchBranches(dev, SLIPS[slip]!.no, delivery);
        return true;
      }
      case '置く': {
        if (!terminal.slip) return false;
        const { slip, readAt, preset } = terminal.slip;
        const { no, kind: slipKind } = SLIPS[slip]!;
        const shown = this.shownBranches(dev, no);
        const enabled = (b: number) => !shown?.some((s) => opposite(s.branchNo, b));
        const allowed = BRANCH_PICK.filter(enabled);
        const branchNo = preset && enabled(preset.branchNo) ? preset.branchNo : allowed[n % allowed.length] ?? 1;
        const current = shown?.find((s) => s.branchNo === branchNo)?.shelf;
        let shelf = preset?.shelf ?? SHELVES[Math.floor(n / 5) % 3]!;
        // 「今と同じ棚です」は押せないので、別の棚を選ぶ。
        if (shelf === current) shelf = SHELVES[(SHELVES.indexOf(shelf) + 1) % 3]!;
        const record: Record_ = {
          clientRecordId: randomUUID(), slipKind, number: no, shelfCode: shelf, branchNo, scannedAt: readAt, status: 'pending'
        };
        // 同じ枝の先の未送信があれば追い越さない。
        const waiting = this.pending(dev).some((r) => r.number === no && r.branchNo === branchNo);
        terminal.queue.push(record);
        terminal.slip = undefined;
        if (waiting) return true;
        return (await this.send(dev, record, delivery)) !== 'needs_check';
      }
      case '通信を切る・戻す': {
        terminal.online = !terminal.online;
        return true;
      }
      case '未送信を送る': {
        if (!terminal.online) return false;
        let sent = false;
        for (const record of this.pending(dev)) {
          const result = await this.send(dev, record, delivery);
          if (result === 'pending') break;
          sent = true;
        }
        return (await this.flushDeletes(dev, delivery)) || sent;
      }
      case '未送信を消す': {
        const record = this.pending(dev)[0];
        if (!record) return false;
        terminal.queue.splice(terminal.queue.indexOf(record), 1);
        return true;
      }
      case '要確認を読み直す':
      case '要確認を消す': {
        const record = terminal.queue.find((r) => r.status === 'needs_check');
        if (!record) return false;
        terminal.queue.splice(terminal.queue.indexOf(record), 1);
        if (kind === '要確認を読み直す') {
          const slip = SLIPS.findIndex((s) => s.no === record.number);
          terminal.slip = { slip, readAt: this.readTime(), preset: { branchNo: record.branchNo, shelf: record.shelfCode } };
          await this.fetchBranches(dev, record.number, delivery);
        }
        return true;
      }
      case '部品検索を開き直す':
        return this.openList(dev);
      case '部品検索で消す': {
        const row = terminal.rows[n % Math.max(terminal.rows.length, 1)];
        if (!row) return false;
        terminal.rows.splice(terminal.rows.indexOf(row), 1);
        terminal.deletes.push(row);
        await this.flushDeletes(dev, delivery);
        return true;
      }
      case 'タブレットを開き直す':
        return this.openList(TABLET);
      case 'タブレットで消す': {
        const { rows } = this.terminals[TABLET]!;
        const row = rows[n % Math.max(rows.length, 1)];
        if (!row) return false;
        if (delivery === 'lost-request') return false;
        const status = await this.deliverDelete(TABLET, row);
        // 返事が届かなければ行は残り、もう一度押せる。
        if (delivery === 'lost-reply') return status === 200;
        if (status === 409) await this.openList(TABLET);
        else rows.splice(rows.indexOf(row), 1);
        return status === 200;
      }
    }
  }

  async step([kind, values]: Step) {
    this.executed.push([kind, [...values]]);
    const done = await this.apply(kind, values);
    this.outcomes += done ? 'o' : '-';
    if (done) count(stats.commands, kind);
  }
}

const KINDS = ['伝票を読む', '置く', '通信を切る・戻す', '未送信を送る', '未送信を消す', '要確認を読み直す', '要確認を消す',
  '部品検索を開き直す', '部品検索で消す', 'タブレットを開き直す', 'タブレットで消す'] as const;
type Kind = typeof KINDS[number];
const WEIGHTS: Record<Kind, number> = {
  伝票を読む: 6, 置く: 7, '通信を切る・戻す': 2, 未送信を送る: 3, 未送信を消す: 1, 要確認を読み直す: 1, 要確認を消す: 1,
  部品検索を開き直す: 2, 部品検索で消す: 2, タブレットを開き直す: 2, タブレットで消す: 3
};
/** values は [端末, 番号]。番号 n は、伝票 SLIP_PICK[n%8]、棚 floor(n/5)%3、通信 floor(n/15)%5。 */
const PLACED: Step[] = [['伝票を読む', [0, 0]], ['置く', [0, 0]]];
const STAGES: Step[][] = [
  [],
  PLACED,
  [...PLACED, ['部品検索を開き直す', [1]], ['タブレットを開き直す', [0]]],
  [...PLACED, ['通信を切る・戻す', [0]], ['伝票を読む', [0, 0]], ['置く', [0, 5]], ['伝票を読む', [1, 0]], ['置く', [1, 10]]]
];
/** 手順、手順ごとの期待する結果(断られるべき手順は '-')、サーバーの返事の番号、出る既知の不具合の番号。 */
const FIXED: [name: string, steps: Step[], outcomes: string, statuses: number[], known?: string][] = [
  ['置く→別の端末が移す→送り直しても戻らない', [['伝票を読む', [0, 0]], ['置く', [0, 60]], ['伝票を読む', [1, 0]], ['置く', [1, 5]],
    ['未送信を送る', [0, 0]]], 'ooooo', [200, 200, 200]],
  ['圏外で読んだ古い記録は、後で届いても新しい棚を上書きしない', [['通信を切る・戻す', [0]], ['伝票を読む', [0, 0]], ['置く', [0, 0]],
    ['伝票を読む', [1, 0]], ['置く', [1, 5]], ['通信を切る・戻す', [0]], ['未送信を送る', [0, 0]]], 'ooooooo', [200, 200]],
  ['開いた後に移された配置は消せず、開き直すと消せる', [...PLACED, ['タブレットを開き直す', [0]], ['伝票を読む', [1, 0]], ['置く', [1, 5]],
    ['タブレットで消す', [0, 0]], ['タブレットで消す', [0, 0]]], 'ooooo-o', [200, 200, 409, 200]],
  ['無い番号は要確認になり、読み直しても同じ', [['伝票を読む', [0, 6]], ['置く', [0, 0]], ['要確認を読み直す', [0, 0]], ['置く', [0, 0]],
    ['要確認を消す', [0]]], 'o-o-o', [404, 404]],
  ['消した後に古い未送信が届いても配置が戻らない', [['通信を切る・戻す', [0]], ['伝票を読む', [0, 0]], ['置く', [0, 0]],
    ['伝票を読む', [1, 0]], ['置く', [1, 5]], ['部品検索を開き直す', [1]], ['部品検索で消す', [1, 0]], ['通信を切る・戻す', [0]],
    ['未送信を送る', [0, 0]]], 'ooooooooo', [200, 200, 200]],
  ['消した後に古い未送信を送り直しても同じ古い扱いで配置は戻らない', [['通信を切る・戻す', [0]], ['伝票を読む', [0, 0]],
    ['置く', [0, 0]], ['伝票を読む', [1, 0]], ['置く', [1, 5]], ['部品検索を開き直す', [1]], ['部品検索で消す', [1, 0]],
    ['通信を切る・戻す', [0]], ['未送信を送る', [0, 60]], ['未送信を送る', [0, 0]]], 'oooooooo-o', [200, 200, 200, 200]],
  ['消した後に新しく読んだ伝票は配置できる', [...PLACED, ['部品検索を開き直す', [1]], ['部品検索で消す', [1, 0]],
    ['伝票を読む', [0, 0]], ['置く', [0, 5]]], 'oooooo', [200, 200, 200]]
];

/** 1通りを、配置がない状態から流す。 */
async function play(run: (terminals: Terminals) => Promise<unknown>) {
  const where = { manufacturingOrderBarcodeRaw: { in: SLIPS.map((s) => s.no) } };
  await db.orderPlacementBranchState.deleteMany({ where });
  await db.orderPlacementBranchTombstone.deleteMany({ where });
  await db.orderPlacementEvent.deleteMany({ where });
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

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('配膳の操作の並び', () => {
  const originalUrl = process.env.DATABASE_URL;
  const scheduleRowIds: string[] = [];

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../lib/prisma.js'));
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerMobilePlacementRoutes } = await import('../mobile-placement/index.js');
    const { PRODUCTION_SCHEDULE_DASHBOARD_ID } = await import('../../services/production-schedule/constants.js');
    const helpers = await import('./helpers.js');
    app = Fastify();
    registerErrorHandler(app);
    await app.register(async (api) => registerMobilePlacementRoutes(api), { prefix: '/api' });

    for (const dev of [0, 1, TABLET]) devices.push(await helpers.createTestClientDevice(`${PREFIX}-client-${dev}`));
    await db.csvDashboard.upsert({
      where: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID }, update: {},
      create: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID, name: 'test production schedule', columnDefinitions: {}, templateConfig: {} }
    });
    for (const [index, slip] of SLIPS.entries()) {
      if (!slip.known) continue;
      if (slip.kind === 'manufacturing_order') {
        const row = await db.csvDashboardRow.create({ data: {
          csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, occurredAt: new Date(),
          rowData: { ProductNo: slip.no, FSEIBAN: `${PREFIX}${index}`, FHINCD: `${PREFIX}-P${index}`, FHINMEI: 'part', FSIGENCD: 'G1', FKOJUN: '1' }
        } });
        scheduleRowIds.push(row.id);
      } else {
        await db.purchaseOrderLookupRow.create({ data: {
          sourceCsvDashboardId: PREFIX, purchaseOrderNo: slip.no, purchasePartCodeRaw: `${PREFIX}-P${index}`,
          purchasePartCodeNormalized: `${PREFIX}-P${index}`, purchasePartCodeMatchKey: `${PREFIX}-P${index}`,
          seiban: `${PREFIX}${index}`, purchasePartName: 'part'
        } });
      }
    }
  }, 60000);

  afterAll(async () => {
    if (db && devices.length === 3) {
      const where = { manufacturingOrderBarcodeRaw: { in: SLIPS.map((s) => s.no) } };
      await db.orderPlacementBranchState.deleteMany({ where });
      await db.orderPlacementBranchTombstone.deleteMany({ where });
      await db.orderPlacementEvent.deleteMany({ where });
      await db.csvDashboardRow.deleteMany({ where: { id: { in: scheduleRowIds } } });
      await db.purchaseOrderLookupRow.deleteMany({ where: { sourceCsvDashboardId: PREFIX } });
      await db.clientDevice.deleteMany({ where: { id: { in: devices.map((d) => d.id) } } });
    }
    await app?.close();
    await db?.$disconnect();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  }, 120000);

  it.skipIf(REPLAY).each(FIXED)('決まった手順: %s', async (_name, steps, outcomes, statuses, known = '') => {
    stats.known = {};
    const terminals = await play(async (t) => { for (const step of steps) await t.step(step); });
    expect(terminals.outcomes).toEqual(outcomes);
    expect(terminals.statusLog).toEqual(statuses);
    expect(Object.keys(stats.known).map((key) => key[0]).join('')).toEqual(known);
  }, 120000);

  it.skipIf(REPLAY)('自動で作る操作の並び', async () => {
    Object.assign(stats, { runs: 0, saves: 0, commands: {}, refused: {}, known: {} });
    const started = Date.now();
    let last: { steps: Step[]; error: unknown } | undefined;
    let other: unknown;
    let active: Promise<void> | undefined;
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
      await (active as Promise<void> | undefined)?.catch(() => undefined);
      console.log(`配膳 ${stats.runs} 通り、成功: ${JSON.stringify(stats.commands)}、断られた: ${JSON.stringify(stats.refused)}、既知の不具合: ${JSON.stringify(stats.known)}`);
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
