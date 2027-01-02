/**
 * 順位ボード・手動順番を、本物の API と DB で3台の端末(キオスク2台と代理操作の Mac 1台。同じ拠点)から組み合わせて流す。
 * 画面は、覚える内容(一覧・使用中の番号・資源の割り当ての写し。読み直すか自分の書き込みが通るまで古いまま)と
 * 送る内容を写した模型(React は動かさない)。v2(本番の既定)だけを流す。
 * - 手動順番 /kiosk/production-schedule/manual-order: 順位の付け替え・外し、完了と取り消し、資源の割り当て、端末カード
 * - 順位ボード /kiosk/production-schedule/leader-order-board: 順位の付け替え(未完了の行)、完了、自動順位、資源の並び(割り当てと同じ要求)
 * 順位の選択肢と自動順位の組み立ては、画面が export している関数をそのまま使う。
 *
 * 既知の不具合のため、次の決まりは数えるだけ(落とさず、OPSEQ_RESULT の known に件数を出す):
 * - 決まりE のうち「2台が同じ資源2つ以上を逆の並びで同時に割り当てる」: 片方は「割り当て済み」(409)ではなく
 *   P2034 の 503 になる(manual-order-resource-assignment.service.ts の replaceManualOrderResourceAssignmentsForDevice)。
 *   データは通った側だけが残る。時々しか起きないので決まった手順は無い。
 *
 * 画面にない送り方:
 * - 「同時に」の3つは、2台の要求を同じ瞬間に送る(画面の操作としては2人が同時に押した形)。
 * - 手順の作り方の都合で、古い写しのまま何手も後に押すことがある(画面の定期の取り直しは流さない)。
 * まだ確かめていない範囲: v2 を切った時の動き、拠点が複数ある時、旧データ(端末単位の location の順位)と
 * レガシーの端末カードの操作、備考・納期・処理の保存、CSV の取り込みと外部完了・消えた行の順位の後始末、
 * 製番ボード・研削の分割からの完了(別の試験)、順位ボードの資源の並びの自動同期(450ms 後の PUT、開き直し)、
 * 通信を失った後の押し直し、画面の React の動き(楽観表示、書き込み中の取り直し停止)。
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

import Fastify, { type FastifyInstance } from 'fastify';
import * as fc from 'fast-check';
import type { AsyncCommand } from 'fast-check';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { MANUAL_ORDER_LEGACY_SITE_BUCKET_KEY } from '../../lib/manual-order-device-scope.js';
import { COMPLETED_PROGRESS_VALUE, PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../../services/production-schedule/constants.js';
import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

// 設定は取り込みの時に一度だけ読まれる。本番と同じ v2 に固定する。
vi.hoisted(() => { process.env.KIOSK_MANUAL_ORDER_DEVICE_SCOPE_V2_ENABLED = 'true'; });

const positive = (value: string | undefined, fallback: number) =>
  Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
const SEED = positive(process.env.MANUAL_ORDER_SEQUENCE_SEED, 20270101);
const RUNS = positive(process.env.MANUAL_ORDER_SEQUENCE_RUNS, 100);
const MAX_COMMANDS = 25;
const TIME_LIMIT_MS = positive(process.env.MANUAL_ORDER_SEQUENCE_TIME_LIMIT_MS, 240_000);

const KINDS = ['順位', '盤で順位', '完了', '自動順位', '割り当て', '読み直す', '同時に順位', '同時に完了', '同時に順位と完了', '同時に割り当て'] as const;
type Kind = (typeof KINDS)[number];
const WEIGHTS: Record<Kind, number> = {
  順位: 5, 盤で順位: 2, 完了: 4, 自動順位: 2, 割り当て: 2, 読み直す: 3, 同時に順位: 2, 同時に完了: 2, 同時に順位と完了: 2, 同時に割り当て: 1,
};
type Step = [kind: Kind, values: number[]];
const REPLAY: { id: string; steps: Step[] }[] | undefined = process.env.MANUAL_ORDER_SEQUENCE_REPLAY
  ? JSON.parse(process.env.MANUAL_ORDER_SEQUENCE_REPLAY) : undefined;

const emit = (result: object) => process.stdout.write(`\nOPSEQ_RESULT ${JSON.stringify(result)}\n`);
const describeFailure = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  const rule = message.match(/決まり[^[\s]*\[[^\]]+\]/)?.[0]
    ?? message.split('\n')[0]!.replace(/[0-9a-f-]{8,}|\d+/g, '#').slice(0, 120);
  return { rule, message: message.slice(0, 600) };
};
/** 不具合として数えるのは決まりの判定とコードの例外だけ。用意の段階や接続切れは流せなかった扱い。 */
const isDefect = (error: unknown, steps: Step[]) => steps.length > 0 && (
  error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError
  || (error instanceof Error && error.message.includes('決まり')));

const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const siteKey = `opseq-mo-${suffix}`;
const TERMINALS = ['キオスクA', 'キオスクB', 'Mac'].map((name, index) => ({
  name, location: `${siteKey} - ${name}`, apiKey: `opseq-mo-${suffix}-${index}`, mac: index === 2,
}));
/** 端末カードは deviceScopeKey の順に並ぶとは限らないので、番号は TERMINALS の順で持つ。 */
const DEVICES = TERMINALS.map((terminal) => terminal.location);
const RESOURCES = [1, 2, 3].map((n) => `MO${n}-${suffix}`);
const ROWS = RESOURCES.flatMap((resourceCd, lane) => Array.from({ length: 5 }, (_, i) => ({
  id: randomUUID(), resourceCd,
  rowData: {
    ProductNo: String(30000000 + lane * 100 + i), FSEIBAN: `S${suffix}`, FHINCD: `P${lane}${i}`, FHINMEI: `品${lane}${i}`,
    FSIGENCD: resourceCd, FKOJUN: '10', progress: '',
  },
})));
const IDS = ROWS.map((row) => row.id);

type Model = { orders: (number | null)[]; done: boolean[]; cards: string[][] };
type Expected = { status: number; code?: string; unchanged?: boolean };
const emptyModel = (): Model => ({ orders: ROWS.map(() => null), done: ROWS.map(() => false), cards: DEVICES.map(() => []) });
const copy = (m: Model): Model => ({ orders: [...m.orders], done: [...m.done], cards: m.cards.map((cds) => [...cds]) });
const taken = (m: Model, row: number, n: number) =>
  m.orders.some((order, i) => i !== row && order === n && ROWS[i]!.resourceCd === ROWS[row]!.resourceCd);

function save(m: Model, row: number, n: number | null): Expected {
  if (n !== null && m.done[row]) return { status: 409, code: 'COMPLETED_ITEM' };
  if (n !== null && taken(m, row, n)) return { status: 409, code: 'ORDER_NUMBER_CONFLICT' };
  m.orders[row] = n;
  return { status: 200 };
}
function complete(m: Model, row: number, done: boolean): Expected {
  if (m.done[row] === done) return { status: 200, unchanged: true };
  const released = m.orders[row];
  if (released != null) {
    m.orders[row] = null;
    m.orders = m.orders.map((order, i) =>
      order != null && order > released && ROWS[i]!.resourceCd === ROWS[row]!.resourceCd ? order - 1 : order);
  }
  m.done[row] = done;
  return { status: 200, unchanged: false };
}
/** 自動順位は全部付くか何も付かないか。本体は rowId の順に調べる。 */
function auto(m: Model, list: { row: number; n: number }[]): Expected {
  const next = copy(m);
  for (const { row, n } of [...list].sort((a, b) => ROWS[a.row]!.id.localeCompare(ROWS[b.row]!.id))) {
    if (next.done[row]) return { status: 409, code: 'COMPLETED_ITEM' };
    if (next.orders[row] != null) {
      if (next.orders[row] !== n) return { status: 409, code: 'AUTO_RANK_ROW_ALREADY_ASSIGNED' };
      continue;
    }
    const result = save(next, row, n);
    if (result.status !== 200) return result;
  }
  m.orders = next.orders;
  return { status: 200 };
}
function assign(m: Model, device: number, cds: string[]): Expected {
  if (cds.some((cd) => m.cards.some((card, i) => i !== device && card.includes(cd)))) {
    return { status: 409, code: 'RESOURCE_ALREADY_ASSIGNED' };
  }
  m.cards[device] = [...cds];
  return { status: 200 };
}

type Response = { status: number; body: Record<string, unknown> & { errorCode?: string; unchanged?: boolean } };
type Request = { send: () => Promise<Response>; apply: (m: Model) => Expected; told: string; cds?: string[] };
const matches = (response: Response, expected: Expected) =>
  response.status === expected.status
  && (expected.code === undefined || response.body.errorCode === expected.code)
  && (expected.unchanged === undefined || response.body.unchanged === expected.unchanged);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** 2つ以上の同じ資源を逆の並びで保存するか。本体は並びの順に行を作るので、互いに待ち合う。 */
const crossed = (a: string[] = [], b: string[] = []) => {
  const positions = a.filter((cd) => b.includes(cd)).map((cd) => b.indexOf(cd));
  return positions.some((position, i) => i > 0 && position < positions[i - 1]!);
};

// 画面の関数は型の外なので、使う形だけをここに書く。
type Web = {
  options: (resourceCd: string, current: number | null, usage: number[] | undefined) => number[];
  build: (params: object) => { rowId: string; resourceCd: string; orderNumber: number }[];
  apply: (assignments: object[], send: (payload: object) => Promise<unknown>, target?: string) => Promise<void>;
};

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const stats = { runs: 0, saves: 0, commands: {} as Record<string, number>, refused: {} as Record<string, number>, known: {} as Record<string, number> };

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('順位ボード・手動順番の操作の組み合わせ', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  let db: typeof import('../../lib/prisma.js').prisma;
  let app: FastifyInstance;
  let web: Web;
  let ready = false;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../lib/prisma.js'));
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerKioskRoutes } = await import('../kiosk.js');
    app = Fastify();
    registerErrorHandler(app);
    await app.register(registerKioskRoutes, { prefix: '/api' });

    const board = `${resolve(process.cwd(), '../web/src')}/features/kiosk/leaderOrderBoard/`;
    const [options, build, send] = await Promise.all(['availableProcessingOrderOptions.ts', 'buildLeaderBoardAutoRankAssignments.ts',
      'applyLeaderBoardAutoRankAssignments.ts'].map((path) => import(board + path)));
    web = { options: options.availableProcessingOrderOptions, build: build.buildLeaderBoardAutoRankAssignments, apply: send.applyLeaderBoardAutoRankAssignments };

    await db.site.create({ data: { key: siteKey, displayName: siteKey } });
    await db.clientDevice.createMany({ data: TERMINALS.map((t) => ({
      name: t.name, location: t.location, apiKey: t.apiKey, siteKey, canProxyOtherDevices: t.mac,
    })) });
    await db.csvDashboard.upsert({
      where: { id: csvDashboardId },
      create: { id: csvDashboardId, name: 'manual-order-opseq', columnDefinitions: [], templateConfig: {} },
      update: {},
    });
    await db.csvDashboardRow.createMany({ data: ROWS.map((row) => ({
      id: row.id, csvDashboardId, occurredAt: new Date('2027-01-01'), dataHash: row.id, rowData: row.rowData,
    })) });
    // 一覧に出るのは FKOJUNST のメール状態が S/R の行。
    await db.productionScheduleFkojunstMailStatus.createMany({ data: ROWS.map((row) => ({
      csvDashboardId, csvDashboardRowId: row.id,
      sourceCsvDashboardId: siteKey, fkojun: '10', fkoteicd: row.rowData.FSIGENCD, fsezono: row.rowData.ProductNo,
      statusCode: 'S', sourceUpdatedAt: new Date(),
    })) });
    ready = true;
  }, 60000);

  const reset = async () => {
    await db.productionScheduleOrderAssignment.deleteMany({ where: { csvDashboardRowId: { in: IDS } } });
    await db.productionScheduleProgress.deleteMany({ where: { csvDashboardRowId: { in: IDS } } });
    await db.productionScheduleManualOrderResourceAssignment.deleteMany({ where: { siteKey } });
    await db.dueManagementOutcomeEvent.deleteMany({ where: { location: siteKey } });
  };

  afterAll(async () => {
    if (ready) {
      await reset();
      await db.csvDashboardRow.deleteMany({ where: { id: { in: IDS } } });
      await db.clientDevice.deleteMany({ where: { siteKey } });
      await db.site.deleteMany({ where: { key: siteKey } });
    }
    await app?.close();
    await db?.$disconnect();
    process.env.DATABASE_URL = originalDatabaseUrl;
  }, 60000);

  class Terminals {
    readonly model = emptyModel();
    readonly views = TERMINALS.map(() => emptyModel());
    readonly executed: Step[] = [];
    outcomes = '';
    readonly statusLog: string[] = [];

    /** Mac が選んでいる端末カード。キオスクは対象端末を送らない。 */
    private target(terminal: number, value: number) {
      return TERMINALS[terminal]!.mac ? DEVICES[value % DEVICES.length] : undefined;
    }

    private async call(terminal: number, method: 'GET' | 'PUT', path: string, payload?: object): Promise<Response> {
      const response = await app.inject({
        method, url: `/api/kiosk/production-schedule${path}`, headers: { 'x-client-key': TERMINALS[terminal]!.apiKey },
        ...(payload ? { payload } : {}),
      });
      return { status: response.statusCode, body: response.json() };
    }

    private async get(terminal: number, path: string, query: Record<string, string | undefined>) {
      const search = new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined));
      const response = await this.call(terminal, 'GET', `${path}?${search}`);
      if (response.status !== 200) throw new Error(`決まりD[読める]: ${path || '一覧'} が ${response.status} ${JSON.stringify(response.body)}`);
      return response.body;
    }

    /** 画面が読む3つ(一覧・使用中の番号・資源の割り当て)。 */
    private async read(terminal: number) {
      const targetDeviceScopeKey = this.target(terminal, terminal);
      const query = { resourceCds: RESOURCES.join(','), targetDeviceScopeKey };
      const list = await this.get(terminal, '', { ...query, allowResourceOnly: 'true', pageSize: '400' }) as unknown as
        { rows: { id: string; processingOrder: number | null; rowData: { progress?: string } }[] };
      const usage = (await this.get(terminal, '/order-usage', query)).usage as Record<string, number[]>;
      const assignments = (await this.get(terminal, '/manual-order-resource-assignments', { siteKey })).assignments as
        { deviceScopeKey: string; resourceCds: string[] }[];
      const byId = new Map(list.rows.map((row) => [row.id, row]));
      const seen: Model = {
        orders: IDS.map((id) => byId.get(id)?.processingOrder ?? null),
        done: IDS.map((id) => byId.get(id)?.rowData.progress === COMPLETED_PROGRESS_VALUE),
        cards: DEVICES.map((key) => assignments.find((entry) => entry.deviceScopeKey === key)?.resourceCds ?? []),
      };
      return { seen, usage, rows: list.rows.length };
    }

    private usageOf(m: Model) {
      return Object.fromEntries(RESOURCES.map((cd) =>
        [cd, m.orders.filter((order, i): order is number => order != null && ROWS[i]!.resourceCd === cd)]));
    }

    private async check(told: string) {
      const m = this.model;
      const saved = await db.productionScheduleOrderAssignment.findMany({
        where: { csvDashboardRowId: { in: IDS } }, select: { csvDashboardRowId: true, location: true, resourceCd: true, orderNumber: true },
      });
      const slots = saved.map((a) => `${a.location} ${a.resourceCd} ${a.orderNumber}`);
      if (new Set(slots).size !== slots.length) throw new Error(`決まりC[同じ資源の同じ番号は1行]: ${told} ${slots.join(' / ')}`);
      const elsewhere = saved.filter((a) => a.location !== siteKey);
      if (elsewhere.length) throw new Error(`決まりB[順位は拠点に1つ]: ${told} ${JSON.stringify(elsewhere)}`);
      const orders = IDS.map((id) => saved.find((a) => a.csvDashboardRowId === id)?.orderNumber ?? null);
      if (!same(orders, m.orders)) throw new Error(`決まりB[保存された順位]: ${told} 期待=${m.orders.join(',')} 実際=${orders.join(',')}`);

      const terminal = stats.saves % TERMINALS.length;
      const { seen, usage, rows } = await this.read(terminal);
      if (rows !== ROWS.length) throw new Error(`決まりD[一覧の行]: ${told} ${rows}行`);
      if (!same(seen, m)) throw new Error(`決まりD[画面で読める内容]: ${told} 期待=${JSON.stringify(m)} 実際=${JSON.stringify(seen)}`);
      const expectedUsage = this.usageOf(m);
      const sorted = (u: Record<string, number[]>) => RESOURCES.map((cd) => [...(u[cd] ?? [])].sort((a, b) => a - b));
      if (!same(sorted(usage), sorted(expectedUsage))) {
        throw new Error(`決まりD[使用中の番号]: ${told} 期待=${JSON.stringify(expectedUsage)} 実際=${JSON.stringify(usage)}`);
      }

      const overview = await this.get(terminal, '/due-management/manual-order-overview', { siteKey }) as unknown as {
        devices: { deviceScopeKey: string; resources: { resourceCd: string; rows: { orderNumber: number; fhincd: string }[] }[] }[];
      };
      const cards = DEVICES.map((key) => overview.devices.find((d) => d.deviceScopeKey === key)?.resources
        .map((r) => [r.resourceCd, r.rows.map((row) => `${row.orderNumber}:${row.fhincd}`)]));
      const expectedCards = m.cards.map((cds) => cds.map((cd) => [cd, ROWS
        .flatMap((row, i) => row.resourceCd === cd && m.orders[i] != null ? [[m.orders[i]!, row.rowData.FHINCD] as const] : [])
        .sort((a, b) => a[0] - b[0]).map(([order, fhincd]) => `${order}:${fhincd}`)]));
      if (!same(cards, expectedCards)) {
        throw new Error(`決まりD[端末カード]: ${told} 期待=${JSON.stringify(expectedCards)} 実際=${JSON.stringify(cards)}`);
      }
      const legacy = overview.devices.some((d) => d.deviceScopeKey === MANUAL_ORDER_LEGACY_SITE_BUCKET_KEY);
      const expectLegacy = m.cards.every((cds) => cds.length === 0) && m.orders.some((order) => order != null);
      if (legacy !== expectLegacy) throw new Error(`決まりD[旧データの端末カード]: ${told} 期待=${expectLegacy} 実際=${legacy}`);

      if (m.orders.some((order, i) => order != null && m.done[i])) {
        throw new Error(`決まりG[完了した行は順位を持たない]: ${told} orders=${m.orders.join(',')} done=${m.done.join(',')}`);
      }
    }

    private note(response: Response) {
      this.statusLog.push(String(response.status));
      this.outcomes += response.status === 200 ? 'o' : '-';
      if (response.status === 200) stats.saves += 1;
      else stats.refused[response.body.errorCode ?? String(response.status)] = (stats.refused[response.body.errorCode ?? String(response.status)] ?? 0) + 1;
    }

    /** 書き込みが通った端末は、画面が取り直す。 */
    private async refresh(terminal: number, response: Response) {
      if (response.status === 200) this.views[terminal] = (await this.read(terminal)).seen;
    }

    private async single(terminal: number, request: Request) {
      const response = await request.send();
      const expected = request.apply(this.model);
      this.note(response);
      if (!matches(response, expected)) {
        throw new Error(`決まりA[受け付けと断り]: ${request.told} 期待=${JSON.stringify(expected)} 実際=${response.status} ${JSON.stringify(response.body)}`);
      }
      await this.check(request.told);
      await this.refresh(terminal, response);
    }

    /** 2台の要求を同時に送る。結果は、どちらかを先に処理した時と同じでなければならない。 */
    private async together(first: [number, Request], second: [number, Request]) {
      const pair = [first, second] as const;
      const responses = await Promise.all(pair.map(([, request]) => request.send()));
      const serial = [[0, 1], [1, 0]].map((order) => {
        const model = copy(this.model);
        const expected: Expected[] = [];
        for (const i of order) expected[i!] = pair[i!]![1].apply(model);
        return { model, expected };
      });
      responses.forEach((response) => this.note(response));
      const saved = await db.productionScheduleOrderAssignment.findMany({
        where: { csvDashboardRowId: { in: IDS } }, select: { csvDashboardRowId: true, orderNumber: true },
      });
      const orders = IDS.map((id) => saved.find((a) => a.csvDashboardRowId === id)?.orderNumber ?? null);
      const { seen } = await this.read(0);
      const told = `同時に ${first[1].told} と ${second[1].told}`;
      let found = serial.find(({ model, expected }) =>
        responses.every((response, i) => matches(response, expected[i]!)) && same(orders, model.orders) && same(seen, model));
      const loser = responses.findIndex((response) => response.status === 503 && response.body.errorCode === 'P2034');
      if (!found && loser >= 0 && crossed(first[1].cds, second[1].cds)) {
        // 片方だけを処理した状態と一致する時だけ、既知として数える。
        const model = copy(this.model);
        const expected = pair[1 - loser]![1].apply(model);
        if (matches(responses[1 - loser]!, expected) && same(orders, model.orders) && same(seen, model)) {
          found = { model, expected: [] };
          const rule = '決まりE[逆の並びの同時割り当ては断りではなく503になる]';
          stats.known[rule] = (stats.known[rule] ?? 0) + 1;
        }
      }
      if (!found) {
        throw new Error(`決まりE[同時の操作は順に処理した時と同じ]: ${told} 応答=${responses.map((r) => `${r.status}:${r.body.errorCode ?? r.body.unchanged ?? ''}`).join(',')}`
          + ` 順位=${orders.join(',')} 先が前者なら=${serial[0]!.model.orders.join(',')}`);
      }
      Object.assign(this.model, found.model);
      await this.check(told);
      for (let i = 0; i < 2; i += 1) await this.refresh(pair[i]![0], responses[i]!);
    }

    private order(terminal: number, row: number, n: number | null): Request {
      const targetDeviceScopeKey = this.target(terminal, row);
      return {
        told: `${TERMINALS[terminal]!.name}が${ROWS[row]!.rowData.FHINCD}の順位を${n ?? '未設定'}にする`,
        send: () => this.call(terminal, 'PUT', `/${IDS[row]}/order`,
          { resourceCd: ROWS[row]!.resourceCd, orderNumber: n, ...(targetDeviceScopeKey ? { targetDeviceScopeKey } : {}) }),
        apply: (m) => save(m, row, n),
      };
    }
    private completion(terminal: number, row: number): Request {
      const done = !this.views[terminal]!.done[row];
      return {
        told: `${TERMINALS[terminal]!.name}が${ROWS[row]!.rowData.FHINCD}を${done ? '完了' : '未完了に戻す'}`,
        send: () => this.call(terminal, 'PUT', `/${IDS[row]}/completion`, { intent: done ? 'complete' : 'incomplete' }),
        apply: (m) => complete(m, row, done),
      };
    }
    private assignment(terminal: number, device: number, pick: number, turn: number): Request {
      const view = this.views[terminal]!;
      // 画面は、写しでほかの端末が使っている資源を選べない。
      const free = RESOURCES.filter((cd) => !view.cards.some((card, i) => i !== device && card.includes(cd)));
      const chosen = free.filter((_, i) => (pick >> i) & 1);
      const cds = chosen.length ? [...chosen.slice(turn % chosen.length), ...chosen.slice(0, turn % chosen.length)] : [];
      return {
        told: `${TERMINALS[terminal]!.name}が${TERMINALS[device]!.name}の資源を[${cds.map((cd) => cd.slice(0, 3)).join(',')}]にする`,
        send: () => this.call(terminal, 'PUT', '/manual-order-resource-assignments', { siteKey, deviceScopeKey: DEVICES[device], resourceCds: cds }),
        apply: (m) => assign(m, device, cds),
        cds,
      };
    }

    /** 画面の選択肢(今の番号と、写しで空いている番号)から選ぶ。0 番目は未設定。 */
    private option(terminal: number, row: number, value: number) {
      const view = this.views[terminal]!;
      const options = web.options(ROWS[row]!.resourceCd, view.orders[row]!, this.usageOf(view)[ROWS[row]!.resourceCd]);
      const choices = [null, ...options];
      return choices[value % choices.length]!;
    }

    async step([kind, values]: Step): Promise<boolean> {
      const [who = 0, which = 0, value = 0, extra = 0] = values;
      const terminal = who % TERMINALS.length;
      const other = (terminal + 1 + (extra % 2)) % TERMINALS.length;
      const row = which % ROWS.length;
      // 同じ資源の別の行。同時の操作が番号を取り合うようにする。
      const sibling = RESOURCES.indexOf(ROWS[row]!.resourceCd) * 5 + ((row % 5) + 1 + (extra % 4)) % 5;
      const view = this.views[terminal]!;
      const run = async () => {
        if (kind === '読み直す') this.views[terminal] = (await this.read(terminal)).seen;
        else if (kind === '順位') await this.single(terminal, this.order(terminal, row, this.option(terminal, row, value)));
        else if (kind === '盤で順位') {
          if (view.done[row]) return false;
          await this.single(terminal, this.order(terminal, row, this.option(terminal, row, value)));
        } else if (kind === '完了') await this.single(terminal, this.completion(terminal, row));
        else if (kind === '割り当て') await this.single(terminal, this.assignment(terminal, which % DEVICES.length, value, extra));
        else if (kind === '自動順位') {
          const resourceCd = ROWS[row]!.resourceCd;
          const shown = ROWS.flatMap((r, i) => view.done[i] ? [] : [{ id: r.id, resourceCd: r.resourceCd, processingOrder: view.orders[i] }]);
          const turn = shown.length ? value % shown.length : 0;
          const plan = web.build({ resourceCd, sortedRows: [...shown.slice(turn), ...shown.slice(0, turn)], usageNumbers: this.usageOf(view)[resourceCd] });
          if (!plan.length) return false;
          let response: Response | undefined;
          const targetDeviceScopeKey = this.target(terminal, which);
          await this.single(terminal, {
            told: `${TERMINALS[terminal]!.name}が自動順位(${plan.map((p) => `${ROWS[IDS.indexOf(p.rowId)]!.rowData.FHINCD}=${p.orderNumber}`).join(',')})`,
            send: async () => {
              await web.apply(plan, async (payload) => { response = await this.call(terminal, 'PUT', '/order/auto-rank', payload); }, targetDeviceScopeKey);
              return response!;
            },
            apply: (m) => auto(m, plan.map((p) => ({ row: IDS.indexOf(p.rowId), n: p.orderNumber }))),
          });
        } else if (kind === '同時に順位') {
          const n = this.option(terminal, row, 1 + (value % 10));
          await this.together([terminal, this.order(terminal, row, n)], [other, this.order(other, sibling, n)]);
        } else if (kind === '同時に完了') {
          await this.together([terminal, this.completion(terminal, row)], [other, this.completion(other, value % 3 ? sibling : row)]);
        } else if (kind === '同時に順位と完了') {
          const target = value % 3 ? sibling : row;
          await this.together([terminal, this.order(terminal, row, this.option(terminal, row, 1 + value))], [other, this.completion(other, target)]);
        } else {
          await this.together([terminal, this.assignment(terminal, which % DEVICES.length, 1 + (value % 7), 0)],
            [other, this.assignment(other, (which + 1) % DEVICES.length, 1 + (value % 7), extra)]);
        }
        return true;
      };
      this.executed.push([kind, values]);
      const ran = await run();
      if (!ran) this.executed.pop();
      else stats.commands[kind] = (stats.commands[kind] ?? 0) + 1;
      return ran;
    }
  }

  const play = async (run: (t: Terminals) => Promise<void>) => {
    await reset();
    const t = new Terminals();
    stats.runs += 1;
    await run(t);
    return t;
  };

  class Command implements AsyncCommand<object, Terminals> {
    constructor(private readonly kind: Kind, private readonly values: number[]) {}
    check = () => true;
    async run(_model: object, t: Terminals) { await t.step([this.kind, this.values]); }
    toString() { return `${this.kind}(${this.values.join(',')})`; }
    [fc.cloneMethod]() { return new Command(this.kind, this.values); }
  }

  // values = [端末, 行か端末カード, 選択肢, 追加]。行 0〜4 が資源1、5〜9 が資源2。
  const FIXED: [string, Step[], string][] = [
    ['同じ番号は後の端末が断られ、完了で後ろの番号が詰まる',
      [['順位', [0, 0, 1, 0]], ['順位', [1, 1, 1, 0]], ['読み直す', [1]], ['順位', [1, 1, 1, 0]], ['完了', [0, 0]]], 'o-oo'],
    ['資源の割り当ては古い画面からは取れない',
      [['割り当て', [0, 0, 1, 0]], ['割り当て', [1, 1, 1, 0]], ['割り当て', [2, 2, 2, 0]]], 'o-o'],
    ['自動順位の後に完了して取り消す',
      [['自動順位', [2, 0, 0, 0]], ['完了', [2, 1]], ['完了', [2, 1]]], 'ooo'],
    ['古い画面の自動順位は何も付けずに断る',
      [['順位', [0, 4, 1, 0]], ['自動順位', [1, 0, 0, 0]]], 'o-'],
    ['完了した行に古い画面から順位を付けると断られる',
      [['完了', [0, 0]], ['順位', [1, 0, 1, 0]]], 'o-'],
  ];
  it.skipIf(REPLAY).each(FIXED)('決まった手順: %s', async (_name, steps, outcomes) => {
    const t = await play(async (terminals) => { for (const step of steps) await terminals.step(step); });
    expect(t.outcomes, t.statusLog.join(',')).toBe(outcomes);
  }, 120000);

  /** 空の状態から始めると番号の取り合いが少ないので、用意した状態からも始める。 */
  const STAGES: Step[][] = [
    [],
    [['割り当て', [0, 0, 1, 0]], ['割り当て', [0, 1, 2, 0]]],
    [['割り当て', [0, 0, 3, 0]], ['自動順位', [0, 0, 0, 0]], ['自動順位', [1, 5, 0, 0]], ['読み直す', [2]]],
  ];

  it.skipIf(REPLAY)('自動で作る操作の並び', async () => {
    Object.assign(stats, { runs: 0, saves: 0, commands: {}, refused: {}, known: {} });
    const started = Date.now();
    let last: { steps: Step[]; error: unknown } | undefined;
    let other: unknown;
    let active: Promise<unknown> | undefined;
    const commandArbitraries = KINDS.flatMap((kind) => Array.from({ length: WEIGHTS[kind] }, () =>
      fc.tuple(fc.nat(2), fc.nat(14), fc.nat(59), fc.nat(3)).map((values) => new Command(kind, values))));
    try {
      await fc.assert(fc.asyncProperty(fc.nat(STAGES.length - 1),
        fc.commands(commandArbitraries, { maxCommands: MAX_COMMANDS, size: 'max' }),
        (stage, commands) => active = play(async (t) => {
          try {
            for (const step of STAGES[STAGES.length - 1 - stage]!) await t.step(step);
            await fc.asyncModelRun(() => ({ model: {}, real: t }), commands);
          } catch (error) {
            const steps = [...t.executed];
            if (!isDefect(error, steps)) other = error;
            else if (!last || steps.length <= last.steps.length) last = { steps, error };
            throw error;
          }
        }).then(() => undefined)
      ), { numRuns: RUNS, seed: SEED, interruptAfterTimeLimit: TIME_LIMIT_MS, markInterruptAsFailure: false, endOnFailure: false });
    } finally {
      // 時間切れで打ち切った1通りは裏で走り続けるので、後片付けの前に終わりを待つ。
      await (active as Promise<unknown> | undefined)?.catch(() => undefined);
      emit({ type: 'random', seed: SEED, runs: stats.runs, saves: stats.saves, commands: stats.commands, refused: stats.refused, known: stats.known,
        interrupted: Date.now() - started >= TIME_LIMIT_MS,
        failure: last ? { ...describeFailure(last.error), steps: last.steps } : null,
        error: other ? (other instanceof Error ? other.message : String(other)).slice(0, 600) : null });
    }
    if (last) throw last.error;
  }, 900000);

  it.skipIf(!REPLAY)('渡された手順の再生', async () => {
    for (const { id, steps } of REPLAY ?? []) {
      try {
        await play(async (t) => { for (const step of steps) await t.step(step); });
        emit({ type: 'replay', id, ok: true });
      } catch (error) {
        if (isDefect(error, steps)) emit({ type: 'replay', id, ok: false, ...describeFailure(error) });
        else emit({ type: 'replay', id, error: (error instanceof Error ? error.message : String(error)).slice(0, 600) });
      }
    }
  }, 900000);
});
