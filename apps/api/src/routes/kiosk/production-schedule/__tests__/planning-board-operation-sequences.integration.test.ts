/**
 * 製番ボードの操作の組み合わせを、端末の本物の送信待ち(Outbox)と本物の API・DB で流す。
 * これまでの方式(ローカル運用でない通常の端末)は、未送信の並びが開き直しで失われるのが元からの仕様なので対象外。
 */
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { boardHeaders, grindingPlanningBoardLaneKey, planningBoardRankBand, PRODUCTION_SCHEDULE_GRINDING_RESOURCE_CDS } from '@raspi-system/shared-types';
import fc from 'fast-check';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { resolveLocationScopeContext } from '../../../../lib/location-scope-resolver.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../../../../services/production-schedule/constants.js';
import { ciWorkerDatabaseUrl } from '../../../../test/ci-worker-database.js';

const SEED: number | undefined = undefined;
const RUNS = 15;
const MAX_COMMANDS = 12;
const TIME_LIMIT_MS = 240_000;

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const original = process.env.DATABASE_URL, siteKey = 'opseq-' + randomUUID();
const suffix = randomUUID().replace(/-/g, '').slice(0, 12);
const seibans = { dCompany: 'D' + suffix, general: 'G' + suffix };
const runId = randomUUID();

const resources = ['021', '022', '023'];
const seeds = resources.flatMap((resourceCd, lane) => [
  ...Array.from({ length: 10 }, (_, i) => ({ resourceCd, source: 'general' as const, rank: i + 1 })),
  ...[11, 20, 30, 40, 50].map((rank, i) => ({ resourceCd, source: !lane && i === 1 ? 'dCompany' as const : 'general' as const, rank }))
]);
const rows = seeds.map((seed, i) => ({ id: randomUUID(), csvDashboardId, occurredAt: new Date('2026-11-10'), dataHash: siteKey + i,
  rowData: { FSEIBAN: seibans[seed.source], FHINCD: 'PART' + String(i).padStart(5, '0'), FSIGENCD: seed.resourceCd, FKOJUN: i % 2 ? '20' : '10',
    ProductNo: String(20000000 + i), FSIGENSHOYORYO: '30' } }));
// 工順20の品には前工程(盤面の外の機械)を置く。着は本番では前工程のある品だけの操作。
const priorRows = rows.filter(row => row.rowData.FKOJUN === '20').map(row => ({ ...row, id: randomUUID(), dataHash: row.dataHash + '-prior',
  rowData: { ...row.rowData, FKOJUN: '10', FSIGENCD: PRODUCTION_SCHEDULE_GRINDING_RESOURCE_CDS[0] } }));

const query = { category: 'cutting', view: 'resource', plant: 'mishima', completionFilter: 'all', dueSource: 'excel', scheduleSource: 'both', includePieces: true };
const operationHeader = Object.keys(boardHeaders(randomUUID()).headers)[0]!.toLowerCase();
const app = Fastify();
let db: typeof import('../../../../lib/prisma.js').prisma;
let drain: () => Promise<unknown>;
let web: Record<string, any>;

/* ---- 端末側の部品 ---- */
const stored = new Map<string, unknown>();
let page = 0; // 開き直しの後は、古いページの idb への書き込みを捨てる
const GONE = Symbol('gone');
const openDB = async () => {
  const mine = page;
  return { close() {}, transaction() {
    const writes = new Map<string, unknown>();
    const read = (k: string) => writes.has(k) ? writes.get(k) : stored.has(k) ? stored.get(k) : GONE;
    let aborted = false;
    return { abort() { aborted = true; },
      get done() { return Promise.resolve().then(() => {
        if (aborted || mine !== page) return;
        for (const [k, v] of writes) v === GONE ? stored.delete(k) : stored.set(k, v);
      }); },
      store: {
        get: async (k: string) => { const v = read(k); return v === GONE ? undefined : structuredClone(v); },
        getKey: async (k: string) => read(k) === GONE ? undefined : k,
        getAllKeys: async () => [...new Set([...stored.keys(), ...writes.keys()])].filter(k => read(k) !== GONE),
        put: async (v: unknown, k: string) => { writes.set(k, structuredClone(v)); },
        delete: async (k: string) => { writes.set(k, GONE); }
      } };
  } };
};

type Sent = { method: string; url: string; headers: Record<string, string>; body: unknown };
const net = { offline: false, loseNext: false, holdNext: false,
  held: null as null | ((deliver: boolean) => void), reached: null as null | (() => void) };
const sent = new Map<string, Sent>();
const replies = new Map<string, any>();
const rejected: string[] = []; // サーバーが断った保存(版の古さの断りを除く)
/** 版の古さ(STALE)の断りを「断られた操作 ← 返事が届く前に版を上げた先の操作」の形で数える。最初の1件で止めず、最後に不合格にする。 */
const stale = new Map<string, { count: number; example: string }>();
let staleInRun: string[] = [];
let sending: { op: any; earlier: { type: string; operationId: string }[] };
const KNOWN_STALE = 'arrival ← 並べ替え'; // 既知(疑いとして報告済み)はこの形だけ
function staleShape() {
  const refs = [...JSON.stringify(sending.op.payload).matchAll(/"itemId":"([^"]+)","itemRevision":"([^"]+)"/g)];
  const causes = sending.earlier.filter(o => refs.some(([, id, revision]) => replies.get(o.operationId)?.previousItemRevisions?.[id!] === revision));
  return `${sending.op.operationType} ← ${[...new Set(causes.map(o => o.type))].sort().join('と') || '不明'}`;
}
const stats = { runs: 0, saves: 0, legacyBulk: 0, refusedEnqueues: 0, reapplied: 0, commands: {} as Record<string, number> };
const realNow = Date.now.bind(Date);
let clock = 0;

const networkError = (config: unknown) => Object.assign(new Error('Network Error'), { config, isAxiosError: true, code: 'ERR_NETWORK' });

async function adapter(config: any) {
  if (net.offline) throw networkError(config);
  const full = new URL(web.api.getUri(config), 'http://x');
  const headers = { ...config.headers.toJSON(), 'x-client-key': 'A' } as Record<string, string>;
  let body: any = config.data;
  if (body instanceof Blob) body = Buffer.from(await body.arrayBuffer());
  else if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) body = Buffer.from(body as ArrayBuffer);
  const request = { method: config.method.toUpperCase(), url: full.pathname.replace(/^\/api/, '') + full.search, headers, body };
  const key = Object.keys(headers).find(name => name.toLowerCase() === operationHeader);
  const save = !!key && request.method !== 'GET';
  const lose = save && net.loseNext, hold = save && net.holdNext;
  if (lose) net.loseNext = false;
  if (hold) net.holdNext = false;
  const res = await app.inject({ method: request.method as 'PUT', url: request.url, headers, payload: body });
  if (save) {
    stats.saves++;
    if (request.url.includes('resource-order/bulk')) stats.legacyBulk++;
    if (res.statusCode < 300) { sent.set(headers[key!]!, request); replies.set(headers[key!]!, res.json()); }
    else if (res.statusCode === 409 && res.json().errorCode === 'STALE_PLANNING_BOARD_ITEM') staleInRun.push(staleShape());
    else rejected.push(`${request.url.split('/').pop()} ${res.statusCode} ${res.body.slice(0, 300)}`);
  }
  if (res.statusCode >= 500) console.log('5xx', request.method, request.url, res.body.slice(0, 500));
  if (hold) {
    const deliver = await new Promise<boolean>(done => { net.held = done; net.reached?.(); });
    if (!deliver) throw networkError(config);
  }
  if (lose) throw networkError(config);
  const response = { data: res.body, status: res.statusCode, statusText: '', headers: res.headers, config, request: {} };
  if (res.statusCode >= 200 && res.statusCode < 300) return response;
  throw Object.assign(new Error('HTTP ' + res.statusCode + ' ' + res.body.slice(0, 300)), { response, config, isAxiosError: true });
}

const getBoard = () => web.getBoard(query) as Promise<any>;
const itemResource = (item: any) => item.effectiveResourceCd ?? item.originalResourceCd;
const lanes = (board: any) => Object.fromEntries(resources.map(cd => [cd, web.laneBars(cd, board.items, board.testBars ?? [], board.registeredFseibans ?? [], board)
  .map((bar: any) => bar.itemId) as string[]]));
const FIELDS = ['itemRevision', 'version', 'effectiveResourceCd', 'isCompleted', 'manualArrivalDate', 'arrived', 'orderPinned'] as const;
const fingerprint = (board: any) => ({
  items: Object.fromEntries(board.items.map((i: any) => [i.fhincd, Object.fromEntries(FIELDS.map(f =>
    [f, f === 'orderPinned' ? !!i[f] : i[f] ?? null]))])),
  lanes: lanes(board)
});
/** 違う品と並びだけを短く出す。 */
const differences = (mine: ReturnType<typeof fingerprint>, server: ReturnType<typeof fingerprint>) => [
  ...Object.keys(server.items).flatMap(k => FIELDS.filter(f => mine.items[k]?.[f] !== server.items[k]![f])
    .map(f => `${k.slice(-5)}.${f}: 端末=${mine.items[k]?.[f]} サーバー=${server.items[k]![f]}`)),
  ...resources.filter(cd => String(mine.lanes[cd]) !== String(server.lanes[cd])).map(cd => `${cd}の並び`)];
const short = (item: any) => String(item.fhincd).slice(-5);

class Terminal {
  outbox: any; latest: any;
  accepted = new Set<string>();
  moves = new Set<string>();
  refused: { operationId: string; originalOperationId?: string; reason: unknown }[] = [];
  intent = { completion: new Map<string, boolean>(), arrival: new Map<string, boolean>(), move: new Map<string, string>() };
  private running: Promise<void> | null = null;
  private stash: { board: any; saves: number } | null = null;
  /** 待ち操作がある間に届いていた盤面。useProjectedBoard の pendingRead にあたる。 */
  private heldId: string | null = null;

  constructor(first: any) { this.latest = first; this.open(); }

  private open() {
    this.outbox = web.createOutbox('d', { syncClock: true, changed() {}, current: () => true,
      canSend: async () => !net.offline, // 本番は送る前に端末の権限を読み、圏外なら送った印を付けずに止まる
      send: async (op: any, board: any) => {
        sending = { op, earlier: (await this.outbox.read()).operations.filter((o: any) => o.sequence < op.sequence).map((o: any) => ({ operationId: o.operationId,
          type: o.operationType !== 'placements' ? o.operationType : this.moves.has(o.originalOperationId ?? o.operationId) ? '移動' : '並べ替え' })) };
        return web.send(op, board);
      },
      refused: (op: any, reason: unknown) => this.refused.push({ operationId: op.operationId, originalOperationId: op.originalOperationId, reason }) });
  }

  private scope() { return { devicePartition: 'd', siteKey: this.latest.siteKey, plant: 'mishima', scheduleSource: 'both', category: 'cutting' }; }

  /** 画面に見えている盤面。土台の選び方は useProjectedBoard の localBase に合わせてある。 */
  async shown() {
    const data = await this.outbox.read();
    const key = web.scopeKey(this.scope());
    const operations = data.operations.filter((op: any) => web.scopeKey(op) === key);
    const saved = data.bases[key];
    if (operations.length) this.heldId = this.latest.snapshotId;
    const base = saved && (operations.length || [saved.snapshotId, this.heldId].includes(this.latest.snapshotId)) ? saved : this.latest;
    const board = web.projectDisplay(this.confirmed(base), operations).board;
    return { base, board, operations: data.operations as any[] };
  }

  private confirmed(board: any) { return { ...this.scope(), completionFilter: 'all', dueSource: 'excel', board }; }

  /** enqueue が通ったら受け付けた操作として数える。 */
  private async accept(queued: Promise<unknown> | undefined, record: (ids: string[]) => void) {
    if (!queued) return false;
    const before = new Set((await this.outbox.read()).operations.map((op: any) => op.operationId));
    try { await queued; } catch (error) {
      if (!(error instanceof web.PreconditionError)) throw error;
      stats.refusedEnqueues++;
      return false;
    }
    const added = (await this.outbox.read()).operations.map((op: any) => op.operationId).filter((id: string) => !before.has(id));
    for (const id of added) this.accepted.add(id);
    if (added.length) this.heldId = this.latest.snapshotId;
    record(added);
    return true;
  }

  async enqueue(view: { base: any }, request: any, targetIds: string[], record: () => void = () => {}) {
    const ok = await this.accept(this.outbox.enqueue({ ...this.confirmed(view.base), ...request, targetIds }), record);
    await this.sync();
    return ok;
  }

  /** placementWrites を、本番の書き込み待ち(ローカル運用の道)と同じつなぎで呼ぶ。 */
  async write(view: { base: any; board: any }, act: (writes: any) => unknown, record: (ids: string[]) => void = () => {}) {
    let queued: Promise<unknown> | undefined;
    let failed: unknown;
    const outbox = { enqueue: (input: any) => (queued = this.outbox.enqueue(input)) };
    const enqueueWrite = (write: any) => web.enqueueLocal({ outbox, base: this.confirmed(view.base), local: write.localRequest, dueSource: 'excel',
      laneResources: write.laneResources, laneBaseline: write.laneBaseline ?? view.board.laneRevisions, laneKey: grindingPlanningBoardLaneKey,
      itemIds: write.itemIds, staleError: () => new Error('stale lane'), isCurrent: () => true,
      onSaved: () => write.onSaved?.({}, new Map()), onFailed: write.onFailed, onError: (error: unknown) => { failed = error; } });
    const writes = web.placementWrites(enqueueWrite, { current: view.board.items }, view.board.registeredFseibans ?? [], view.board.testBars ?? [],
      true, ['placements'], query, view.board);
    const result = act(writes);
    const ok = await this.accept(queued, record);
    if (!queued && failed) throw failed;
    await this.sync();
    return ok ? 'ok' : String(result);
  }

  /** 応答を止められていない限り、replay の終わりまで待つ。 */
  async sync(): Promise<void> {
    if (net.held) return;
    if (this.running) await this.running;
    const reached = new Promise<void>(done => { net.reached = done; });
    const running: Promise<void> = this.outbox.replay().finally(() => { if (this.running === running) this.running = null; });
    this.running = running;
    await Promise.race([running, reached]);
    if (!net.held) await this.rereadIfDrained();
  }

  async release(deliver = true) {
    const done = net.held;
    if (!done) return;
    net.held = null;
    done(deliver);
    await this.running;
    this.running = null;
  }

  /** 本番と同じく、送り終えたら読み直す。読み直す前に見えていた盤面が、サーバーの盤面と同じことを見る。 */
  private async rereadIfDrained() {
    if (net.offline || this.heldId !== this.latest.snapshotId) return;
    const { board, operations } = await this.shown();
    if (operations.length) return;
    this.latest = await getBoard();
    this.heldId = null;
    expect(differences(fingerprint(board), fingerprint(this.latest)), '決まりD[端末とサーバーが一致]: 送り終えた時').toEqual([]);
  }

  async reload() { if (!net.offline) this.latest = await getBoard(); await this.shown(); }
  async fetchLate() { if (!net.offline) this.stash = { board: await getBoard(), saves: stats.saves }; }

  /** 遅れて届く盤面。送り終えた後の読み直しは、それより前に始めた読みを打ち切る。 */
  async deliver() {
    const stash = this.stash;
    this.stash = null;
    if (stash && (stash.saves === stats.saves || (await this.outbox.read()).operations.length)) this.latest = stash.board;
    if (stash) await this.shown();
    return !!stash;
  }

  private async pendingView() {
    const view = await this.shown();
    return { operations: view.operations.map(op => ({ operationId: op.operationId, payload: op.payload })), lanes: lanes(view.board) };
  }

  async reopen() {
    const before = await this.pendingView();
    page++;
    await this.release(false);
    await this.running;
    this.running = null;
    await this.outbox.close(); this.open();
    await this.outbox.read();
    expect(await this.pendingView(), '決まり[開き直し]: 待ち操作と投影後の並びが開き直しで変わった').toEqual(before);
    if (!net.offline) { await this.reload(); await this.sync(); }
  }

  async checkNothingLost() {
    const data = await this.outbox.read();
    const known = new Set<string>(sent.keys());
    for (const list of [data.operations, data.decisions ?? [], this.refused]) {
      for (const op of list as any[]) { known.add(op.operationId); if (op.originalOperationId) known.add(op.originalOperationId); }
    }
    expect([...this.accepted].filter(id => !known.has(id)), '決まりA[消えない]: 受け付けた操作がどこにも無い').toEqual([]);
  }

  async finish() {
    const before = lanes((await this.shown()).board);
    net.offline = net.loseNext = net.holdNext = false;
    await this.release();
    await this.deliver();
    let left = -1;
    for (let i = 0; i < 40 && left !== 0; i++) {
      clock += 300_000;
      await this.sync();
      left = (await this.outbox.read()).operations.length;
    }
    await this.checkNothingLost();
    expect(rejected, '決まりH[断られない]: 端末は1台なのに、サーバーが保存を断った').toEqual([]);
    const data = await this.outbox.read();
    const dropped = [
      ...(data.decisions ?? []).filter((d: any) => d.action === 'cancel' || d.action === 'unconfirmed'),
      ...this.refused,
      ...data.operations.filter((op: any) => op.state === 'failed')
    ].map((d: any) => ({ type: d.operationType, action: d.action, state: d.state, reason: d.reason ?? d.error }));
    expect(dropped, '決まりB[取り下げが無い]: 端末は1台なのに取り下げ・拒否・失敗がある').toEqual([]);
    expect(data.operations.map((op: any) => [op.operationType, op.state, op.error]), '決まりC[送り切れる]: 待ちが残った').toEqual([]);

    stats.reapplied += (data.decisions ?? []).filter((d: any) => d.action === 'reapply').length;
    const mine = fingerprint((await this.shown()).board), server = await getBoard(), truth = fingerprint(server);
    expect(differences(mine, truth), '決まりD[端末とサーバーが一致]: 最後').toEqual([]);

    const byId = new Map<string, any>(server.items.map((i: any) => [i.itemId, i]));
    const want: unknown[] = [], got: unknown[] = [];
    for (const [id, value] of this.intent.completion) { want.push([short(byId.get(id)), '完了', value]); got.push([short(byId.get(id)), '完了', byId.get(id).isCompleted]); }
    for (const [id, value] of this.intent.arrival) { want.push([short(byId.get(id)), '着', value]); got.push([short(byId.get(id)), '着', byId.get(id).manualArrivalDate != null]); }
    for (const [id, value] of this.intent.move) { want.push([short(byId.get(id)), '機械', value]); got.push([short(byId.get(id)), '機械', itemResource(byId.get(id))]); }
    expect(got, '決まりE[最後の意図が残る]').toEqual(want);
    const named = (order: Record<string, string[]>) => Object.fromEntries(Object.entries(order).map(([cd, list]) => [cd, list.map(id => short(byId.get(id)))]));
    expect(named(truth.lanes), '決まりF[見えていた並びが残る]').toEqual(named(before));

    const saves = [...sent.values()];
    for (const request of new Set([saves[0], saves[saves.length >> 1], saves[saves.length - 1]])) {
      if (!request) continue; // 保存が1件も無い並び
      const res = await app.inject({ method: request.method as 'PUT', url: request.url, headers: request.headers, payload: request.body as Buffer });
      expect(res.statusCode, `決まりG[2回送っても1回分]: ${request.url} ${res.body.slice(0, 300)}`).toBeLessThan(500);
    }
    expect(fingerprint(await getBoard()), '決まりG[2回送っても1回分]: 盤面が変わった').toEqual(truth);
  }

  async dispose() {
    net.offline = net.loseNext = net.holdNext = false;
    page++;
    await this.release(false);
    await this.running?.catch(() => undefined); await this.outbox.close();
  }
}

/* ---- 操作 ---- */
type Kind = '並べ替え' | '移動' | '納期順' | '完了' | '着' | '圏外' | '復帰' | '応答を失う' | '応答を止める' | '放す' | '読み直し' | '遅い読み直し' | '遅い盤面が届く' | '開き直し' | '時刻';

const at = <T>(list: readonly T[], n: number): T | undefined => list.length ? list[n % list.length] : undefined;
const openItems = (board: any) => board.items.filter((i: any) => !i.isCompleted);

async function reorder(t: Terminal, a: number, b: number, after: boolean) {
  const view = await t.shown(), board = view.board;
  const item: any = at(openItems(board), a);
  if (!item) return '';
  const cd = itemResource(item);
  const lane: any[] = web.laneBars(cd, board.items, board.testBars ?? [], board.registeredFseibans ?? [], board);
  const target: any = at(lane.filter(i => i.itemId !== item.itemId && planningBoardRankBand(i, true) === planningBoardRankBand(item, true)), b);
  if (!target) return '';
  const proposed = lane.filter(i => i.itemId !== item.itemId);
  proposed.splice(proposed.findIndex(i => i.itemId === target.itemId) + Number(after), 0, lane.find(i => i.itemId === item.itemId));
  const before = { resourceCd: cd, itemIds: lane.map(i => i.itemId) };
  const order = web.droppedOrder(cd, proposed, proposed.find(i => i.itemId === item.itemId), before, undefined);
  const result = await t.write(view, writes => {
    const placed = writes.drop(item, order, before, () => {}, () => {});
    if (placed !== undefined) return placed;
    return writes.place(bulkWrite(board, cd, order.itemIds, order.movedIds));
  });
  return `${short(item)}→${after ? '後' : '前'}${short(target)} ${result}`;
}

const pin = (i: any) => ({ itemId: i.itemId, itemRevision: i.itemRevision, overrideVersion: i.version });

function bulkWrite(board: any, resourceCd: string, itemIds: string[], movedIds?: string[]) {
  const byId = new Map<string, any>(board.items.map((i: any) => [i.itemId, i]));
  return { localRequest: { operationType: 'resource-order/bulk', payload: { scheduleSource: 'both', sourceRevision: board.sourceRevision, resourceCd,
    ...(movedIds ? { movedIds } : {}), items: itemIds.map(id => pin(byId.get(id))) } },
  label: '順番', laneResources: [resourceCd], itemIds, seibans: [...new Set(itemIds.map(id => byId.get(id).fseiban))], order: true,
  apply: (display: unknown) => display };
}

async function move(t: Terminal, a: number, m: number, p: number, after: boolean) {
  const view = await t.shown(), board = view.board;
  const item: any = at(openItems(board), a);
  if (!item) return '';
  const from = itemResource(item);
  const to = at(resources.filter(cd => cd !== from), m)!;
  const laneOf = (cd: string): any[] => web.laneBars(cd, board.items, board.testBars ?? [], board.registeredFseibans ?? [], board);
  const lane = laneOf(to);
  const target: any = at([null, ...lane.filter(i => web.sameBand(item, i))], p);
  const before = [{ resourceCd: from, itemIds: laneOf(from).map(i => i.itemId) }, { resourceCd: to, itemIds: lane.map(i => i.itemId) }];
  const request = web.withExpectedMount({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version, resourceCd: to }, item);
  const movedItem = web.applyOverride(item, request);
  lane.splice(target ? before[1]!.itemIds.indexOf(target.itemId) + Number(after) : lane.length, 0, movedItem);
  const order = web.droppedOrder(to, lane, movedItem, before[0], undefined);
  const byId = new Map<string, any>(board.items.map((i: any) => [i.itemId, i]));
  const members = order.itemIds.map((id: string) => byId.get(id));
  const result = await t.write(view, writes => writes.place({ localRequest: { operationType: 'resource-move', moveKey: randomUUID(), payload: {
    scheduleSource: 'both', sourceRevision: board.sourceRevision, move: { ...request, expectedMountedResourceCd: item.mountedResourceCd ?? null },
    items: members.map((i: any) => ({ ...pin(i), ...web.pinChange(order, i.itemId) })) } },
  label: '資源CD', laneResources: [from, to], itemIds: order.itemIds, seibans: [...new Set(members.map((i: any) => i.fseiban))], order: true,
  apply: (display: unknown) => display }, before[0]), ids => { t.intent.move.set(item.itemId, to); for (const id of ids) t.moves.add(id); });
  return `${short(item)} ${from}→${to}(${target ? (after ? '後' : '前') + short(target) : '末尾'}) ${result}`;
}

async function dueOrder(t: Terminal, lane: number, num: number, turn: number) {
  const view = await t.shown(), board = view.board;
  const cd = at(resources, lane)!;
  const bars: any[] = web.laneBars(cd, board.items, board.testBars ?? [], board.registeredFseibans ?? [], board);
  const ids: string[] = bars.map(i => i.itemId);
  // 帯の並びは保ち、帯の中だけを番号と回転数で決まる順にする。
  const bandAt = (i: any) => bars.findIndex(o => planningBoardRankBand(o, true) === planningBoardRankBand(i, true));
  const key = (i: any) => (Number(short(i)) * (num * 2 + 1) + turn * 7) % 101;
  const merged: string[] = web.mergeOrder(ids, [...bars].sort((x, y) => bandAt(x) - bandAt(y) || key(x) - key(y)).map(i => i.itemId));
  if (merged.every((id, i) => id === ids[i])) return '';
  const result = await t.write(view, writes => writes.place(bulkWrite(board, cd, merged)));
  return `${cd} ${ids.length}本 ${result}`;
}

async function toggle(t: Terminal, a: number, arrival: boolean) {
  const view = await t.shown();
  const item: any = at(arrival ? openItems(view.board).filter((i: any) => !i.isFirstProcess) : view.board.items, a);
  if (!item) return '';
  const common = { dueSource: 'excel', itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version };
  if (arrival) {
    const recorded = item.manualArrivalDate == null;
    const ok = await t.enqueue(view, { operationType: 'arrival', payload: { ...common, expectedManualArrivalDate: item.manualArrivalDate ?? null, recorded } },
      [item.itemId], () => t.intent.arrival.set(item.itemId, recorded));
    return `${short(item)} 着=${recorded} ${ok ? 'ok' : '断り'}`;
  }
  const complete = !item.isCompleted;
  const ok = await t.enqueue(view, { operationType: 'completion', payload: { ...common, omitLaneRevisions: true, rowId: item.sourceRowId,
    expectedCompleted: item.isCompleted, intent: complete ? 'complete' : 'incomplete' } }, [item.itemId], () => t.intent.completion.set(item.itemId, complete));
  return `${short(item)} 完了=${complete} ${ok ? 'ok' : '断り'}`;
}

class Command implements fc.AsyncCommand<object, Terminal> {
  private detail = '';
  constructor(readonly kind: Kind, readonly n: readonly number[] = []) {}
  check() { return true; }
  async run(_: object, t: Terminal) {
    const [a = 0, b = 0, c = 0, d = 0] = this.n;
    let done = true;
    const named = async (work: Promise<string>) => { this.detail = await work; done = !!this.detail; };
    switch (this.kind) {
      case '並べ替え': await named(reorder(t, a, b, !!(c % 2))); break;
      case '移動': await named(move(t, a, b, c, !!(d % 2))); break;
      case '納期順': await named(dueOrder(t, a, b, c)); break;
      case '完了': await named(toggle(t, a, false)); break; case '着': await named(toggle(t, a, true)); break;
      case '圏外': net.offline = true; break; case '復帰': net.offline = false; await t.sync(); break;
      case '応答を失う': net.loseNext = true; break; case '応答を止める': net.holdNext = !net.held; break;
      case '放す': done = !!net.held; await t.release(); await t.sync(); break;
      case '読み直し': await t.reload(); break; case '遅い読み直し': await t.fetchLate(); break;
      case '遅い盤面が届く': done = await t.deliver(); break;
      case '開き直し': await t.reopen(); break;
      case '時刻': this.detail = `+${a}秒`; clock += a * 1000; await t.sync(); break;
    }
    if (done) stats.commands[this.kind] = (stats.commands[this.kind] ?? 0) + 1;
    await t.checkNothingLost();
  }
  toString() { return `${this.kind}(${this.n.join(',')})${this.detail ? '[' + this.detail + ']' : ''}`; }
  [fc.cloneMethod]() { return new Command(this.kind, this.n); }
}

const n = fc.nat(99);
const command = (kind: Kind, ...args: fc.Arbitrary<number>[]) => args.length
  ? fc.tuple(...args).map(values => new Command(kind, values)) : fc.constant(new Command(kind));
const commandArbitraries = [
  command('並べ替え', n, n, n), command('並べ替え', n, n, n), command('移動', n, n, n, n), command('移動', n, n, n, n),
  command('納期順', n, n, n), command('完了', n), command('完了', n), command('着', n), command('着', n),
  command('圏外'), command('復帰'), command('応答を失う'), command('応答を止める'), command('放す'),
  command('読み直し'), command('遅い読み直し'), command('遅い盤面が届く'), command('開き直し'), command('時刻', fc.integer({ min: 1, max: 300 }))
];
let seeded: ReturnType<typeof fingerprint> | undefined;

async function reset() {
  await drain();
  const { buildGrindingPlanningBoardRowItemId } = await import('../../../../services/production-schedule/grinding-planning-board-projection.js');
  await db.productionScheduleProgress.deleteMany({ where: { csvDashboardRowId: { in: rows.map(row => row.id) } } });
  for (const table of ['productionScheduleGrindingPlanningBoardArrival', 'planningBoardTargetChange', 'productionScheduleGrindingPlanningBoardOperationLedger',
    'productionScheduleGrindingPlanningBoardLaneVersion', 'productionScheduleGrindingPlanningBoardOverride'] as const) await (db[table] as any).deleteMany({ where: { siteKey } });
  await db.productionScheduleGrindingPlanningBoardOverride.createMany({ data: rows.map((row, i) => ({
    csvDashboardId, siteKey, itemKey: buildGrindingPlanningBoardRowItemId(row.rowData), alternateRank: seeds[i]!.rank })) });
  for (const map of [stored, sent, replies]) map.clear();
  rejected.length = 0;
  staleInRun = [];
  Object.assign(net, { offline: false, loseNext: false, holdNext: false, held: null });
}

async function terminal() {
  await reset();
  const board = await getBoard();
  const state = fingerprint(board);
  // 版は保存の作り直しで変わるので、種データかどうかは版を除いて見る。
  const plain = { lanes: state.lanes, items: Object.values(state.items).map((i: any) => [i.effectiveResourceCd, i.isCompleted, i.manualArrivalDate]) };
  seeded ??= plain as never;
  expect(board.items).toHaveLength(rows.length);
  expect(board.items.filter((i: any) => !i.isFirstProcess)).toHaveLength(priorRows.length);
  expect(plain, '決まり[種データ]: 戻した直後の盤面が種データと違う').toEqual(seeded);
  return new Terminal(board);
}

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('planning board operation sequences (dedicated PostgreSQL)', () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../../../lib/prisma.js'));
    const { registerProductionScheduleGrindingPlanningBoardRoute } = await import('../grinding-planning-board.js');
    const { registerErrorHandler } = await import('../../../../plugins/error-handler.js');
    const { createInMemoryLeaderboardShellSnapshotStore } = await import('../../../../services/production-schedule/leaderboard/leaderboard-shell-snapshot.store.js');
    const { scheduleGrindingPlanningBoardRewarm } = await import('../../../../services/production-schedule/grinding-planning-board.service.js');
    const store = createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 60000 });
    drain = () => scheduleGrindingPlanningBoardRewarm({ siteKey, snapshotStore: store, delayMs: 0 });
    registerErrorHandler(app);
    const deps = {
      requireClientDevice: async (raw: unknown) => ({ clientKey: String(raw), clientDevice: { id: 'source-' + raw, apiKey: 'A', name: 'terminal-A', location: siteKey + ' - terminal-A', siteKey, statusClientId: null } }),
      resolveLocationScopeContext, resolveTargetLocation: ({ actorLocation }: { actorLocation: unknown }) => actorLocation, leaderboardShellSnapshotStore: store } as never;
    await registerProductionScheduleGrindingPlanningBoardRoute(app, deps);
    await (await import('../complete.js')).registerProductionScheduleCompleteRoute(app, deps);
    await db.csvDashboard.upsert({ where: { id: csvDashboardId }, create: { id: csvDashboardId, name: 'source-lane', columnDefinitions: [], templateConfig: {} }, update: {} });
    await db.productionScheduleResourceMaster.createMany({ data: resources.map(resourceCd => ({ resourceCd, resourceName: siteKey, resourceClassCd: 'M02', resourceGroupCd: 'IT' })) });
    await db.csvDashboardRow.createMany({ data: [...rows, ...priorRows] });
    await db.productionScheduleDScheduleMinutesImportRun.create({ data: { id: runId, gmailMessageId: runId, subject: siteKey, filename: siteKey,
      meetingDate: new Date('2026-11-10'), receivedAt: new Date('2026-11-10'), status: 'COMPLETED', warnings: [], autoRegisteredSeibans: [] } });
    await db.productionScheduleDScheduleMinutesKindMembership.createMany({ data: (['dCompany', 'general'] as const).map(source => ({
      csvDashboardId, fseiban: seibans[source], kind: source === 'general' ? 'INTERNAL' : 'D_COMPANY', lastSourceRunId: runId, lastMeetingDate: new Date('2026-11-10') })) });
    await db.productionScheduleGrindingPlanningBoardState.create({ data: { csvDashboardId, siteKey, seibanOrder: [] } });
    for (const process of ['cutting', 'grinding'] as const) {
      await db.productionScheduleGrindingPlanningBoardProcessState.upsert({ where: { csvDashboardId_siteKey_process: { csvDashboardId, siteKey, process } },
        create: { csvDashboardId, siteKey, process, seibanOrder: Object.values(seibans) }, update: { seibanOrder: Object.values(seibans) } });
    }

    const root = resolve(process.cwd(), '../web/src') + '/';
    const idb = createRequire(root + 'main.tsx').resolve('idb');
    for (const id of [idb, idb.replace(/index\.cjs$/, 'index.js')]) vi.doMock(id, () => ({ openDB, default: { openDB } }));
    const gp = root + 'features/kiosk/grindingPlanningBoard/';
    const [box, sender, hook, writes, placements, band, pageModel, sort, merge, projection, http, client] = await Promise.all([
      'offline/planningBoardOutbox.ts', 'offline/planningBoardOutboxSender.ts', 'offline/usePlanningBoardOutbox.ts', 'planningBoardPlacementWrites.ts',
      'planningBoardPlacements.ts', 'planningBoardReorderBand.ts', 'planningBoardPageModel.ts', 'sortGrindingPlanningBoardItems.ts',
      'mergeVisibleResourceOrder.ts', 'offline/planningBoardProjection.ts', '../../../api/http.ts',
      '../../../api/domains/production-schedule/grinding-planning-board.ts'].map(path => import(gp + path)));
    web = { createOutbox: box.createPlanningBoardOutbox, PreconditionError: box.PlanningBoardOutboxPreconditionError, send: sender.sendPlanningBoardOperation,
      enqueueLocal: hook.enqueueLocalPlanningBoardWrite, placementWrites: writes.placementWrites, pinChange: writes.pinChange,
      droppedOrder: placements.droppedOrder, sameBand: band.samePlanningBoardReorderBand, applyOverride: pageModel.applyOptimisticOverride,
      withExpectedMount: pageModel.withExpectedMount, laneBars: sort.planningBoardLaneBars, mergeOrder: merge.mergeVisibleResourceOrder,
      projectDisplay: projection.projectDisplay, scopeKey: projection.scopeKey, api: http.api, getBoard: client.getKioskGrindingPlanningBoardSnapshot };
    web.api.defaults.adapter = adapter;
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clock);
  }, 60000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await drain?.();
    await reset();
    await app.close();
    await db.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: { siteKey } });
    await db.productionScheduleGrindingPlanningBoardState.deleteMany({ where: { siteKey } });
    await db.productionScheduleDScheduleMinutesKindMembership.deleteMany({ where: { lastSourceRunId: runId } });
    await db.productionScheduleDScheduleMinutesImportRun.deleteMany({ where: { id: runId } });
    await db.csvDashboardRow.deleteMany({ where: { id: { in: [...rows, ...priorRows].map(row => row.id) } } });
    await db.productionScheduleResourceMaster.deleteMany({ where: { resourceName: siteKey } });
    await db.$disconnect();
    process.env.DATABASE_URL = original;
  }, 60000);

  it('決まった手順: 並べ替え→圏外→移動→納期順→復帰→開き直し→完了→着', async () => {
    const t = await terminal();
    const steps = [new Command('並べ替え', [0, 1, 0]), new Command('圏外'), new Command('移動', [3, 0, 2, 0]), new Command('納期順', [2, 3, 1]),
      new Command('復帰'), new Command('開き直し'), new Command('完了', [5]), new Command('着', [7])];
    try {
      for (const step of steps) await step.run({}, t);
      console.log('決まった手順', steps.join(' → '));
      expect(t.accepted.size).toBe(5);
      await t.finish();
      expect(staleInRun).toEqual([]);
    } finally { await t.dispose(); }
  }, 120000);

  it('自動で作る操作の並び', async () => {
    Object.assign(stats, { runs: 0, saves: 0, legacyBulk: 0, refusedEnqueues: 0, reapplied: 0, commands: {} });
    stale.clear();
    const started = performance.now();
    let active: Promise<void> | undefined;
    try {
      await fc.assert(fc.asyncProperty(fc.commands(commandArbitraries, { maxCommands: MAX_COMMANDS, size: 'max' }), commands => active = (async () => {
        stats.runs++;
        const t = await terminal();
        try {
          await fc.asyncModelRun(() => ({ model: {}, real: t }), commands);
          await t.finish();
          for (const shape of staleInRun) stale.set(shape, { count: (stale.get(shape)?.count ?? 0) + 1, example: stale.get(shape)?.example ?? String(commands) });
        } finally { await t.dispose(); }
      })()), { numRuns: RUNS, seed: SEED, interruptAfterTimeLimit: TIME_LIMIT_MS, markInterruptAsFailure: false, endOnFailure: false });
    } finally {
      await active?.catch(() => undefined); // 時間切れで打ち切った1通りも、片付ける前に終わりを待つ
      const elapsed = performance.now() - started;
      console.log(`並び=${stats.runs} ${JSON.stringify(stats.commands)} 保存=${stats.saves} 経過=${Math.round(elapsed / 1000)}秒 `
        + `毎分=${(stats.runs / elapsed * 60000).toFixed(1)}並び 古い形bulk=${stats.legacyBulk} 断られたenqueue=${stats.refusedEnqueues} やり直し=${stats.reapplied} 版の古さの断り=${JSON.stringify([...stale])}`);
    }
    expect([...stale].filter(([shape]) => shape !== KNOWN_STALE), '決まりH[断られない]: 既知の形でない、版の古さの断り').toEqual([]);
  }, 900000);
});
