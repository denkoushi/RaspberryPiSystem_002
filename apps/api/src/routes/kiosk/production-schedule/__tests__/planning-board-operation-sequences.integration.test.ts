/**
 * 製番ボードの操作の組み合わせを、端末の本物の送信待ち(Outbox)と本物の API・DB で流す。
 * これまでの方式(ローカル運用でない通常の端末)は、未送信の並びが開き直しで失われるのが元からの仕様なので対象外。
 */
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { boardHeaders, grindingPlanningBoardLaneKey, planningBoardRankBand, PRODUCTION_SCHEDULE_GRINDING_RESOURCE_CDS } from '@raspi-system/shared-types';
import * as fc from 'fast-check';
import type { AsyncCommand } from 'fast-check';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { resolveLocationScopeContext } from '../../../../lib/location-scope-resolver.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId } from '../../../../services/production-schedule/constants.js';
import { ciWorkerDatabaseUrl } from '../../../../test/ci-worker-database.js';

import { beginSend, closeRefusals, createAdapter, cutConnection, net, nextPage, openDB, refusals, rejected, resetDevice, sent } from './planning-board-operation-sequences.device.js';
import { judgeOrder, type History } from './planning-board-operation-sequences.reverted-completion.js';
import { judgeStale, type Judgement } from './planning-board-operation-sequences.stale.js';

const positive = (value: string | undefined, fallback: number) => Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
const SEED = positive(process.env.PLANNING_BOARD_SEQUENCE_SEED, 20270101);
const RUNS = positive(process.env.PLANNING_BOARD_SEQUENCE_RUNS, 15);
const MAX_COMMANDS = 12;
const TIME_LIMIT_MS = positive(process.env.PLANNING_BOARD_SEQUENCE_TIME_LIMIT_MS, 240_000);
/** これがあると、自動で作る試験の代わりに渡された手順だけを流し直す(scripts/operation_sequences)。 */
const REPLAY: { id: string; steps: Step[] }[] | undefined = process.env.PLANNING_BOARD_SEQUENCE_REPLAY
  ? JSON.parse(process.env.PLANNING_BOARD_SEQUENCE_REPLAY) : undefined;
/** 機械が読む結果を1件1行で出す。vitest が console の出力を隠しても残るように直接書く。 */
const emit = (result: object) => process.stdout.write(`\nOPSEQ_RESULT ${JSON.stringify(result)}\n`);
const describeFailure = (error: unknown) => {
  const message = String(error instanceof Error ? error.message : error);
  const rule = message.match(/決まり[^[\s]*\[[^\]]+\]/)?.[0]
    ?? message.split('\n')[0]!.replace(/[0-9a-f-]{8,}|\d+/g, '#').slice(0, 120);
  return { rule, message: message.slice(0, 600) };
};
/** その通りの失敗にする断り。ランダムと再生で選び方を揃える。 */
const firstUnknown = (judged: Judgement[]) => judged.find(verdict => !verdict.known);
/** 版の古さの断りの失敗。反映の直前の点検は rule を比べるので、ランダムと再生で同じ値にする。 */
const staleFailure = ({ shape, reasons }: Judgement) => ({
  ...describeFailure(`決まりH[断られない]: ${shape} ${reasons.join('、')}`), rule: `決まりH[断られない] ${shape}`,
});
/** 不具合として台帳に載せるのは、決まりの判定とコードの例外だけ。用意の段階(手順が0)や接続切れなどは流せなかった扱い。 */
const isDefect = (error: unknown, steps: unknown[]) => steps.length > 0 && (error instanceof TypeError || error instanceof RangeError
  || error instanceof ReferenceError || String(error instanceof Error ? error.message : error).includes('決まり'));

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
const app = Fastify();
let db: typeof import('../../../../lib/prisma.js').prisma;
let drain: () => Promise<unknown>;
let web: Record<string, any>;

/** 版の古さ(STALE)の断りを判定の結果ごとに数える。最初の1件で止めず、最後に既知でない物があれば不合格にする。 */
const stale = new Map<string, Judgement & { count: number; example: string; steps: Step[] }>();
const stats = { runs: 0, saves: 0, legacyBulk: 0, refusedEnqueues: 0, refusedUndos: 0, reapplied: 0, commands: {} as Record<string, number> };
/** 完了の戻しの既知(reverted-completion.ts)で通した通りの数、そのうち工程の数も違った数、最初の例の操作列。 */
const reverted = { count: 0, progress: 0, example: '' };
const realNow = Date.now.bind(Date);
/** 試験の時計を進めた分。通りをまたいで戻さないので、多く流すと何日も先になる。 */
let clock = 0;
/** サーバーの到着日も試験の時計で決める。本当の日付のままだと、端末の到着日と食い違う。 */
vi.mock('../../../../services/production-schedule/grinding-planning-board/shared.js', async original => {
  const shared = await original<typeof import('../../../../services/production-schedule/grinding-planning-board/shared.js')>();
  return { ...shared, planningBoardArrivalDate: (now = new Date(Date.now())) => shared.planningBoardArrivalDate(now) };
});

const getBoard = () => web.getBoard(query) as Promise<any>;
const itemResource = (item: any) => item.effectiveResourceCd ?? item.originalResourceCd;
const lanes = (board: any) => Object.fromEntries(resources.map(cd => [cd, web.laneBars(cd, board.items, board.testBars ?? [], board.registeredFseibans ?? [], board)
  .map((bar: any) => bar.itemId) as string[]]));
const FIELDS = ['itemRevision', 'version', 'effectiveResourceCd', 'isCompleted', 'effectiveDueDate', 'manualArrivalDate', 'arrived', 'orderPinned'] as const;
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
const byItemId = (board: any) => new Map<string, any>(board.items.map((i: any) => [i.itemId, i]));

class Terminal {
  outbox: any; latest: any;
  accepted = new Set<string>();
  moves = new Set<string>();
  refused: { operationId: string; originalOperationId?: string; reason: unknown }[] = [];
  /** 受け付けた順の、完了と並びの変更。 */
  history: History[] = [];
  /** 実際に実行した操作。落ちた操作まで入る。 */
  executed: Step[] = [];
  intent = { completion: new Map<string, boolean>(), arrival: new Map<string, boolean>(), move: new Map<string, string>(),
    pin: new Map<string, boolean>(), due: new Map<string, string | null>() };
  /** 「↶ 戻す」の履歴。画面の state と同じで、開き直すと消える。 */
  undoable: any[] = [];
  private historyId = 0;
  private running: Promise<void> | null = null;
  private stash: { board: any; saves: number } | null = null;
  /** 待ち操作がある間に届いていた盤面。useProjectedBoard の pendingRead にあたる。 */
  private heldId: string | null = null;

  constructor(first: any) { this.latest = first; this.open(); }

  private open() {
    this.outbox = web.createOutbox('d', { syncClock: true, changed() {}, current: () => true,
      canSend: async () => !net.offline, // 本番は送る前に端末の権限を読み、圏外なら送った印を付けずに止まる
      send: async (op: any, board: any) => {
        beginSend(op, op.operationType !== 'placements' ? op.operationType : op.payload.restore ? '戻す' : this.moves.has(op.originalOperationId ?? op.operationId) ? '移動' : '並べ替え',
          (await this.outbox.read()).operations);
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
  async write(view: { base: any; board: any }, act: (writes: any, enqueue: (write: any) => boolean) => unknown, record: (ids: string[]) => void = () => {}) {
    let queued: Promise<unknown> | undefined;
    let failed: unknown;
    const outbox = { enqueue: (input: any) => (queued = this.outbox.enqueue(input)) };
    const enqueueWrite = (write: any) => web.enqueueLocal({ outbox, base: this.confirmed(view.base), local: write.localRequest, dueSource: 'excel',
      laneResources: write.laneResources, laneBaseline: write.laneBaseline ?? view.board.laneRevisions, laneKey: grindingPlanningBoardLaneKey,
      itemIds: write.itemIds, staleError: () => new Error('決まり[積める]: stale lane'), isCurrent: () => true,
      onSaved: () => write.onSaved?.({}, new Map()), onFailed: write.onFailed, onError: (error: unknown) => { failed = error; } });
    const writes = web.placementWrites(enqueueWrite, { current: view.board.items }, view.board.registeredFseibans ?? [], view.board.testBars ?? [],
      true, ['placements'], query, view.board);
    const result = act(writes, enqueueWrite);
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

  /** 保存を受け付けた時に、画面が覚える「戻す」の1件を足す。 */
  remember(entry: { orders: any[]; moveKey?: string; restoreResources?: any[] }) {
    this.undoable = web.appendHistory(this.undoable, { id: ++this.historyId, scope: 'opseq', ...entry });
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
    nextPage();
    await this.release(false);
    await this.running;
    this.running = null;
    await this.outbox.close(); this.open();
    this.undoable = [];
    await this.outbox.read();
    expect(await this.pendingView(), '決まり[開き直し]: 待ち操作と投影後の並びが開き直しで変わった').toEqual(before);
    if (!net.offline) { await this.reload(); await this.sync(); }
  }

  /** 受け付けたのに、どこにも残っていない操作。 */
  private async lost() {
    const data = await this.outbox.read();
    const known = new Set<string>(sent.keys());
    for (const list of [data.operations, data.decisions ?? [], this.refused]) {
      for (const op of list as any[]) { known.add(op.operationId); if (op.originalOperationId) known.add(op.originalOperationId); }
    }
    return [...this.accepted].filter(id => !known.has(id));
  }

  async checkNothingLost() {
    expect(await this.lost(), '決まりA[消えない]: 受け付けた操作がどこにも無い').toEqual([]);
  }

  /** 戻り値は、決まりFを完了の戻しの既知として通した時の判定。 */
  async finish() {
    const shownBoard = (await this.shown()).board, before = lanes(shownBoard);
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
    const droppedOperations: any[] = [
      ...(data.decisions ?? []).filter((d: any) => d.action === 'cancel' || d.action === 'unconfirmed'),
      ...this.refused,
      ...data.operations.filter((op: any) => op.state === 'failed')
    ];
    const dropped = droppedOperations.map((d: any) => ({ type: d.operationType, action: d.action, state: d.state, reason: d.reason ?? d.error }));
    expect(dropped, '決まりB[取り下げが無い]: 端末は1台なのに取り下げ・拒否・失敗がある').toEqual([]);
    expect(data.operations.map((op: any) => [op.operationType, op.state, op.error]), '決まりC[送り切れる]: 待ちが残った').toEqual([]);

    stats.reapplied += (data.decisions ?? []).filter((d: any) => d.action === 'reapply').length;
    const settled = (await this.shown()).board, mine = fingerprint(settled), server = await getBoard(), truth = fingerprint(server);
    expect(differences(mine, truth), '決まりD[端末とサーバーが一致]: 最後').toEqual([]);

    const byId = new Map<string, any>(server.items.map((i: any) => [i.itemId, i]));
    const want: unknown[] = [], got: unknown[] = [];
    for (const [id, value] of this.intent.completion) { want.push([short(byId.get(id)), '完了', value]); got.push([short(byId.get(id)), '完了', byId.get(id).isCompleted]); }
    for (const [id, value] of this.intent.arrival) { want.push([short(byId.get(id)), '着', value]); got.push([short(byId.get(id)), '着', byId.get(id).manualArrivalDate != null]); }
    for (const [id, value] of this.intent.move) { want.push([short(byId.get(id)), '機械', value]); got.push([short(byId.get(id)), '機械', itemResource(byId.get(id))]); }
    for (const [id, value] of this.intent.pin) { want.push([short(byId.get(id)), '固定', value]); got.push([short(byId.get(id)), '固定', !!byId.get(id).orderPinned]); }
    for (const [id, value] of this.intent.due) { want.push([short(byId.get(id)), '日付', value]); got.push([short(byId.get(id)), '日付', byId.get(id).effectiveDueDate ?? null]); }
    expect(got, '決まりE[最後の意図が残る]').toEqual(want);
    const named = (order: Record<string, string[]>) => Object.fromEntries(Object.entries(order).map(([cd, list]) => [cd, list.map(id => short(byId.get(id)))]));
    const order = resources.every(cd => String(before[cd]) === String(truth.lanes[cd])) ? undefined : judgeOrder({ history: this.history,
      before: { lanes: before, items: Object.fromEntries(byItemId(shownBoard)) }, after: { lanes: truth.lanes, items: Object.fromEntries(byId) },
      missing: [...await this.lost(), ...[...droppedOperations, ...data.operations].map((op: any) => op.operationId)] });
    if (!order?.known) {
      expect(named(truth.lanes), `決まりF[見えていた並びが残る] ${order ? '既知にしない理由: ' + order.reasons.join('、') : ''}`).toEqual(named(before));
    } else {
      const progress = (board: any) => Object.fromEntries(board.items.map((i: any) => [i.itemId, i.progress]));
      expect(progress(settled), '決まりD[端末とサーバーが一致]: 読み直した後の工程の数').toEqual(progress(server));
    }

    const saves = [...sent.values()];
    // 最初・中ほど・最後に加えて、保存先(固定・一括変更など)ごとの最後も送り直す。
    const lastByUrl = new Map(saves.map(request => [request.url, request])).values();
    for (const request of new Set([saves[0], saves[saves.length >> 1], saves[saves.length - 1], ...lastByUrl])) {
      if (!request) continue; // 保存が1件も無い並び
      const res = await app.inject({ method: request.method as 'PUT', url: request.url, headers: request.headers, payload: request.body as Buffer });
      expect(res.statusCode, `決まりG[2回送っても1回分]: ${request.url} ${res.body.slice(0, 300)}`).toBeLessThan(300);
    }
    expect(fingerprint(await getBoard()), '決まりG[2回送っても1回分]: 盤面が変わった').toEqual(truth);
    return order?.known ? order : undefined;
  }

  async dispose() {
    net.offline = net.loseNext = net.holdNext = false;
    nextPage();
    await this.release(false);
    await this.running?.catch(() => undefined); await this.outbox.close();
  }
}

/* ---- 操作 ---- */
type Kind = '並べ替え' | '移動' | '納期順' | '完了' | '着' | '戻す' | '固定' | '一括変更' | '圏外' | '復帰' | '応答を失う' | '応答を止める' | '放す' | '読み直し' | '遅い読み直し' | '遅い盤面が届く' | '開き直し' | '保存の接続が切れる' | '時刻';
type Step = [Kind, number[]];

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
    const remember = () => t.remember({ orders: [before] });
    const placed = writes.drop(item, order, before, remember, () => {});
    if (placed !== undefined) return placed;
    return writes.place({ ...bulkWrite(board, cd, order.itemIds, order.movedIds), onSaved: remember });
  }, () => { t.history.push({ kind: '並び', resourceCd: cd }); if (order.pin) t.intent.pin.set(order.pin.itemId, order.pin.pinned); });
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
  const moveKey = randomUUID();
  const result = await t.write(view, writes => writes.place({ localRequest: { operationType: 'resource-move', moveKey, payload: {
    scheduleSource: 'both', sourceRevision: board.sourceRevision, move: { ...request, expectedMountedResourceCd: item.mountedResourceCd ?? null },
    items: members.map((i: any) => ({ ...pin(i), ...web.pinChange(order, i.itemId) })) } },
  label: '資源CD', laneResources: [from, to], itemIds: order.itemIds, seibans: [...new Set(members.map((i: any) => i.fseiban))], order: true,
  apply: (display: unknown) => display, onSaved: () => t.remember({ moveKey, orders: before, restoreResources: [web.resourceRestore(item, from)] }) }, before[0]),
  ids => { t.history.push({ kind: '並び', resourceCd: to }); t.intent.move.set(item.itemId, to); if (order.pin) t.intent.pin.set(order.pin.itemId, order.pin.pinned); for (const id of ids) t.moves.add(id); });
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
  const result = await t.write(view, writes => writes.place({ ...bulkWrite(board, cd, merged), onSaved: () => t.remember({ orders: [{ resourceCd: cd, itemIds: ids }] }) }),
    () => t.history.push({ kind: '並び', resourceCd: cd }));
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
    expectedCompleted: item.isCompleted, intent: complete ? 'complete' : 'incomplete' } }, [item.itemId], () => {
      t.history.push({ kind: '完了', itemId: item.itemId, resourceCd: itemResource(item), value: complete });
      t.intent.completion.set(item.itemId, complete);
    });
  return `${short(item)} 完了=${complete} ${ok ? 'ok' : '断り'}`;
}

/** 「↶ 戻す」。usePlanningBoardPageGantt の restoreResourceOrder を、試験の操作が作る履歴の分だけ写している。 */
async function undo(t: Terminal) {
  const previous = t.undoable.at(-1);
  if (!previous) return '';
  const view = await t.shown(), board = view.board, items = byItemId(board);
  const forget = () => { t.undoable = t.undoable.filter(entry => entry.id !== previous.id); };
  const refused = () => { stats.refusedUndos++; return '戻せない'; };
  const op = previous.orders[0].undoPlacement;
  let placed: unknown;
  const result = await t.write(view, writes => { placed = writes.undo(previous.orders[0], forget, () => {}, () => false); return placed; }, () => {
    for (const group of op.payload.placements) {
      t.history.push({ kind: '並び', resourceCd: group.resourceCd });
      for (const ref of group.items) {
        if (ref.orderPinned !== undefined) t.intent.pin.set(ref.itemId, ref.orderPinned);
        if (t.intent.move.has(ref.itemId) || itemResource(items.get(ref.itemId)) !== group.resourceCd) t.intent.move.set(ref.itemId, group.resourceCd);
      }
    }
  });
  if (placed !== undefined) return placed === true ? `配置 ${result}` : refused();
  // ここから画面の古い戻し方。完了した棒などがあって、配置の保存では戻せない時に通る。
  if (previous.restoreResources) {
    if (previous.restoreResources.some((restore: any) => !items.get(restore.itemId) || items.get(restore.itemId).isCompleted)) return refused();
    throw new Error('試験が写していない戻し方に入った(資源CDを古い形で戻す)');
  }
  const snapshot = previous.orders[0], cd = snapshot.resourceCd;
  const order = web.undoOrder({ resourceCd: cd, ids: snapshot.itemIds, items: board.items, previous, arrivalFilterEnabled: false, alternate: undefined,
    positionLater: false, laneBars: (source: any[]) => web.laneBars(cd, source, board.testBars ?? [], board.registeredFseibans ?? [], board) });
  if (order.itemIds.some((id: string) => !items.get(id) || items.get(id).isCompleted || itemResource(items.get(id)) !== cd)) return refused();
  const bulk = await t.write(view, (_, enqueue) => enqueue({ ...bulkWrite(board, cd, order.itemIds), label: '順番を戻す', onSaved: forget }),
    () => t.history.push({ kind: '並び', resourceCd: cd }));
  return `${cd}の順番 ${bulk}`;
}

/** 「固定」の付け外し(usePlanningBoardPageGantt の enqueuePin の形)。 */
async function togglePin(t: Terminal, a: number) {
  const view = await t.shown();
  const item: any = at(openItems(view.board), a);
  if (!item) return '';
  const pinned = !item.orderPinned;
  const result = await t.write(view, (_, enqueue) => enqueue({ localRequest: { operationType: 'pins', payload: { sourceRevision: view.board.sourceRevision, pinned, items: [pin(item)] } },
    affectsLoad: false, label: pinned ? '固定' : '固定の解除', itemIds: [item.itemId], seibans: [item.fseiban] }), () => t.intent.pin.set(item.itemId, pinned));
  return `${short(item)} 固定=${pinned} ${result}`;
}

const DUE_DATES = ['2027-02-01', '2027-02-15', '2027-03-01'];

/** 「一括変更」。画面の applyEditor と enqueueOverrides の形を写している(ダイアログは開いてすぐ「適用」)。 */
async function bulkEdit(t: Terminal, a: number, count: number, choice: number, mode: number) {
  const view = await t.shown(), board = view.board, open = openItems(board);
  const originals: any[] = [...new Set(Array.from({ length: 1 + count % 3 }, (_, i) => at<any>(open, a + i)).filter(Boolean))];
  const resourceCd = at([undefined, null, ...resources], choice);
  const due = at([undefined, { kind: 'date', date: at(DUE_DATES, a)! }, { kind: 'offsetDays', days: 1 + a % 5 }, { kind: 'restore' }], mode);
  if (!originals.length || (resourceCd === undefined && !due)) return '';
  // 画面の canMoveResource(ページ内の関数で取り込めない)と同じ判定。移せない行が混じる変更は画面が送らない。
  const movable = (item: any) => {
    const from = web.planningBoardItemCategory(board.resourceCategories, item);
    const to = board.resourceCategories?.[resourceCd ?? item.originalResourceCd ?? ''];
    return !item.standardHoursMissing && (from && to ? from === to : true);
  };
  if (resourceCd !== undefined && !originals.every(movable)) return '';
  const requests = originals.map(item => ({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version,
    ...(resourceCd !== undefined ? { resourceCd } : {}), ...(due ? { due } : {}) }));
  const items = requests.map((request, i) => web.withExpectedMount(request, originals[i], true));
  const patches = new Map(requests.map(request => [request.itemId, request]));
  const applied: any[] = originals.map(item => web.applyOverride(item, patches.get(item.itemId)));
  const result = await t.write(view, (_, enqueue) => enqueue({ localRequest: { operationType: 'overrides', payload: { sourceRevision: board.sourceRevision, items } },
    label: `${items.length}件の変更`, itemIds: originals.map(i => i.itemId), seibans: [...new Set(originals.map(i => i.fseiban))],
    laneResources: web.overrideResources(originals, patches) }), () => {
    for (const item of applied) {
      if (resourceCd !== undefined) t.intent.move.set(item.itemId, itemResource(item));
      if (due) t.intent.due.set(item.itemId, item.effectiveDueDate ?? null);
    }
  });
  return `${originals.map(short).join('/')} 資源CD=${resourceCd === undefined ? '変更なし' : resourceCd ?? '元に戻す'} 日付=${due?.kind ?? '変更なし'} ${result}`;
}

class Command implements AsyncCommand<object, Terminal> {
  private detail = '';
  constructor(readonly kind: Kind, readonly n: readonly number[] = []) {}
  check() { return true; }
  async run(_: object, t: Terminal) {
    t.executed.push([this.kind, [...this.n]]);
    const [a = 0, b = 0, c = 0, d = 0] = this.n;
    let done = true;
    const named = async (work: Promise<string>) => { this.detail = await work; done = !!this.detail; };
    switch (this.kind) {
      case '並べ替え': await named(reorder(t, a, b, !!(c % 2))); break;
      case '移動': await named(move(t, a, b, c, !!(d % 2))); break;
      case '納期順': await named(dueOrder(t, a, b, c)); break;
      case '完了': await named(toggle(t, a, false)); break; case '着': await named(toggle(t, a, true)); break;
      case '戻す': await named(undo(t)); break; case '固定': await named(togglePin(t, a)); break;
      case '一括変更': await named(bulkEdit(t, a, b, c, d)); break;
      case '圏外': net.offline = true; break; case '復帰': net.offline = false; await t.sync(); break;
      case '応答を失う': net.loseNext = true; break; case '応答を止める': net.holdNext = !net.held; break;
      case '放す': done = !!net.held; await t.release(); await t.sync(); break;
      case '読み直し': await t.reload(); break; case '遅い読み直し': await t.fetchLate(); break;
      case '遅い盤面が届く': done = await t.deliver(); break;
      case '開き直し': await t.reopen(); break;
      case '保存の接続が切れる': cutConnection(); break;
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
  command('戻す'), command('戻す'), command('固定', n), command('一括変更', n, n, n, n),
  command('圏外'), command('復帰'), command('応答を失う'), command('応答を止める'), command('放す'),
  command('読み直し'), command('遅い読み直し'), command('遅い盤面が届く'), command('開き直し'), command('保存の接続が切れる'), command('時刻', fc.integer({ min: 1, max: 300 }))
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
  resetDevice();
}

async function terminal() {
  // 1通りの途中で日付(日本時間)が変わらないように、18時を過ぎていたら翌日の0時へ進める。1通りで進む時計は6時間に満たない。
  const day = 86_400_000, time = (Date.now() + 9 * 3_600_000) % day;
  if (time >= 18 * 3_600_000) clock += day - time;
  await reset();
  const board = await getBoard();
  const state = fingerprint(board);
  // 版は保存の作り直しで変わるので、種データかどうかは版を除いて見る。
  const plain = { lanes: state.lanes, items: Object.values(state.items).map((i: any) => [i.effectiveResourceCd, i.isCompleted, i.manualArrivalDate, i.effectiveDueDate, !!i.orderPinned]) };
  seeded ??= plain as never;
  expect(board.items).toHaveLength(rows.length);
  expect(board.items.filter((i: any) => !i.isFirstProcess)).toHaveLength(priorRows.length);
  expect(plain, '決まり[種データ]: 戻した直後の盤面が種データと違う').toEqual(seeded);
  return new Terminal(board);
}

/** 端末の用意・操作・最後の確かめ・版の古さの断りの判定・後片付け。自動で作る試験と再生で共用する。 */
async function play(act: (t: Terminal) => Promise<unknown>) {
  const t = await terminal();
  try {
    await act(t);
    const known = await t.finish();
    return { known, judged: closeRefusals(t.refused, (await t.outbox.read()).decisions ?? []).map(judgeStale) };
  } finally { await t.dispose(); }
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
    const [box, sender, hook, writes, placements, band, pageModel, sort, merge, projection, undoOrder, http, client] = await Promise.all([
      'offline/planningBoardOutbox.ts', 'offline/planningBoardOutboxSender.ts', 'offline/usePlanningBoardOutbox.ts', 'planningBoardPlacementWrites.ts',
      'planningBoardPlacements.ts', 'planningBoardReorderBand.ts', 'planningBoardPageModel.ts', 'sortGrindingPlanningBoardItems.ts',
      'mergeVisibleResourceOrder.ts', 'offline/planningBoardProjection.ts', 'planningBoardUndoOrder.ts', '../../../api/http.ts',
      '../../../api/domains/production-schedule/grinding-planning-board.ts'].map(path => import(gp + path)));
    web = { createOutbox: box.createPlanningBoardOutbox, PreconditionError: box.PlanningBoardOutboxPreconditionError, send: sender.sendPlanningBoardOperation,
      enqueueLocal: hook.enqueueLocalPlanningBoardWrite, placementWrites: writes.placementWrites, pinChange: writes.pinChange,
      droppedOrder: placements.droppedOrder, sameBand: band.samePlanningBoardReorderBand, applyOverride: pageModel.applyOptimisticOverride,
      withExpectedMount: pageModel.withExpectedMount, appendHistory: pageModel.appendResourceOrderHistory, resourceRestore: pageModel.resourceRestore,
      overrideResources: pageModel.planningBoardOverrideResources, planningBoardItemCategory: pageModel.planningBoardItemCategory, undoOrder: undoOrder.planningBoardUndoOrder, laneBars: sort.planningBoardLaneBars, mergeOrder: merge.mergeVisibleResourceOrder,
      projectDisplay: projection.projectDisplay, scopeKey: projection.scopeKey, api: http.api, getBoard: client.getKioskGrindingPlanningBoardSnapshot };
    web.api.defaults.adapter = createAdapter(app, web, stats);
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

  it.skipIf(REPLAY)('決まった手順: 並べ替え→圏外→移動→納期順→復帰→開き直し→完了→着', async () => {
    const t = await terminal();
    const steps = [new Command('並べ替え', [0, 1, 0]), new Command('圏外'), new Command('移動', [3, 0, 2, 0]), new Command('納期順', [2, 3, 1]),
      new Command('復帰'), new Command('開き直し'), new Command('完了', [5]), new Command('着', [7])];
    try {
      for (const step of steps) await step.run({}, t);
      console.log('決まった手順', steps.join(' → '));
      expect(t.accepted.size).toBe(5);
      expect(await t.finish(), '決まった手順では既知を許さない').toBeUndefined();
      expect(refusals).toEqual([]);
    } finally { await t.dispose(); }
  }, 120000);

  it.skipIf(REPLAY)('決まった手順: 戻す・固定・一括変更', async () => {
    const t = await terminal();
    const steps = [new Command('並べ替え', [0, 1, 0]), new Command('戻す'), new Command('移動', [3, 0, 2, 0]), new Command('戻す'),
      new Command('納期順', [2, 3, 1]), new Command('圏外'), new Command('戻す'), new Command('固定', [4]), new Command('一括変更', [6, 2, 3, 1]),
      new Command('開き直し'), new Command('復帰'), new Command('固定', [4])];
    try {
      for (const step of steps) await step.run({}, t);
      console.log('決まった手順', steps.join(' → '));
      expect(t.accepted.size).toBe(9);
      expect(await t.finish(), '決まった手順では既知を許さない').toBeUndefined();
      expect(refusals).toEqual([]);
    } finally { await t.dispose(); }
  }, 120000);

  it.skipIf(REPLAY)('決まった手順: 応答を失った固定の間の並べ替え(OPS-4)', async () => {
    const steps = [new Command('応答を失う'), new Command('固定', [0]), new Command('応答を失う'), new Command('並べ替え', [96, 47, 98]), new Command('固定', [56])];
    const { known, judged } = await play(async t => {
      for (const step of steps) await step.run({}, t);
      expect(t.accepted.size).toBe(3);
    });
    expect(known, '決まった手順では既知を許さない').toBeUndefined();
    expect(judged).toEqual([]);
  }, 120000);

  it.skipIf(REPLAY)('自動で作る操作の並び', async () => {
    Object.assign(stats, { runs: 0, saves: 0, legacyBulk: 0, refusedEnqueues: 0, refusedUndos: 0, reapplied: 0, commands: {} });
    stale.clear();
    Object.assign(reverted, { count: 0, progress: 0, example: '' });
    const started = performance.now();
    let active: Promise<void> | undefined;
    /** 最後に決まりで落ちた通り。fast-check は手順を縮めながら失敗を重ねるので、最後の物が最短。 */
    let last: { error: unknown; steps: Step[] } | undefined;
    /** 決まり以外のエラー。last を上書きしない。 */
    let other: { error: unknown } | undefined;
    /** 版の古さの断りで落ちた通り。再生と同じく1通りの最初の断りを採り、同じ形の中で手順が最短の物。 */
    let refused: { verdict: Judgement; steps: Step[] } | undefined;
    let thrown = false;
    try {
      await fc.assert(fc.asyncProperty(fc.commands(commandArbitraries, { maxCommands: MAX_COMMANDS, size: 'max' }), commands => active = (async () => {
        stats.runs++;
        let steps: Step[] = [];
        try {
          const { known, judged } = await play(t => {
            steps = t.executed;
            return fc.asyncModelRun(() => ({ model: {}, real: t }), commands);
          });
          if (known) {
            reverted.count++;
            if (known.progressItemIds.length) reverted.progress++;
            reverted.example ||= String(commands);
          }
          const first = firstUnknown(judged);
          if (first && (!refused || (first.shape === refused.verdict.shape && steps.length < refused.steps.length))) {
            refused = { verdict: first, steps: [...steps] };
          }
          for (const verdict of judged) {
            const key = JSON.stringify(verdict), row = stale.get(key);
            stale.set(key, { ...verdict, count: (row?.count ?? 0) + 1, example: row?.example ?? String(commands),
              steps: row && row.steps.length <= steps.length ? row.steps : [...steps] });
          }
        } catch (error) {
          if (isDefect(error, steps)) last = { error, steps: [...steps] };
          else other ??= { error };
          throw error;
        }
      })()), { numRuns: RUNS, seed: SEED, interruptAfterTimeLimit: TIME_LIMIT_MS, markInterruptAsFailure: false, endOnFailure: false });
    } catch (error) {
      thrown = true;
      if (!last) other ??= { error };
      throw error;
    } finally {
      await active?.catch(() => undefined); // 時間切れで打ち切った1通りも、片付ける前に終わりを待つ
      const elapsed = performance.now() - started;
      console.log(`並び=${stats.runs} ${JSON.stringify(stats.commands)} 保存=${stats.saves} 経過=${Math.round(elapsed / 1000)}秒 `
        + `毎分=${(stats.runs / elapsed * 60000).toFixed(1)}並び 古い形bulk=${stats.legacyBulk} 断られたenqueue=${stats.refusedEnqueues} 戻せなかった戻す=${stats.refusedUndos} やり直し=${stats.reapplied} 版の古さの断り=${JSON.stringify([...stale.values()])} `
        + `既知として通した断り: ${(['応答を失った先の操作', '応答を失った先の操作(列の版)', '追い越し'] as const)
          .map(kind => `${kind}=${[...stale.values()].filter(row => row.known === kind).reduce((sum, row) => sum + row.count, 0)}`).join(' ')}`);
      console.log(`既知として通した並びのずれ: 完了の戻し=${reverted.count}(うち工程の数も違った=${reverted.progress})${reverted.example ? ' 例: ' + reverted.example : ''}`);
      const unknown = [...stale.values()].filter(row => !row.known);
      emit({ type: 'random', seed: SEED, runs: stats.runs, saves: stats.saves, commands: stats.commands, reverted: reverted.count,
        stale: unknown.reduce((sum, row) => sum + row.count, 0), interrupted: elapsed >= TIME_LIMIT_MS,
        // 打ち切った1通りの違反は fast-check が投げないので、thrown には頼らない。
        failure: last ? { ...describeFailure(last.error), steps: last.steps }
          : refused ? { ...staleFailure(refused.verdict), steps: refused.steps } : null,
        error: other ? describeFailure(other.error).message : null });
    }
    if (!thrown && last) throw last.error;
    expect([...stale.values()].filter(row => !row.known), '決まりH[断られない]: 原因が既知の条件に合わない、版の古さの断り').toEqual([]);
  }, 900000);

  it.skipIf(!REPLAY)('渡された手順の再生', async () => {
    const failed: string[] = [];
    for (const { id, steps } of REPLAY ?? []) {
      let ran: Step[] = [];
      try {
        const { judged } = await play(async t => { ran = t.executed; for (const [kind, values] of steps) await new Command(kind, values).run({}, t); });
        const unknown = firstUnknown(judged);
        if (unknown) failed.push(id);
        emit(unknown ? { type: 'replay', id, ok: false, ...staleFailure(unknown) } : { type: 'replay', id, ok: true });
      } catch (error) {
        failed.push(id);
        emit(isDefect(error, ran) ? { type: 'replay', id, ok: false, ...describeFailure(error) }
          : { type: 'replay', id, error: describeFailure(error).message });
      }
    }
    expect(failed, '再生で落ちた手順').toEqual([]);
  }, 900000);
});
