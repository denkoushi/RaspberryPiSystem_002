/**
 * 在庫（Raspberry Pi在庫）の払出・補充・取消・数の修正・準備の操作を、本物の API と DB で、
 * キオスク2台と管理画面1台から組み合わせて流す。画面は、覚える内容（一覧の写し、選んだ区画、直前の取引、
 * 端末内の未送信）と送る内容を写した模型（React なので動かさない）。
 * - キオスク /kiosk/inventory: タグの読み取り（品物・数量・補充）、一覧から選ぶ、数を押す、取消、未送信の送り直し
 * - キオスク /kiosk/inventory/settings: 補充、発注点、発注済み、移す、タグ交換、引き出しを追加（区画登録）、
 *   品物の削除、数量・補充タグの登録と削除、引き出しの追加と削除
 * - 管理画面 /admin/tools/raspi-inventory: 数の修正、履歴の直前取消、移動、タグ交換、区画登録、削除、タグ登録
 *
 * 画面と違う送り方:
 * - 設定画面は4桁の操作パスワードで送るが、ここでは端末キー＋管理者のログインで送る
 *   （共有のパスワード設定の行を書き換えないため。サーバーが記録する端末と、他端末の分を扱える権限は同じ）。
 *   パスワードの照合と試行回数の制限は確かめていない。
 * - 管理画面は UID を手入力できるので、どの UID もそのまま送る。
 *
 * まだ確かめていない範囲: 加工機の選択（加工機タグ、部署ごとの必須、並び順）、工場の切り替えと別工場の区画、
 * 番号で開く、メール取込の候補（登録・対象外・写真）、写真の回転・並べ替え・削除、単位・単価・品名・工具情報、
 * 棚の追加と削除・エリア名の変更、集計画面、同時に届く要求（順番に1件ずつ流す）、未送信の上限・
 * 20回や24時間での打ち切り、読み取り直後の確認（画面の写しから選んだ場合の再確認）、30秒の自動戻し。
 */
import { randomUUID } from 'node:crypto';

import type { InventoryNfcTagKind, InventoryTransactionAction } from '@prisma/client';
import Fastify, { type FastifyInstance } from 'fastify';
import * as fc from 'fast-check';
import type { AsyncCommand } from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DEFAULT_INVENTORY_PLANT } from '../../services/item-inventory/item-inventory.helpers.js';
import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

const positive = (value: string | undefined, fallback: number) =>
  Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
const SEED = positive(process.env.ITEM_INVENTORY_SEQUENCE_SEED, 20270101);
const RUNS = positive(process.env.ITEM_INVENTORY_SEQUENCE_RUNS, 100);
const MAX_COMMANDS = 30;
const TIME_LIMIT_MS = positive(process.env.ITEM_INVENTORY_SEQUENCE_TIME_LIMIT_MS, 240_000);
type Step = [kind: Kind, values: number[]];
const REPLAY: { id: string; steps: Step[] }[] | undefined = process.env.ITEM_INVENTORY_SEQUENCE_REPLAY
  ? JSON.parse(process.env.ITEM_INVENTORY_SEQUENCE_REPLAY) : undefined;

// 同じ DB で並行して流すので、自分の行だけを作り、自分の行だけを消す。
const PREFIX = `INV${process.pid.toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
/** 通信。応答を失うのは「要求が届かない」か「返事が届かない」のどちらか。 */
const DELIVERY = ['ok', 'ok', 'ok', 'lost-request', 'lost-reply'] as const;
type Delivery = typeof DELIVERY[number];
/** 読み取るタグ。0,1=最初の品物タグ、2,3=数量タグ(1個,3個)、4=補充タグ、5,6=未登録。 */
const TAG_COUNT = 7;
const ADMIN = 2;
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

let db: typeof import('../../lib/prisma.js')['prisma'];
let app: FastifyInstance;
let adminToken = '';
let adminUserId = '';
const devices: { id: string; apiKey: string }[] = [];
const stats = { runs: 0, saves: 0, commands: {} as Record<string, number>, refused: {} as Record<string, number> };

// ---- あるべき姿 ----
type Txn = {
  id?: string; createdAt?: string; action: InventoryTransactionAction; item: number; comp: string | null;
  delta: number; before: number; after: number; client: number; reversalOf: Txn | null;
};
type Comp = { id: string; item: number; drawer: string; stock: number; point: number | null; ordered: boolean; last: Txn | null };
type Tag = { id?: string; kind: InventoryNfcTagKind; quantity: number | null; comp: string | null };
type World = {
  items: { id: string; deleted: boolean }[];
  shelfId: string;
  drawers: { id: string; no: number }[];
  comps: Comp[];
  tags: Map<string, Tag>;
  txns: Txn[];
  keys: Map<string, Txn>;
};
type Req =
  | { op: 'nfc'; itemUid: string; expected: string; quantityUid: string; restockUid?: string; restock: boolean; key: string }
  | { op: 'touch'; comp: string; quantity: number; expectedBefore: number; key: string }
  | { op: 'cancel'; txn: Txn }
  | { op: 'restock'; comp: string; quantity: number; key: string }
  | { op: 'point'; comp: string; point: number | null }
  | { op: 'ordered'; comp: string; ordered: boolean }
  | { op: 'correction'; comp: string; desired: number; expectedBefore: number }
  | { op: 'move'; comp: string; drawer: string }
  | { op: 'replaceTag'; comp: string; uid: string }
  | { op: 'bind'; item: number; drawer: string; uid: string; quantity: number }
  | { op: 'deleteItem'; item: number }
  | { op: 'quantityTag'; uid: string; quantity: number }
  | { op: 'restockTag'; uid: string }
  | { op: 'deleteTag'; tag: string }
  | { op: 'createDrawer'; no: number }
  | { op: 'deleteDrawer'; drawer: string };
type Expected = { status: number; message?: string; replayed?: boolean; txn?: Txn; apply?: () => Txn | void };

/** 端末が一覧で見ている内容。開き直すか、自分の操作が通るまで古いまま。 */
type Shown = { id: string; item: number; drawer: string; stock: number; point: number | null; ordered: boolean; tagUid: string };
type View = { comps: Shown[]; items: number[]; drawers: { id: string; no: number; empty: boolean }[]; tags: { id: string; kind: string }[]; history: Txn[] };
type Terminal = {
  view: View; selected: Shown | null; restockMode: boolean; restockTagUid: string | null; last: Txn | null; queue: Req[];
  restockKeys: Map<string, { quantity: number; key: string }>;
};

class Terminals {
  readonly executed: Step[] = [];
  outcomes = '';
  readonly statusLog: number[] = [];
  private readonly terminals: Terminal[] = [0, 1, 2].map(() => ({
    view: { comps: [], items: [], drawers: [], tags: [], history: [] },
    selected: null, restockMode: false, restockTagUid: null, last: null, queue: [], restockKeys: new Map()
  }));
  private scans = 0;
  private accepted = false;

  constructor(private readonly world: World, private readonly uids: string[]) {}

  async open() {
    for (const dev of [0, 1, ADMIN]) await this.refresh(dev);
  }

  /** サーバーが返すべき内容。判定はここだけに持つ。 */
  private expectation(dev: number, req: Req): Expected {
    const w = this.world;
    const refuse = (status: number, message: string) => ({ status, message });
    const comp = (id: string) => w.comps.find((c) => c.id === id);
    const tagOf = (id: string) => [...w.tags].find(([, t]) => t.comp === id)?.[0];
    const txn = (action: InventoryTransactionAction, c: { id: string; item: number }, before: number, after: number, reversalOf: Txn | null = null): Txn => {
      const made: Txn = { action, item: c.item, comp: c.id, delta: after - before, before, after, client: dev, reversalOf };
      w.txns.push(made);
      return made;
    };
    const settle = (c: Comp) => { if (c.point === null || c.stock > c.point) c.ordered = false; };
    const move = (c: Comp, quantity: number, restock: boolean, key: string): Expected => {
      const after = c.stock + (restock ? quantity : -quantity);
      if (after < 0) return refuse(409, '在庫が不足しています');
      return { status: 200, replayed: false, apply: () => {
        const made = txn(restock ? 'RESTOCK' : 'ISSUE', c, c.stock, after);
        c.stock = after;
        if (!restock) c.last = made;
        settle(c);
        w.keys.set(`${dev}:${key}`, made);
        return made;
      } };
    };
    const replay = (key: string): Expected | undefined => {
      const prior = w.keys.get(`${dev}:${key}`);
      return prior && { status: 200, replayed: true, txn: prior };
    };

    switch (req.op) {
      case 'nfc': {
        const known = replay(req.key);
        if (known) return known;
        const itemTag = w.tags.get(req.itemUid);
        if (!itemTag || itemTag.kind !== 'ITEM' || !itemTag.comp) return refuse(400, 'アイテムNFCタグを読み取ってください');
        if (req.restock && w.tags.get(req.restockUid!)?.kind !== 'RESTOCK') return refuse(400, '補充NFCタグが不正です');
        const quantity = w.tags.get(req.quantityUid);
        if (quantity?.kind !== 'QUANTITY') return refuse(400, '数量NFCタグを読み取ってください');
        if (itemTag.comp !== req.expected) return refuse(409, 'タグの登録が変わりました');
        return move(comp(itemTag.comp)!, quantity.quantity!, req.restock, req.key);
      }
      case 'touch': {
        const known = replay(req.key);
        if (known) return known;
        const c = comp(req.comp);
        if (!c) return refuse(404, '在庫区画が見つかりません');
        if (c.stock !== req.expectedBefore) return refuse(409, '在庫が変わりました。もう一度数えてください');
        return move(c, req.quantity, false, req.key);
      }
      case 'restock': {
        const known = replay(req.key);
        if (known) return known;
        const c = comp(req.comp);
        return c ? move(c, req.quantity, true, req.key) : refuse(404, '在庫区画が見つかりません');
      }
      case 'cancel': {
        const original = req.txn;
        if (!original.comp) return refuse(404, '取引履歴が見つかりません');
        // キオスクの端末キーだけの取消は、自分の端末の取引に限る。管理画面は誰の分でも取り消せる。
        if (dev !== ADMIN && original.client !== dev) return refuse(409, 'この端末の直前の取引だけ取消できます');
        const c = comp(original.comp)!;
        if (c.stock !== original.after) return refuse(409, '在庫が更新されています。画面を再読み込みしてください');
        const latest = w.txns.filter((t) => t.comp === c.id).at(-1);
        if (latest !== original || w.txns.some((t) => t.reversalOf === original)) return refuse(409, '直前の取引だけ取消できます');
        const after = c.stock - original.delta;
        if (after < 0) return refuse(409, '取消後の在庫が不正になります');
        return { status: 200, apply: () => {
          const made = txn('CANCEL', c, c.stock, after, original);
          c.stock = after;
          if (original.action === 'ISSUE') {
            c.last = w.txns.filter((t) => t.comp === c.id && t.action === 'ISSUE' && !w.txns.some((r) => r.reversalOf === t)).at(-1) ?? null;
          }
          settle(c);
          return made;
        } };
      }
      case 'point': {
        const c = comp(req.comp);
        if (!c) return refuse(404, '在庫区画が見つかりません');
        return { status: 200, apply: () => { c.point = req.point; settle(c); } };
      }
      case 'ordered': {
        const c = comp(req.comp);
        if (!c) return refuse(404, '在庫区画が見つかりません');
        if (req.ordered && (c.point === null || c.stock > c.point)) return refuse(400, '在庫が発注点以下のときだけ発注済みにできます');
        return { status: 200, apply: () => { c.ordered = req.ordered; } };
      }
      case 'correction': {
        const c = comp(req.comp);
        if (!c) return refuse(404, '在庫区画が見つかりません');
        if (c.stock !== req.expectedBefore) return refuse(409, '在庫が変わりました。もう一度数えてください');
        return { status: 200, apply: () => {
          const made = txn('CORRECTION', c, c.stock, req.desired);
          c.stock = req.desired;
          settle(c);
          return made;
        } };
      }
      case 'move': {
        const c = comp(req.comp);
        if (!c || !w.drawers.some((d) => d.id === req.drawer)) return refuse(404, '在庫区画または移動先が見つかりません');
        return { status: 200, apply: () => { c.drawer = req.drawer; txn('LOCATION_CHANGE', c, c.stock, c.stock); } };
      }
      case 'replaceTag': {
        const c = comp(req.comp);
        if (!c) return refuse(404, '在庫区画が見つかりません');
        const existing = w.tags.get(req.uid);
        const released = existing?.kind === 'ITEM' && !existing.comp;
        if (existing && existing.comp !== c.id && !released) return refuse(409, 'このUIDは既に使用されています');
        return { status: 200, apply: () => {
          const old = tagOf(c.id);
          if (old && old !== req.uid) w.tags.get(old)!.comp = null;
          w.tags.set(req.uid, { id: existing?.id, kind: 'ITEM', quantity: null, comp: c.id });
          txn('TAG_REPLACEMENT', c, c.stock, c.stock);
        } };
      }
      case 'bind': {
        if (w.items[req.item]!.deleted) return refuse(404, '既存アイテムが見つかりません');
        if (!w.drawers.some((d) => d.id === req.drawer)) return refuse(400, '棚と引き出しの組み合わせが不正です');
        const existing = w.tags.get(req.uid);
        if (existing && (existing.kind !== 'ITEM' || existing.comp)) return refuse(409, 'このUIDは既に使用されています');
        return { status: 200, apply: () => {
          // 区画の番号は、DB を読むときに受け取る。
          const c: Comp = { id: '', item: req.item, drawer: req.drawer, stock: req.quantity, point: null, ordered: false, last: null };
          w.comps.push(c);
          w.tags.set(req.uid, { id: existing?.id, kind: 'ITEM', quantity: null, comp: '' });
          txn('REGISTER', c, 0, req.quantity);
        } };
      }
      case 'deleteItem': {
        const item = w.items[req.item]!;
        if (item.deleted) return refuse(409, 'このアイテムは既に削除されています');
        return { status: 200, apply: () => {
          const gone = new Set(w.comps.filter((c) => c.item === req.item).map((c) => c.id));
          for (const tag of w.tags.values()) if (tag.comp && gone.has(tag.comp)) tag.comp = null;
          for (const t of w.txns) if (t.comp && gone.has(t.comp)) t.comp = null;
          w.comps = w.comps.filter((c) => !gone.has(c.id));
          item.deleted = true;
        } };
      }
      case 'quantityTag': {
        const existing = w.tags.get(req.uid);
        if (existing && existing.kind !== 'QUANTITY') return refuse(409, 'このUIDは別の用途で登録されています');
        return { status: 200, apply: () => { w.tags.set(req.uid, { id: existing?.id, kind: 'QUANTITY', quantity: req.quantity, comp: null }); } };
      }
      case 'restockTag': {
        const existing = w.tags.get(req.uid);
        if (existing?.kind === 'ITEM') return refuse(409, 'このUIDはアイテムタグとして使用中です');
        return { status: 200, apply: () => { w.tags.set(req.uid, { id: existing?.id, kind: 'RESTOCK', quantity: null, comp: null }); } };
      }
      case 'deleteTag': {
        const found = [...w.tags].find(([, t]) => t.id === req.tag);
        if (!found) return refuse(404, 'タグが見つかりません');
        if (found[1].kind === 'ITEM') return refuse(409, 'アイテムタグは削除できません。タグ交換を使ってください');
        return { status: 200, apply: () => { w.tags.delete(found[0]); } };
      }
      case 'createDrawer':
        return { status: 200, apply: () => {
          if (!w.drawers.some((d) => d.no === req.no)) w.drawers.push({ id: '', no: req.no });
        } };
      case 'deleteDrawer': {
        if (!w.drawers.some((d) => d.id === req.drawer)) return refuse(404, '引き出しが見つかりません');
        if (w.comps.some((c) => c.drawer === req.drawer)) return refuse(409, '品物が入っている引き出しは削除できません');
        return { status: 200, apply: () => { w.drawers = w.drawers.filter((d) => d.id !== req.drawer); } };
      }
    }
  }

  /** 画面が送る形。 */
  private wire(dev: number, req: Req): { method: 'POST' | 'PUT' | 'DELETE'; path: string; body?: object; admin: boolean } {
    const w = this.world;
    const plant = DEFAULT_INVENTORY_PLANT;
    const setup = (method: 'POST' | 'PUT' | 'DELETE', path: string, body?: object) => ({ method, path, body, admin: true });
    switch (req.op) {
      case 'nfc':
        return { method: 'POST', path: 'transactions', admin: dev === ADMIN, body: {
          plant, itemTagUid: req.itemUid, expectedCompartmentId: req.expected, quantityTagUid: req.quantityUid,
          restockTagUid: req.restockUid, restock: req.restock, idempotencyKey: req.key
        } };
      case 'touch':
        return { method: 'POST', path: 'touch-transactions', admin: false, body: {
          plant, compartmentId: req.comp, quantity: req.quantity, restock: false,
          expectedBeforeQuantity: req.expectedBefore, idempotencyKey: req.key
        } };
      case 'cancel': return { method: 'POST', path: `transactions/${req.txn.id}/cancel`, admin: dev === ADMIN, body: { plant } };
      case 'restock': return setup('POST', `compartments/${req.comp}/restock`, { plant, quantity: req.quantity, idempotencyKey: req.key });
      case 'point': return setup('PUT', `compartments/${req.comp}/reorder-point`, { plant, reorderPoint: req.point });
      case 'ordered': return setup('PUT', `compartments/${req.comp}/ordered`, { plant, ordered: req.ordered });
      case 'correction': return setup('POST', 'corrections', {
        plant, compartmentId: req.comp, desiredQuantity: req.desired, expectedBeforeQuantity: req.expectedBefore
      });
      case 'move': return setup('PUT', `compartments/${req.comp}/location`, { plant, drawerId: req.drawer });
      case 'replaceTag': return setup('PUT', `compartments/${req.comp}/tag`, { plant, uid: req.uid });
      case 'bind': return setup('POST', 'compartments', {
        plant, itemId: w.items[req.item]!.id, shelfId: w.shelfId, drawerId: req.drawer, itemTagUid: req.uid, initialQuantity: req.quantity
      });
      case 'deleteItem': return setup('DELETE', `items/${w.items[req.item]!.id}?plant=${plant}`);
      case 'quantityTag': return setup('POST', 'tags/quantity', { uid: req.uid, quantity: req.quantity });
      case 'restockTag': return setup('POST', 'tags/restock', { uid: req.uid });
      case 'deleteTag': return setup('DELETE', `tags/${req.tag}?plant=${plant}`);
      case 'createDrawer': return setup('POST', 'locations/drawers', { plant, shelfId: w.shelfId, drawerNumber: req.no });
      case 'deleteDrawer': return setup('DELETE', `drawers/${req.drawer}?plant=${plant}`);
    }
  }

  private headers(dev: number, admin: boolean) {
    return { 'x-client-key': devices[dev]!.apiKey, ...(admin ? { authorization: `Bearer ${adminToken}` } : {}) };
  }

  private async get(dev: number, path: string) {
    const res = await app.inject({ method: 'GET', url: `/api/item-inventory/${path}`, headers: this.headers(dev, dev === ADMIN) });
    if (res.statusCode >= 500) throw new Error(`決まりZ[サーバーの失敗を返さない]: GET ${path} ${res.statusCode} ${res.body}`);
    if (res.statusCode !== 200) throw new Error(`決まりR[断る理由がある時だけ、その理由で断る]: GET ${path} ${res.statusCode} ${res.body}`);
    return res.json();
  }

  /** 1件送る。返事が端末に届かなければ 'lost'。 */
  private async send(dev: number, req: Req, delivery: Delivery): Promise<'lost' | { ok: boolean; conflict: boolean; txn?: Txn }> {
    if (delivery === 'lost-request') return 'lost';
    const { method, path, body, admin } = this.wire(dev, req);
    const res = await app.inject({
      method, url: `/api/item-inventory/${path}`, headers: this.headers(dev, admin), ...(body ? { payload: body } : {})
    });
    if (res.statusCode >= 500) throw new Error(`決まりZ[サーバーの失敗を返さない]: ${req.op} ${res.statusCode} ${res.body}`);
    this.statusLog.push(res.statusCode);
    const want = this.expectation(dev, req);
    const json = res.json();
    const told = `${req.op} 端末${dev} ${JSON.stringify(body ?? path)}`;
    if (res.statusCode !== want.status || (want.message && json.message !== want.message)) {
      throw new Error(`決まりR[断る理由がある時だけ、その理由で断る]: ${told} 返事=${res.statusCode} ${json.message ?? ''} 期待=${want.status} ${want.message ?? ''}`);
    }
    const made = want.apply?.() || want.txn;
    await this.verify(told);
    const ok = res.statusCode === 200;
    if (ok) { this.accepted = true; stats.saves++; stats.commands[req.op] = (stats.commands[req.op] ?? 0) + 1; }
    else stats.refused[req.op] = (stats.refused[req.op] ?? 0) + 1;
    if (ok && want.replayed !== undefined) {
      const got = [json.replayed, json.transaction.id, json.transaction.afterQuantity];
      const expected = [want.replayed, made!.id, made!.after];
      if (JSON.stringify(got) !== JSON.stringify(expected)) {
        throw new Error(`決まりK[同じ送信は二重に効かない]: ${told} 返事=${JSON.stringify(got)} 期待=${JSON.stringify(expected)}`);
      }
    }
    if (delivery === 'lost-reply') return 'lost';
    return { ok, conflict: !ok && json.errorCode === 'INVENTORY_CONFLICT', txn: made || undefined };
  }

  /** DB の中身が、あるべき姿と同じか。DB が決める番号はここで受け取る。 */
  private async verify(told: string) {
    const w = this.world;
    const fail = (what: string, got: unknown, want: unknown) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        throw new Error(`決まりD[DBがあるべき姿と同じ・${what}]: ${told} DB=${JSON.stringify(got)} 期待=${JSON.stringify(want)}`);
      }
    };
    const itemIds = w.items.map((i) => i.id);
    const [items, drawers, comps, tags, txns] = await Promise.all([
      db.inventoryItem.findMany({ where: { id: { in: itemIds } } }),
      db.inventoryDrawer.findMany({ where: { shelfId: w.shelfId } }),
      db.inventoryCompartment.findMany({ where: { inventoryItemId: { in: itemIds } } }),
      db.inventoryNfcTag.findMany({ where: { uid: { in: this.uids } } }),
      db.inventoryTransaction.findMany({ where: { inventoryItemId: { in: itemIds } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    ]);
    for (const d of w.drawers) if (!d.id) d.id = drawers.find((row) => row.drawerNumber === d.no)?.id ?? '';
    const added = w.comps.find((c) => !c.id);
    if (added) {
      const row = comps.find((r) => !w.comps.some((c) => c.id === r.id));
      added.id = row?.id ?? '';
      for (const tag of w.tags.values()) if (tag.comp === '') tag.comp = added.id;
      for (const t of w.txns) if (t.comp === '') t.comp = added.id;
    }
    for (const [uid, tag] of w.tags) tag.id ??= tags.find((row) => row.uid === uid)?.id;
    w.txns.forEach((t, n) => { t.id ??= txns[n]?.id; t.createdAt ??= txns[n]?.createdAt.toISOString(); });

    fail('品物の削除', w.items.map((i) => items.find((row) => row.id === i.id)?.deletedAt != null), w.items.map((i) => i.deleted));
    fail('引き出し', drawers.map((d) => `${d.drawerNumber}:${d.id}`).sort(), w.drawers.map((d) => `${d.no}:${d.id}`).sort());
    fail('区画',
      comps.map((c) => [c.id, c.inventoryItemId, c.drawerId, c.stockQuantity, c.reorderPoint, c.reorderedAt !== null, c.lastIssuedAt?.toISOString() ?? null].join('|')).sort(),
      w.comps.map((c) => [c.id, itemIds[c.item], c.drawer, c.stock, c.point, c.ordered, c.last?.createdAt ?? null].join('|')).sort());
    fail('タグ',
      tags.map((t) => [t.uid, t.id, t.kind, t.kind === 'QUANTITY' ? t.quantity : null, t.compartmentId].join('|')).sort(),
      [...w.tags].map(([uid, t]) => [uid, t.id, t.kind, t.kind === 'QUANTITY' ? t.quantity : null, t.comp].join('|')).sort());
    const performer = (client: string | null) => devices.findIndex((d) => d.id === client);
    fail('履歴',
      txns.map((t) => [t.id, t.action, t.inventoryItemId, t.compartmentId, t.delta, t.beforeQuantity, t.afterQuantity, performer(t.clientId), t.reversalOfId].join('|')),
      w.txns.map((t) => [t.id, t.action, itemIds[t.item], t.comp, t.delta, t.before, t.after, t.client, t.reversalOf?.id ?? null].join('|')));
    for (const c of comps) {
      const total = txns.filter((t) => t.compartmentId === c.id).reduce((sum, t) => sum + t.delta, 0);
      if (c.stockQuantity < 0 || total !== c.stockQuantity) {
        throw new Error(`決まりS[在庫は増減の合計と同じで負にならない]: ${told} 在庫=${c.stockQuantity} 合計=${total}`);
      }
    }
  }

  private async readCompare(told: string, got: unknown, want: unknown) {
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      throw new Error(`決まりI[読んだ内容はDBと同じ]: ${told} 返事=${JSON.stringify(got)} 期待=${JSON.stringify(want)}`);
    }
  }

  private shown(c: Comp): Shown {
    const tagUid = [...this.world.tags].find(([, t]) => t.comp === c.id)?.[0] ?? '';
    return { id: c.id, item: c.item, drawer: c.drawer, stock: c.stock, point: c.point, ordered: c.ordered, tagUid };
  }

  /** 画面を開き直す。一覧の返事を DB と同じあるべき姿と比べてから覚える。 */
  private async refresh(dev: number) {
    const w = this.world;
    const json = await this.get(dev, `items?plant=${DEFAULT_INVENTORY_PLANT}${dev === ADMIN ? '' : '&catalog=true'}`);
    const mine = (json.items as { id: string; compartments: { id: string; stockQuantity: number; reorderPoint: number | null; reorderedAt: string | null; itemTagUid: string | null }[] }[])
      .filter((i) => w.items.some((item) => item.id === i.id));
    const comps = w.comps.map((c) => this.shown(c));
    await this.readCompare(`端末${dev} の一覧`,
      mine.flatMap((i) => i.compartments.map((c) => [c.id, c.stockQuantity, c.reorderPoint, c.reorderedAt !== null, c.itemTagUid ?? ''].join('|'))).sort(),
      comps.map((c) => [c.id, c.stock, c.point, c.ordered, c.tagUid].join('|')).sort());
    this.terminals[dev]!.view = {
      comps,
      items: w.items.flatMap((item, n) => item.deleted ? [] : [n]),
      drawers: w.drawers.map((d) => ({ ...d, empty: !w.comps.some((c) => c.drawer === d.id) })).sort((a, b) => a.no - b.no),
      tags: [...w.tags.values()].filter((t) => t.kind !== 'ITEM').map((t) => ({ id: t.id!, kind: t.kind })),
      history: [...w.txns].reverse()
    };
  }

  private select(term: Terminal, comp: Shown | null) {
    term.selected = comp && { ...comp };
    if (comp && term.last?.comp !== comp.id) term.last = null;
  }

  /** 通った取引の後の在庫を、選んでいる区画に写す。 */
  private applyStock(term: Terminal, txn: Txn) {
    const found = term.selected?.id === txn.comp ? term.selected : term.view.comps.find((c) => c.id === txn.comp);
    term.selected = found ? { ...found, stock: txn.after } : null;
  }

  private async completeMovement(dev: number, txn: Txn) {
    const term = this.terminals[dev]!;
    await this.refresh(dev);
    this.applyStock(term, txn);
    term.last = txn;
    term.restockMode = false;
    term.restockTagUid = null;
  }

  /** 数を押した時などの失敗の後、返事が分からないか数が変わった時は、表示中の在庫を読み直す。 */
  private async reread(dev: number) {
    const term = this.terminals[dev]!;
    await this.refresh(dev);
    const fresh = term.view.comps.find((c) => c.id === term.selected?.id);
    if (fresh) this.select(term, fresh);
  }

  private async flush(dev: number, delivery: Delivery) {
    const term = this.terminals[dev]!;
    while (term.queue.length) {
      const result = await this.send(dev, term.queue[0]!, delivery);
      if (result === 'lost') break;
      term.queue.shift();
    }
  }

  private async scan(dev: number, uid: string, delivery: Delivery) {
    const term = this.terminals[dev]!;
    const tag = this.world.tags.get(uid);
    const { tag: got } = await this.get(dev, `tags/resolve?plant=${DEFAULT_INVENTORY_PLANT}&uid=${encodeURIComponent(uid)}`);
    const comp = tag?.comp ? this.shown(this.world.comps.find((c) => c.id === tag.comp)!) : null;
    await this.readCompare(`端末${dev} のタグ読み取り ${uid}`,
      got && [got.kind, got.quantity, got.compartment?.id ?? null, got.compartment?.stockQuantity ?? null],
      tag ? [tag.kind, tag.kind === 'QUANTITY' ? tag.quantity : got?.quantity ?? null, comp?.id ?? null, comp?.stock ?? null] : null);
    if (!tag) return;
    if (tag.kind === 'RESTOCK') {
      this.select(term, null);
      term.restockMode = true;
      term.restockTagUid = uid;
      return;
    }
    if (tag.kind === 'ITEM') {
      this.select(term, comp);
      return;
    }
    const selected = term.selected;
    if (!selected) return;
    const req: Req = {
      op: 'nfc', itemUid: selected.tagUid, expected: selected.id, quantityUid: uid,
      restockUid: term.restockTagUid ?? undefined, restock: term.restockMode, key: `nfc-${++this.scans}`
    };
    const queued = () => { term.last = null; term.restockMode = false; term.restockTagUid = null; };
    // 未送信があれば、後ろに積んでから順に送る。
    if (term.queue.length) {
      term.queue.push(req);
      this.accepted = true;
      queued();
      await this.flush(dev, delivery);
      return;
    }
    const result = await this.send(dev, req, delivery);
    if (result === 'lost') {
      term.queue.push(req);
      this.accepted = true;
      queued();
    } else if (result.ok) await this.completeMovement(dev, result.txn!);
    else if (result.conflict) this.select(term, null);
  }

  /** 設定画面と管理画面の操作。通って返事が届けば、その端末の一覧が読み直される。 */
  private async setup(dev: number, req: Req, delivery: Delivery) {
    const result = await this.send(dev, req, delivery);
    if (result !== 'lost' && result.ok) await this.refresh(dev);
  }

  async step([kind, values]: Step) {
    this.executed.push([kind, values]);
    this.accepted = false;
    const [who = 0, a = 0, b = 0, c = 0] = values;
    const dev = who % 2;
    const anyone = who % 3;
    const delivery = (n: number) => DELIVERY[n % DELIVERY.length]!;
    const pick = <T,>(list: T[], n: number): T | undefined => list.length ? list[n % list.length] : undefined;
    const uid = (n: number) => this.uids[n % TAG_COUNT]!;
    const term = this.terminals[dev]!;
    const anyTerm = this.terminals[anyone]!;

    switch (kind) {
      case '開き直す':
        this.terminals[anyone]!.restockKeys.clear();
        await this.refresh(anyone);
        break;
      case '一覧へ戻る':
        term.selected = null; term.restockMode = false; term.restockTagUid = null; term.last = null;
        break;
      case '一覧から選ぶ': {
        const comp = pick(term.view.comps, a);
        if (comp && !term.selected) this.select(term, comp);
        break;
      }
      case '読む': await this.scan(dev, uid(a), delivery(b)); break;
      case '数を押す': {
        const selected = term.selected;
        const quantity = 1 + a % 4;
        if (!selected || quantity > selected.stock) break;
        const result = await this.send(dev, {
          op: 'touch', comp: selected.id, quantity, expectedBefore: selected.stock, key: randomUUID()
        }, delivery(b));
        if (result === 'lost' || result.conflict) await this.reread(dev);
        else if (result.ok) await this.completeMovement(dev, result.txn!);
        break;
      }
      case '取消': {
        const last = term.last;
        if (!last) break;
        const result = await this.send(dev, { op: 'cancel', txn: last }, delivery(a));
        if (result !== 'lost' && result.ok) {
          await this.refresh(dev);
          this.applyStock(term, result.txn!);
          term.last = null;
        }
        break;
      }
      case '未送信を送る': await this.flush(dev, delivery(a)); break;
      case '準備で補充': {
        const comp = pick(term.view.comps, a);
        if (comp) {
          const quantity = 1 + b % 5;
          const pending = term.restockKeys.get(comp.id);
          const key = pending && pending.quantity === quantity ? pending.key : randomUUID();
          term.restockKeys.set(comp.id, { quantity, key });
          const result = await this.send(dev, { op: 'restock', comp: comp.id, quantity, key }, delivery(c));
          if (result !== 'lost' && result.ok) {
            term.restockKeys.delete(comp.id);
            await this.refresh(dev);
          }
        }
        break;
      }
      case '発注点': {
        const comp = pick(term.view.comps, a);
        const point = [null, 0, 2, 5][b % 4]!;
        if (comp && point !== comp.point) await this.setup(dev, { op: 'point', comp: comp.id, point }, delivery(c));
        break;
      }
      case '発注済み': {
        // 画面のボタンは、見ている在庫が発注点以下の時だけ押せる。
        const comp = pick(term.view.comps.filter((row) => row.point !== null && row.stock <= row.point), a);
        if (comp) await this.setup(dev, { op: 'ordered', comp: comp.id, ordered: !comp.ordered }, delivery(b));
        break;
      }
      case '数の修正': {
        const comp = pick(this.terminals[ADMIN]!.view.comps, a);
        if (comp) {
          const result = await this.send(ADMIN, { op: 'correction', comp: comp.id, desired: b % 10, expectedBefore: comp.stock }, delivery(c));
          if (result !== 'lost' && (result.ok || result.conflict)) await this.refresh(ADMIN);
        }
        break;
      }
      case '履歴の取消': {
        const rows = this.terminals[ADMIN]!.view.history.filter((t) => ['ISSUE', 'RESTOCK', 'CORRECTION'].includes(t.action));
        const row = pick(rows, a % 3);
        if (row) await this.setup(ADMIN, { op: 'cancel', txn: row }, delivery(b));
        break;
      }
      case '移す': {
        const comp = pick(anyTerm.view.comps, a);
        // 設定画面の移し先には、いまの引き出しを出さない。管理画面には出る。
        const drawer = pick(anyTerm.view.drawers.filter((d) => anyone === ADMIN || d.id !== comp?.drawer), b);
        if (comp && drawer) await this.setup(anyone, { op: 'move', comp: comp.id, drawer: drawer.id }, delivery(c));
        break;
      }
      case 'タグ交換': {
        const comp = pick(anyTerm.view.comps, a);
        if (comp) await this.setup(anyone, { op: 'replaceTag', comp: comp.id, uid: uid(b) }, delivery(c));
        break;
      }
      case '区画登録': {
        const item = pick(anyTerm.view.items, a);
        const drawer = pick(anyTerm.view.drawers, b);
        if (item !== undefined && drawer && this.world.comps.length < 4) {
          await this.setup(anyone, { op: 'bind', item, drawer: drawer.id, uid: uid(c), quantity: c % 5 }, delivery(values[4] ?? 0));
        }
        break;
      }
      case '品物の削除': {
        const item = pick(anyTerm.view.items, a);
        if (item !== undefined) await this.setup(anyone, { op: 'deleteItem', item }, delivery(b));
        break;
      }
      case 'タグ登録':
        await this.setup(anyone, b % 4 === 0 ? { op: 'restockTag', uid: uid(a) } : { op: 'quantityTag', uid: uid(a), quantity: b % 4 }, delivery(c));
        break;
      case 'タグ削除': {
        const tag = pick(term.view.tags, a);
        if (tag) await this.setup(dev, { op: 'deleteTag', tag: tag.id }, delivery(b));
        break;
      }
      case '引き出し': {
        const no = 1 + a % 3;
        const drawer = term.view.drawers.find((d) => d.no === no);
        // 削除は空の引き出しにだけ出る。
        if (!drawer) await this.setup(dev, { op: 'createDrawer', no }, delivery(b));
        else if (drawer.empty) await this.setup(dev, { op: 'deleteDrawer', drawer: drawer.id }, delivery(b));
        break;
      }
    }
    this.outcomes += this.accepted ? 'o' : '-';
  }
}

const KINDS = ['開き直す', '一覧へ戻る', '一覧から選ぶ', '読む', '数を押す', '取消', '未送信を送る', '準備で補充', '発注点', '発注済み',
  '数の修正', '履歴の取消', '移す', 'タグ交換', '区画登録', '品物の削除', 'タグ登録', 'タグ削除', '引き出し'] as const;
type Kind = typeof KINDS[number];
const WEIGHTS: Record<Kind, number> = {
  開き直す: 4, 一覧へ戻る: 2, 一覧から選ぶ: 3, 読む: 12, 数を押す: 5, 取消: 3, 未送信を送る: 3, 準備で補充: 3, 発注点: 2, 発注済み: 2,
  数の修正: 2, 履歴の取消: 3, 移す: 2, タグ交換: 3, 区画登録: 2, 品物の削除: 1, タグ登録: 2, タグ削除: 1, 引き出し: 2
};
/** 途中の段階から始める。 */
const STAGES: Step[][] = [
  [],
  [['読む', [0, 0]], ['読む', [0, 3]], ['開き直す', [2]]],
  [['読む', [0, 0]], ['読む', [0, 2, 4]], ['読む', [1, 1]], ['開き直す', [1]]],
  [['読む', [0, 4]], ['読む', [0, 0]]]
];
/** 手順、手順ごとの期待する結果（何も通らなければ '-'）、サーバーの返事の番号。 */
const FIXED: [name: string, steps: Step[], outcomes: string, statuses: number[]][] = [
  ['数量タグで払い出し→取消→二重の取消', [['読む', [0, 0]], ['読む', [0, 2]], ['取消', [0]], ['取消', [0]]], '-oo-', [200, 200]],
  ['返事を失った払い出しは、送り直しても二重にならない', [['読む', [0, 0]], ['読む', [0, 2, 4]], ['読む', [0, 3]]], '-oo', [200, 200, 200]],
  ['古い表示のまま数を押すと断り、読み直してから払い出す', [['一覧から選ぶ', [0, 0]], ['一覧から選ぶ', [1, 0]], ['数を押す', [0, 0]],
    ['数を押す', [1, 0]], ['数を押す', [1, 0]]], '--o-o', [200, 409, 200]],
  ['管理画面の修正は、開いた後に払い出されていたら断り、再取得後に修正できる', [['読む', [0, 0]], ['読む', [0, 3]], ['数の修正', [0, 0, 5]], ['数の修正', [0, 0, 5]]], '-o-o', [200, 409, 200]],
  ['準備の補充は、返事を失って押し直しても二重にならず、成功後は新しく補充できる', [['準備で補充', [0, 0, 0, 4]], ['準備で補充', [0, 0, 0]], ['準備で補充', [0, 0, 0]]], 'ooo', [200, 200, 200]],
  ['未送信のまま品物を削除し、後で送る', [['読む', [0, 0]], ['読む', [0, 2, 3]], ['品物の削除', [1, 0]], ['未送信を送る', [0]]], '-oo-', [200, 400]],
  ['タグを付け替えた後、古い一覧の区画に補充タグと数量タグ', [['開き直す', [0]], ['タグ交換', [1, 0, 5]], ['読む', [0, 4]],
    ['一覧から選ぶ', [0, 0]], ['読む', [0, 2]]], '-o---', [200, 400]],
  ['交換で外した古いタグへ戻せる', [['開き直す', [0]], ['タグ交換', [0, 0, 5]], ['タグ交換', [0, 0, 0]]], '-oo', [200, 200]],
  ['削除した品物のタグへ交換できる', [['品物の削除', [0, 1]], ['開き直す', [0]], ['タグ交換', [0, 0, 1]]], 'o-o', [200, 200]]
];

let run = 0;
const made: { items: string[]; shelves: string[]; uids: string[] } = { items: [], shelves: [], uids: [] };

async function clearRuns() {
  await db.inventoryTransaction.deleteMany({ where: { inventoryItemId: { in: made.items } } });
  await db.inventoryNfcTag.deleteMany({ where: { uid: { in: made.uids } } });
  await db.inventoryCompartment.deleteMany({ where: { inventoryItemId: { in: made.items } } });
  await db.inventoryDrawer.deleteMany({ where: { shelfId: { in: made.shelves } } });
  await db.inventoryShelf.deleteMany({ where: { id: { in: made.shelves } } });
  await db.inventoryItem.deleteMany({ where: { id: { in: made.items } } });
  made.items = []; made.shelves = []; made.uids = [];
}

/** 品物2つ（在庫5と3）、引き出し2つ、数量タグ(1,3)、補充タグがある状態を作る。 */
async function arrange() {
  await clearRuns();
  const n = ++run;
  const uids = Array.from({ length: TAG_COUNT }, (_, i) => `${PREFIX}-${n}-T${i}`);
  made.uids = uids;
  const shelf = await db.inventoryShelf.create({ data: { area: `${PREFIX}-${n}`, shelfNumber: 1, drawers: { create: [{ drawerNumber: 1 }, { drawerNumber: 2 }] } }, include: { drawers: true } });
  made.shelves = [shelf.id];
  const world: World = {
    items: [], shelfId: shelf.id, drawers: shelf.drawers.map((d) => ({ id: d.id, no: d.drawerNumber })),
    comps: [], tags: new Map(), txns: [], keys: new Map()
  };
  const first = world.drawers.find((d) => d.no === 1)!.id;
  const initialCreatedAt = Date.now() - 2_000;
  for (const [i, stock] of [5, 3].entries()) {
    const item = await db.inventoryItem.create({ data: { itemCode: `${PREFIX}-${n}-${i}`, name: `${PREFIX}-item-${i}` } });
    made.items.push(item.id);
    world.items.push({ id: item.id, deleted: false });
    const comp = await db.inventoryCompartment.create({ data: { drawerId: first, inventoryItemId: item.id, stockQuantity: stock, reorderPoint: 2 } });
    const tag = await db.inventoryNfcTag.create({ data: { uid: uids[i]!, kind: 'ITEM', compartmentId: comp.id } });
    const row = await db.inventoryTransaction.create({ data: {
      action: 'REGISTER', inventoryItemId: item.id, compartmentId: comp.id, delta: stock, beforeQuantity: 0, afterQuantity: stock, clientId: devices[ADMIN]!.id,
      // 初期登録2件が同じミリ秒に並ぶと DB の (createdAt, id) 順が world.txns とずれるため、1秒ずつ過去へずらす。
      createdAt: new Date(initialCreatedAt + i * 1_000)
    } });
    world.comps.push({ id: comp.id, item: i, drawer: first, stock, point: 2, ordered: false, last: null });
    world.tags.set(uids[i]!, { id: tag.id, kind: 'ITEM', quantity: null, comp: comp.id });
    world.txns.push({ id: row.id, createdAt: row.createdAt.toISOString(), action: 'REGISTER', item: i, comp: comp.id, delta: stock, before: 0, after: stock, client: ADMIN, reversalOf: null });
  }
  for (const [i, kind, quantity] of [[2, 'QUANTITY', 1], [3, 'QUANTITY', 3], [4, 'RESTOCK', null]] as const) {
    const tag = await db.inventoryNfcTag.create({ data: { uid: uids[i]!, kind, quantity } });
    world.tags.set(uids[i]!, { id: tag.id, kind, quantity, comp: null });
  }
  return { world, uids };
}

async function play(body: (terminals: Terminals) => Promise<unknown>) {
  const { world, uids } = await arrange();
  const terminals = new Terminals(world, uids);
  await terminals.open();
  stats.runs++;
  await body(terminals);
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

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('在庫の払出・補充・取消・準備の操作の並び', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  let ready = false;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../lib/prisma.js'));
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerItemInventoryRoutes } = await import('../item-inventory/index.js');
    const helpers = await import('./helpers.js');
    app = Fastify();
    registerErrorHandler(app);
    await app.register(async (api) => { registerItemInventoryRoutes(api); }, { prefix: '/api' });
    for (const dev of [0, 1, ADMIN]) devices.push(await helpers.createTestClientDevice(`${PREFIX}-client-${dev}`));
    const admin = await helpers.createTestUser('ADMIN');
    adminToken = admin.token;
    adminUserId = admin.user.id;
    ready = true;
  }, 60000);

  afterAll(async () => {
    // 準備の途中で落ちたときは消さない。
    if (db && ready) {
      await clearRuns();
      await db.user.deleteMany({ where: { id: adminUserId } });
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
    Object.assign(stats, { runs: 0, saves: 0, commands: {}, refused: {} });
    const started = Date.now();
    let last: { steps: Step[]; error: unknown } | undefined;
    let other: unknown;
    let active: Promise<unknown> | undefined;
    const commandArbitraries = KINDS.flatMap((kind) => Array.from({ length: WEIGHTS[kind] }, () =>
      fc.tuple(fc.nat(5), fc.nat(11), fc.nat(19), fc.nat(19), fc.nat(9)).map((values) => new Command(kind, values))));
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
      console.log(`在庫 ${stats.runs} 通り、成功: ${JSON.stringify(stats.commands)}、断られた: ${JSON.stringify(stats.refused)}`);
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
