/**
 * パレット（治具配置）の操作の組み合わせ点検。
 *
 * キオスク2台（/kiosk/pallet-visualization と /kiosk/mobile-placement/pallet-viz は同じ操作部。
 * /kiosk/pallet-visualization/jig-placement）と管理画面（/admin/jig-placement、
 * /admin/pallet-machine-illustrations）の操作を混ぜ、古い表示、選んだままの項目、通信断で
 * 端末に残る未送信、要求の不達・応答の喪失、押し直しを、独立した期待の模型と突き合わせる。
 *
 * 画面にない送り方:
 *  - カメラの有効/無効は別の画面（位置追跡のカメラ設定）の操作なので、DB を直接切り替える。
 *  - 枠は「描く」と「治具を選ぶ」を1手にまとめ、位置は固定の値。治具未選択の枠は保存ボタンが
 *    押せないので作らない。
 *
 * まだ確かめていない範囲:
 *  - 同時に届く要求の競合（操作は1つずつ順に流す）。台数の縮小と追加の同時実行を含む。
 *  - 治具配置の画面の通信断（治具側は不達・応答喪失だけ）。
 *  - ブラウザ内の保存（IndexedDB）、画面の描画、写真の目印の検出と枠の補正、移動票のカメラ読取。
 *  - 履歴の一覧と加工機1台の取得（上の画面は使わない）、未送信の500件上限と7日での掃除。
 *  - 端末の認証切れ、管理画面の権限違い、画像の形式・大きさの異常。
 *
 * 今の main の挙動として模型に入れ、件数を数えるだけで不合格にしないもの（stats.known）:
 *  - 未送信の追加は、その後に別の端末が「全削除」しても、届いた時点でパレットへ入る。
 *  - 未送信の上書きは、その後の別の端末の上書きを古い読み取りで戻す。
 *  - 画像が無い加工機への古い画面からの削除は、画像URLの無い削除の記録を足す。
 * また通信断（ブラウザの offline）中の読み取りは、画面の送信処理（react-query）が1件だけ止めて持ち、
 * 戻るまで未送信の保存には入らない。模型もその通りにする（未送信に入るのは、端末は online で要求が
 * 届かない・応答が戻らない時）。通信断のまま画面を読み込み直す操作は扱わない。
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import multipart from '@fastify/multipart';
import { MachinePalletEventActionType as Action, PalletTrackingSourceKind } from '@prisma/client';
import Fastify, { type FastifyInstance } from 'fastify';
import * as fc from 'fast-check';
import type { AsyncCommand } from 'fast-check';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

const positive = (value: string | undefined, fallback: number) =>
  Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
const SEED = positive(process.env.JIG_PLACEMENT_SEQUENCE_SEED, 20270102);
const RUNS = positive(process.env.JIG_PLACEMENT_SEQUENCE_RUNS, 100);
const MAX_COMMANDS = 40;
const TIME_LIMIT_MS = positive(process.env.JIG_PLACEMENT_SEQUENCE_TIME_LIMIT_MS, 240_000);

const KINDS = [
  'pRefresh', 'pReopen', 'pMachine', 'pPallet', 'pSelect', 'pScan', 'pDelete', 'pClear', 'pOnline', 'pFlush',
  'jReopen', 'jMachine', 'jPallet', 'jScan', 'jMode', 'jRefresh', 'jCapture', 'jDraw', 'jRemove', 'jSave',
  'aRefresh', 'aType', 'aCamera', 'aCameraEnable', 'aCount', 'aUpload', 'aRemoveImage',
] as const;
type Kind = (typeof KINDS)[number];
const WEIGHTS: Record<Kind, number> = {
  pRefresh: 3, pReopen: 1, pMachine: 1, pPallet: 2, pSelect: 4, pScan: 8, pDelete: 3, pClear: 2, pOnline: 2, pFlush: 2,
  jReopen: 1, jMachine: 1, jPallet: 1, jScan: 4, jMode: 3, jRefresh: 2, jCapture: 6, jDraw: 6, jRemove: 1, jSave: 9,
  aRefresh: 2, aType: 3, aCamera: 2, aCameraEnable: 1, aCount: 2, aUpload: 1, aRemoveImage: 1,
};
/** values は [端末, n]。n の百の位が通信の結果、下2桁が操作ごとの選択。 */
type Step = [kind: Kind, values: number[]];
const REPLAY: { id: string; steps: Step[] }[] | undefined = process.env.JIG_PLACEMENT_SEQUENCE_REPLAY
  ? JSON.parse(process.env.JIG_PLACEMENT_SEQUENCE_REPLAY) : undefined;
const DELIVERIES = ['ok', 'ok', 'ok', 'ok', 'lost-request', 'lost-reply'] as const;
type Delivery = (typeof DELIVERIES)[number];
const LOST_REQUEST = 400;
const LOST_REPLY = 500;
const COUNT_CHOICES = [1, 2, 3, 10];

const emit = (result: object) => process.stdout.write(`\nOPSEQ_RESULT ${JSON.stringify(result)}\n`);
const describeFailure = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  const rule = message.match(/決まり[^[\s]*\[[^\]]+\]/)?.[0]
    ?? message.split('\n')[0]!.replace(/[0-9a-f-]{8,}|\d+/g, '#').slice(0, 120);
  return { rule, message: message.slice(0, 600) };
};
const isDefect = (error: unknown, steps: Step[]) => steps.length > 0 && (
  error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError
  || (error instanceof Error && error.message.includes('決まり')));
const stats = {
  runs: 0, saves: 0,
  commands: {} as Record<string, number>, refused: {} as Record<string, number>, known: {} as Record<string, number>,
};
const count = (bucket: Record<string, number>, key: string) => { bucket[key] = (bucket[key] ?? 0) + 1; };

const PREFIX = `JP${randomUUID().slice(0, 6)}`.toUpperCase();
const MACHINES = [`${PREFIX}A`, `${PREFIX}B`];
// 製造order番号は数字。加工機 m の予定は ORDERS の 2m と 2m+1。
const ORDER_BASE = String(parseInt(randomUUID().slice(0, 6), 16)).padStart(8, '0');
const ORDERS = [0, 1, 2, 3].map((index) => ({
  barcode: `${ORDER_BASE}${index}`, machine: Math.floor(index / 2),
  fhincd: `${PREFIX}-P${index}`, fhinmei: `part${index}`, fseiban: `${PREFIX}-S${index}`, processOrder: String(index + 1),
}));
const UNKNOWN_BARCODE = `${ORDER_BASE}99`;

let db: typeof import('../../lib/prisma.js').prisma;
let app: FastifyInstance;
let jpeg: Buffer;
let adminHeaders: Record<string, string>;
const devices: { id: string; apiKey: string }[] = [];
const cameraIds: string[] = [];

type Reply = {
  status: number;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  headers: Record<string, unknown>;
  raw: Buffer;
};
type Expected = { status: number; message?: string; apply?: (reply: Reply) => void | Promise<void> };
type Call = { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string; payload?: unknown; headers: Record<string, string> };

// ---- 期待の模型（サーバー側の状態） ----
type Item = { id: string; order: number; changedBy: number; changedAt: number };
type Plan = { camera: number; slots: { type: number; angle: number }[]; iso: string; version: number };
type JigTypeState = { id: string; code: string; name: string; enabled: boolean };
const emptyWorld = () => ({
  items: MACHINES.map(() => new Map<number, Item[]>()),
  applied: new Map<string, string>(),
  clearedAt: new Map<string, number>(),
  counts: MACHINES.map(() => undefined as number | undefined),
  images: MACHINES.map(() => null as string | null),
  events: MACHINES.map(() => ({}) as Record<string, number>),
  types: [] as JigTypeState[],
  binding: MACHINES.map(() => null as number | null),
  cameraEnabled: [true, true],
  drafts: new Map<number, { photoId: string; machine: number; order: number; palletNo: number; camera: number }>(),
  plans: new Map<string, Plan>(),
});
type World = ReturnType<typeof emptyWorld>;

const palletCount = (world: World, m: number) => world.counts[m] ?? defaultPalletCount;
let defaultPalletCount = 0;
const planKey = (machine: number, order: number, palletNo: number) => `${machine}|${order}|${palletNo}`;
const itemsOn = (world: World, m: number, palletNo: number) => world.items[m]!.get(palletNo) ?? [];
const findItem = (world: World, id: string) => {
  for (const [m, pallets] of world.items.entries()) {
    for (const [palletNo, items] of pallets) {
      const index = items.findIndex((item) => item.id === id);
      if (index >= 0) return { m, palletNo, items, index, item: items[index]! };
    }
  }
  return undefined;
};
const record = (world: World, m: number, action: Action) => count(world.events[m]!, action);
const orderResult = (barcode: string, m: number): { order: number } | Expected => {
  const order = ORDERS.findIndex((candidate) => candidate.barcode === barcode.trim());
  if (order < 0) return { status: 404, message: '製造order番号に一致する日程行がないか、選択中の加工機（資源）と一致しません' };
  if (ORDERS[order]!.machine !== m) {
    return { status: 404, message: `選択中の加工機（${MACHINES[m]}）と一致しません。候補の加工機コード: ${MACHINES[ORDERS[order]!.machine]}` };
  }
  return { order };
};
const outOfRange = (world: World, m: number, palletNo: number): Expected | undefined =>
  palletNo > palletCount(world, m)
    ? { status: 400, message: `パレット番号は 1〜${palletCount(world, m)} で指定してください` } : undefined;

// ---- 端末の模型（画面が持つ状態） ----
type Queued = {
  route: 'add' | 'replace'; device: number; machine: number; palletNo: number; itemId?: string;
  barcode: string; eventKey: string; readAt: string; queuedAt: number;
};
type Board = { count: number; pallets: Map<number, string[]> }[];
type PalletScreen = {
  machine: number; palletNo: number; selected: string | null; board: Board; online: boolean;
  queue: Queued[]; held: null | { kind: 'scan' | 'delete' | 'clear'; machine: number; palletNo: number; itemId: string | null; barcode: string };
};
type JigScreen = {
  counts: number[]; machine: number; palletNo: number; editing: boolean; order: number | null;
  plan: { ok: boolean; version: number | null; iso: string | null };
  types: number[]; photo: { id: string; expected: string | null } | null; draft: { type: number; angle: number }[];
};
type AdminScreen = { hasImage: boolean[]; types: number; cameraEnabled: boolean[] };

const freshJig = (world: World, machine: number): JigScreen => ({
  counts: MACHINES.map((_, m) => palletCount(world, m)), machine, palletNo: 1, editing: false, order: null,
  plan: { ok: false, version: null, iso: null }, types: [], photo: null, draft: [],
});

class Terminals {
  readonly world = emptyWorld();
  readonly pallet: PalletScreen[] = [0, 1].map(() => ({
    machine: 0, palletNo: 1, selected: null, board: this.snapshot(), online: true, queue: [], held: null,
  }));
  readonly jig: JigScreen[] = [0, 1].map(() => freshJig(this.world, 0));
  readonly admin: AdminScreen = { hasImage: [false, false], types: 0, cameraEnabled: [true, true] };
  readonly executed: Step[] = [];
  outcomes = '';
  statusLog: number[] = [];
  private clock = 0;

  private snapshot(): Board {
    return MACHINES.map((_, m) => ({
      count: palletCount(this.world, m),
      pallets: new Map([...this.world.items[m]!].map(([no, items]) => [no, items.map((item) => item.id)])),
    }));
  }

  private async send(call: Call, expected: Expected, delivery: Delivery): Promise<Reply | null> {
    if (delivery === 'lost-request') { this.statusLog.push(0); return null; }
    const response = await app.inject({
      method: call.method, url: `/api${call.url}`, headers: call.headers,
      ...(call.payload === undefined ? {} : { payload: call.payload as object }),
    });
    const json = String(response.headers['content-type'] ?? '').includes('application/json');
    const reply: Reply = {
      status: response.statusCode, headers: response.headers, raw: response.rawPayload,
      body: json ? response.json() : null,
    };
    const what = `${call.method} ${call.url} => ${reply.status} ${reply.body?.message ?? ''}`;
    expect(reply.status < 500, `決まりZ[サーバーの失敗を返さない] ${what}`).toBe(true);
    expect(
      [reply.status, expected.message ? reply.body?.message : undefined],
      `決まりR[断る理由がある時だけ、その理由で断る] ${what}`,
    ).toEqual([expected.status, expected.message]);
    if (call.method !== 'GET') this.statusLog.push(reply.status);
    if (reply.status >= 400) count(stats.refused, expected.message?.replace(/[A-Z0-9]{8,}|\d+/g, '#').slice(0, 30) ?? String(reply.status));
    else await expected.apply?.(reply);
    return delivery === 'lost-reply' ? null : reply;
  }

  private kiosk(device: number) { return { 'x-client-key': devices[device]!.apiKey }; }

  // ---- パレットの画面 ----
  private async refreshBoard(device: number) {
    const screen = this.pallet[device]!;
    if (!screen.online) return false;
    const reply = await this.send(
      { method: 'GET', url: '/kiosk/pallet-visualization/board', headers: this.kiosk(device) }, { status: 200 }, 'ok');
    const shown = MACHINES.map((machineCd) => reply!.body.machines.find((row: { machineCd: string }) => row.machineCd === machineCd));
    shown.forEach((row, m) => {
      const highest = Math.max(palletCount(this.world, m), ...[...this.world.items[m]!].filter(([, v]) => v.length).map(([no]) => no));
      const expected = Array.from({ length: highest }, (_, i) =>
        itemsOn(this.world, m, i + 1).map((item) => [item.id, ORDERS[item.order]!.fhincd]));
      expect(
        { count: row?.palletCount, image: row?.illustrationUrl ?? null, pallets: row?.pallets.map((p: { items: { id: string; fhincd: string }[] }) => p.items.map((i) => [i.id, i.fhincd])) },
        '決まりL[一覧は今の台数と中身だけ]',
      ).toEqual({ count: palletCount(this.world, m), image: this.world.images[m], pallets: expected });
    });
    screen.board = this.snapshot();
    screen.palletNo = Math.min(screen.palletNo, screen.board[screen.machine]!.count);
    return true;
  }

  private serveQueued(request: Queued): { call: Call; expected: Expected } {
    const world = this.world;
    const key = `${request.device}:${request.eventKey}`;
    const body = { manufacturingOrderBarcodeRaw: request.barcode, eventKey: request.eventKey, readAt: request.readAt };
    const call: Call = request.route === 'add'
      ? { method: 'POST', url: '/kiosk/pallet-visualization/items', headers: this.kiosk(request.device),
        payload: { machineCd: MACHINES[request.machine], palletNo: request.palletNo, ...body } }
      : { method: 'POST', url: `/kiosk/pallet-visualization/items/${request.itemId}/replace`, headers: this.kiosk(request.device), payload: body };
    const expected = ((): Expected => {
      const done = world.applied.get(key);
      if (done) return { status: 200, apply: (reply) => expect(reply.body.id, '決まりI[押し直しは同じ結果]').toBe(done) };
      if (request.route === 'add') {
        const refused = outOfRange(world, request.machine, request.palletNo);
        if (refused) return refused;
        const found = orderResult(request.barcode, request.machine);
        if (!('order' in found)) return found;
        return { status: 200, apply: (reply) => {
          if ((world.clearedAt.get(`${request.machine}|${request.palletNo}`) ?? -1) > request.queuedAt) count(stats.known, '全削除の後に未送信の追加が届く');
          world.items[request.machine]!.set(request.palletNo, [...itemsOn(world, request.machine, request.palletNo),
            { id: reply.body.id, order: found.order, changedBy: request.device, changedAt: this.clock }]);
          world.applied.set(key, reply.body.id);
          record(world, request.machine, Action.SET_ITEM);
          stats.saves++;
        } };
      }
      const target = findItem(world, request.itemId!);
      if (!target) return { status: 404, message: 'パレットアイテムが見つかりません' };
      const found = orderResult(request.barcode, target.m);
      if (!('order' in found)) return found;
      return { status: 200, apply: (reply) => {
        expect(reply.body.id).toBe(request.itemId);
        if (target.item.changedBy !== request.device && target.item.changedAt > request.queuedAt) count(stats.known, '未送信の上書きが後の上書きを戻す');
        target.items[target.index] = { id: target.item.id, order: found.order, changedBy: request.device, changedAt: this.clock };
        world.applied.set(key, target.item.id);
        record(world, target.m, Action.REPLACE_ITEM);
        stats.saves++;
      } };
    })();
    return { call, expected };
  }

  /** 端末の未送信を順に送る。届かなければそこで止め、断られたものは送り直さない。 */
  private async flush(device: number, delivery: Delivery) {
    const screen = this.pallet[device]!;
    while (screen.online && screen.queue.length) {
      const { call, expected } = this.serveQueued(screen.queue[0]!);
      if (!await this.send(call, expected, delivery)) return;
      screen.queue.shift();
    }
  }

  private async run(device: number, op: NonNullable<PalletScreen['held']>, delivery: Delivery) {
    const screen = this.pallet[device]!;
    const world = this.world;
    const m = op.machine;
    if (op.kind === 'scan') {
      screen.queue.push({
        route: op.itemId ? 'replace' : 'add', device, machine: m, palletNo: op.palletNo, itemId: op.itemId ?? undefined,
        barcode: op.barcode, eventKey: randomUUID(), readAt: new Date().toISOString(), queuedAt: this.clock,
      });
      await this.flush(device, delivery);
      // 送信待ちに入れば、画面の操作としては成功扱いになる。
      if (op.itemId && screen.selected === op.itemId) screen.selected = null;
      if (delivery === 'ok') await this.refreshBoard(device);
      return;
    }
    let reply: Reply | null;
    if (op.kind === 'delete') {
      const target = findItem(world, op.itemId!);
      reply = await this.send(
        { method: 'DELETE', url: `/kiosk/pallet-visualization/items/${op.itemId}`, headers: this.kiosk(device) },
        target ? { status: 204, apply: () => {
          target.items.splice(target.index, 1);
          record(world, target.m, Action.DELETE_ITEM);
          stats.saves++;
        } } : { status: 404, message: 'パレットアイテムが見つかりません' }, delivery);
      if (reply && reply.status < 400 && screen.selected === op.itemId) screen.selected = null;
    } else {
      reply = await this.send(
        { method: 'POST', url: `/kiosk/pallet-visualization/machines/${MACHINES[m]}/pallets/${op.palletNo}/clear`, headers: this.kiosk(device) },
        outOfRange(world, m, op.palletNo) ?? { status: 204, apply: () => {
          world.items[m]!.set(op.palletNo, []);
          world.clearedAt.set(`${m}|${op.palletNo}`, this.clock);
          record(world, m, Action.CLEAR_PALLET);
          stats.saves++;
        } }, delivery);
    }
    if (reply && reply.status < 400) await this.refreshBoard(device);
  }

  private async palletStep(kind: Kind, device: number, choice: number, delivery: Delivery): Promise<boolean> {
    const screen = this.pallet[device]!;
    const shown = screen.board[screen.machine]!;
    const pending = screen.queue.some((r) => r.machine === screen.machine && r.palletNo === screen.palletNo);
    const press = async (op: NonNullable<PalletScreen['held']>) => {
      if (screen.online) await this.run(device, op, delivery);
      else screen.held = op;
    };
    const base = { machine: screen.machine, palletNo: screen.palletNo, itemId: screen.selected, barcode: '' };
    switch (kind) {
      case 'pRefresh': return this.refreshBoard(device);
      case 'pReopen':
        if (!screen.online) return false;
        Object.assign(screen, { palletNo: 1, selected: null, held: null });
        return this.refreshBoard(device);
      case 'pMachine':
        screen.machine = choice % MACHINES.length;
        screen.selected = null;
        screen.palletNo = Math.min(screen.palletNo, screen.board[screen.machine]!.count);
        return true;
      case 'pPallet':
        screen.palletNo = Math.min(1 + (choice % 3), shown.count);
        screen.selected = null;
        return true;
      case 'pSelect': {
        const items = shown.pallets.get(screen.palletNo) ?? [];
        if (!items.length) return false;
        const id = items[choice % items.length]!;
        screen.selected = screen.selected === id ? null : id;
        return true;
      }
      case 'pScan': {
        if (screen.held) return false;
        const variant = choice % 6;
        const barcode = variant === 4 ? UNKNOWN_BARCODE
          : variant === 3 ? ORDERS[(1 - screen.machine) * 2]!.barcode
            : ORDERS[screen.machine * 2 + (variant % 2)]!.barcode;
        // 画面は前後の空白を落としてから送る。
        await press({ ...base, kind: 'scan', barcode: (variant === 5 ? ` ${barcode} ` : barcode).trim() });
        return true;
      }
      case 'pDelete':
        if (screen.held || !screen.selected || pending) return false;
        await press({ ...base, kind: 'delete' });
        return true;
      case 'pClear':
        if (screen.held || pending) return false;
        screen.selected = null;
        await press({ ...base, kind: 'clear' });
        return true;
      case 'pOnline': {
        screen.online = !screen.online;
        if (!screen.online) return true;
        await this.flush(device, delivery);
        const held = screen.held;
        screen.held = null;
        if (held) await this.run(device, held, delivery);
        return true;
      }
      case 'pFlush':
        if (!screen.online || !screen.queue.length) return false;
        await this.flush(device, delivery);
        return true;
      default: return false;
    }
  }

  // ---- 治具配置の画面 ----
  private async loadPlan(device: number) {
    const screen = this.jig[device]!;
    if (screen.order === null) return;
    const world = this.world;
    const { machine: m, palletNo, order } = screen;
    const url = `/kiosk/jig-placement/placement?resourceCd=${MACHINES[m]}&fhincd=${ORDERS[order]!.fhincd}&palletNo=${palletNo}`;
    if (palletNo > palletCount(world, m)) {
      await this.send({ method: 'GET', url, headers: this.kiosk(device) }, { status: 400, message: 'パレット番号が範囲外です' }, 'ok');
      screen.plan.ok = false;
      return;
    }
    const plan = world.plans.get(planKey(m, order, palletNo));
    const reply = await this.send({ method: 'GET', url, headers: this.kiosk(device) }, { status: 200 }, 'ok');
    expect(
      reply!.body.plan && {
        cameraId: reply!.body.plan.cameraId, updatedAt: reply!.body.plan.updatedAt,
        slots: reply!.body.plan.slots.map((s: { angle: number; jigType: JigTypeState }) => [s.angle, s.jigType.id, s.jigType.code, s.jigType.name, s.jigType.enabled]),
      },
      '決まりL[配置は最後に保存した内容]',
    ).toEqual(plan ? {
      cameraId: cameraIds[plan.camera], updatedAt: plan.iso,
      slots: plan.slots.map((s) => { const t = world.types[s.type]!; return [s.angle, t.id, t.code, t.name, t.enabled]; }),
    } : null);
    screen.plan = { ok: true, version: plan?.version ?? null, iso: plan?.iso ?? null };
  }

  private async fetchTypes(device: number) {
    const reply = await this.send(
      { method: 'GET', url: '/kiosk/jig-placement/types', headers: this.kiosk(device) }, { status: 200 }, 'ok');
    const own = reply!.body.filter((t: JigTypeState) => t.code.startsWith(PREFIX)).map((t: JigTypeState) => t.id);
    const enabled = this.world.types.filter((t) => t.enabled).sort((a, b) => (a.code < b.code ? -1 : 1)).map((t) => t.id);
    expect(own, '決まりL[選べる治具は有効なものだけ]').toEqual(enabled);
    this.jig[device]!.types = own.map((id: string) => this.world.types.findIndex((t) => t.id === id));
  }

  private async jigStep(kind: Kind, device: number, choice: number, delivery: Delivery): Promise<boolean> {
    const screen = this.jig[device]!;
    const world = this.world;
    const resetDraft = () => { screen.photo = null; screen.draft = []; };
    const station = (machine: number) => Object.assign(screen, {
      machine, palletNo: 1, order: null, plan: { ok: false, version: null, iso: null }, photo: null, draft: [],
    });
    switch (kind) {
      case 'jReopen':
        Object.assign(screen, freshJig(world, screen.machine));
        return true;
      case 'jMachine':
        if (screen.machine === choice % MACHINES.length) return false;
        station(choice % MACHINES.length);
        if (screen.editing) await this.fetchTypes(device);
        return true;
      case 'jPallet': {
        const next = Math.min(1 + (choice % 3), screen.counts[screen.machine]!);
        if (next === screen.palletNo) return false;
        resetDraft();
        screen.palletNo = next;
        screen.plan = { ok: false, version: null, iso: null };
        await this.loadPlan(device);
        return true;
      }
      case 'jScan': {
        const variant = choice % 6;
        const barcode = variant === 4 ? UNKNOWN_BARCODE
          : variant === 3 ? ORDERS[(1 - screen.machine) * 2]!.barcode
            : ORDERS[screen.machine * 2 + (variant % 2)]!.barcode;
        resetDraft();
        screen.order = null;
        screen.plan = { ok: false, version: null, iso: null };
        const found = orderResult(barcode, screen.machine);
        const reply = await this.send(
          { method: 'POST', url: '/kiosk/jig-placement/scan', headers: this.kiosk(device), payload: { resourceCd: MACHINES[screen.machine], barcode } },
          'order' in found ? { status: 200 } : found, delivery);
        if (reply && 'order' in found) {
          const { fhincd, fhinmei, fseiban, processOrder } = ORDERS[found.order]!;
          expect(reply.body, '決まりL[移動票の内容]').toEqual({ fhincd, fhinmei, fseiban, processOrder });
          screen.order = found.order;
          await this.loadPlan(device);
        }
        return true;
      }
      case 'jMode':
        screen.editing = !screen.editing;
        if (screen.editing) await this.fetchTypes(device);
        return true;
      case 'jRefresh': {
        if (screen.editing) return false;
        const m = screen.machine;
        const camera = world.binding[m];
        const live = camera != null && world.cameraEnabled[camera];
        const reply = await this.send(
          { method: 'GET', url: `/kiosk/jig-placement/frame?resourceCd=${MACHINES[m]}`, headers: this.kiosk(device) },
          live ? { status: 200 } : { status: 404, message: '有効な段取場カメラがありません' }, 'ok');
        if (live) expect(reply!.headers['x-camera-id'], '決まりL[映るのは割り当てたカメラ]').toBe(cameraIds[camera]);
        await this.loadPlan(device);
        return true;
      }
      case 'jCapture': {
        if (!screen.editing || screen.order === null || !screen.plan.ok) return false;
        const { machine: m, palletNo, order } = screen;
        const expectedIso = screen.plan.iso;
        screen.photo = null;
        const camera = world.binding[m];
        const expected: Expected = palletNo > palletCount(world, m) ? { status: 400, message: 'パレット番号が範囲外です' }
          : camera == null || !world.cameraEnabled[camera] ? { status: 404, message: '有効な段取場カメラがありません' }
            : { status: 200, apply: (reply) => {
              world.drafts.set(device, { photoId: String(reply.headers['x-photo-id']), machine: m, order, palletNo, camera });
            } };
        const reply = await this.send({
          method: 'POST', url: '/kiosk/jig-placement/capture', headers: this.kiosk(device),
          payload: { resourceCd: MACHINES[m], fhincd: ORDERS[order]!.fhincd, palletNo, barcode: ORDERS[order]!.barcode },
        }, expected, delivery);
        if (reply && reply.status < 400) {
          screen.photo = { id: String(reply.headers['x-photo-id']), expected: expectedIso };
          screen.draft = [];
        }
        return true;
      }
      case 'jDraw':
        if (!screen.editing || !screen.photo || !screen.types.length) return false;
        screen.draft.push({ type: screen.types[choice % screen.types.length]!, angle: [0, 90, 180, 270][Math.floor(choice / 3) % 4]! });
        return true;
      case 'jRemove':
        if (!screen.editing || !screen.photo || !screen.draft.length) return false;
        screen.draft.splice(choice % screen.draft.length, 1);
        return true;
      case 'jSave': {
        const { photo, draft, machine: m, palletNo, order } = screen;
        if (!screen.editing || order === null || !photo || !draft.length || !screen.plan.ok
          || !draft.every((s) => screen.types.includes(s.type))) return false;
        const key = planKey(m, order, palletNo);
        const taken = world.drafts.get(device);
        const old = world.plans.get(key);
        const slots = draft.map((s) => ({ ...s }));
        const expected = ((): Expected => {
          if (palletNo > palletCount(world, m)) return { status: 400, message: 'パレット番号が範囲外です' };
          if (!taken || taken.photoId !== photo.id || planKey(taken.machine, taken.order, taken.palletNo) !== key) {
            return { status: 409, message: '基準写真を撮り直してください' };
          }
          const camera = world.binding[m];
          if (camera !== taken.camera || !world.cameraEnabled[taken.camera]) return { status: 409, message: '段取場カメラが変更されました' };
          if (!slots.every((s) => world.types[s.type]!.enabled)) return { status: 400, message: '有効な治具を選んでください' };
          if ((old?.iso ?? null) !== photo.expected) return { status: 409, message: 'ほかの端末で配置が変わりました' };
          return { status: 204, apply: async () => {
            const row = await db.jigPlacement.findUnique({
              where: { fhincd_resourceCd_palletNo: { fhincd: ORDERS[order]!.fhincd, resourceCd: MACHINES[m]!, palletNo } },
            });
            const iso = row!.updatedAt.toISOString();
            expect(iso, '決まりD[保存で版が変わる]').not.toBe(old?.iso);
            world.plans.set(key, { camera: taken.camera, slots, iso, version: (old?.version ?? 0) + 1 });
            world.drafts.delete(device);
            stats.saves++;
          } };
        })();
        const reply = await this.send({
          method: 'PUT', url: '/kiosk/jig-placement/placement', headers: this.kiosk(device),
          payload: {
            resourceCd: MACHINES[m], fhincd: ORDERS[order]!.fhincd, palletNo, photoId: photo.id, expectedUpdatedAt: photo.expected,
            slots: draft.map((s, i) => ({ x: (i % 10) / 10, y: 0.1, width: 0.05, height: 0.2, angle: s.angle, jigTypeId: world.types[s.type]!.id })),
          },
        }, expected, delivery);
        // 成否にかかわらず配置を読み直す。成功した時だけ写真と枠を捨てて作業へ戻る。
        await this.loadPlan(device);
        if (reply && reply.status < 400) { resetDraft(); screen.editing = false; }
        return true;
      }
      default: return false;
    }
  }

  // ---- 管理画面 ----
  private async adminStep(kind: Kind, choice: number, delivery: Delivery): Promise<boolean> {
    const world = this.world;
    const screen = this.admin;
    const m = choice % MACHINES.length;
    const reload = () => {
      screen.hasImage = world.images.map((url) => url !== null);
      screen.types = world.types.length;
      screen.cameraEnabled = [...world.cameraEnabled];
    };
    /** 応答を受け取って成功した時だけ、画面は読み直す。 */
    const write = async (call: Omit<Call, 'headers'> & { headers?: Record<string, string> }, expected: Expected) => {
      const reply = await this.send({ ...call, headers: { ...adminHeaders, ...call.headers } }, expected, delivery);
      if (reply && reply.status < 400) reload();
      return true;
    };
    const illustration = `/tools/pallet-visualization/machines/${MACHINES[m]}/illustration`;
    switch (kind) {
      case 'aRefresh': {
        const reply = await this.send({ method: 'GET', url: '/jig-placement/admin/types', headers: adminHeaders }, { status: 200 }, 'ok');
        const own = reply!.body.filter((t: JigTypeState) => t.code.startsWith(PREFIX))
          .map((t: JigTypeState) => [t.id, t.code, t.name, t.enabled]);
        expect(own, '決まりL[治具の一覧]').toEqual([...world.types].sort((a, b) => (a.code < b.code ? -1 : 1)).map((t) => [t.id, t.code, t.name, t.enabled]));
        const cameras = await this.send({ method: 'GET', url: '/jig-placement/admin/cameras', headers: adminHeaders }, { status: 200 }, 'ok');
        expect(
          MACHINES.map((cd) => cameras!.body.find((row: { resourceCd: string }) => row.resourceCd === cd)?.cameraId ?? null),
          '決まりL[カメラの割り当て]',
        ).toEqual(world.binding.map((c) => (c == null ? null : cameraIds[c])));
        reload();
        return true;
      }
      case 'aType': {
        // 前の方の選択は新規、残りは画面に出ている治具の編集。
        const index = choice % 5 < 3 || !screen.types ? -1 : choice % screen.types;
        const code = `${PREFIX}-T${Math.floor(choice / 5) % 3}`;
        const name = `jig${choice % 7}`;
        const enabled = choice % 4 !== 0;
        const clash = world.types.some((t, i) => i !== index && t.code === code);
        // 画面は入力された通り送り、サーバーが大文字にそろえる。
        const payload = { code: code.toLowerCase(), name: ` ${name} `, enabled };
        return write(
          index < 0 ? { method: 'POST', url: '/jig-placement/admin/types', payload }
            : { method: 'PUT', url: `/jig-placement/admin/types/${world.types[index]!.id}`, payload },
          clash ? { status: 409, message: '同じ治具コードがあります' } : { status: index < 0 ? 201 : 200, apply: (reply) => {
            const saved = { id: reply.body.id as string, code, name, enabled };
            if (index < 0) world.types.push(saved);
            else world.types[index] = saved;
            stats.saves++;
          } });
      }
      case 'aCamera': {
        const camera = Math.floor(choice / 2) % 2;
        if (!screen.cameraEnabled[camera]) return false;
        return write(
          { method: 'PUT', url: '/jig-placement/admin/cameras', payload: { resourceCd: MACHINES[m], cameraId: cameraIds[camera] } },
          world.cameraEnabled[camera] ? { status: 200, apply: () => { world.binding[m] = camera; stats.saves++; } }
            : { status: 400, message: '有効なカメラを指定してください' });
      }
      case 'aCameraEnable': {
        const camera = choice % 2;
        world.cameraEnabled[camera] = !world.cameraEnabled[camera];
        await db.palletTrackingCamera.update({ where: { id: cameraIds[camera] }, data: { enabled: world.cameraEnabled[camera] } });
        return true;
      }
      case 'aCount': {
        const next = COUNT_CHOICES[Math.floor(choice / 2) % COUNT_CHOICES.length]!;
        const over = Math.max(0, ...[...world.items[m]!].filter(([no, items]) => no > next && items.length).map(([no]) => no));
        return write(
          { method: 'PATCH', url: `/tools/pallet-visualization/machines/${MACHINES[m]}/pallet-count`, payload: { palletCount: next } },
          over ? { status: 400, message: `パレット${over}以降に登録があるため、台数を${next}未満にできません` }
            : { status: 200, apply: () => { world.counts[m] = next; stats.saves++; } });
      }
      case 'aUpload': {
        const boundary = '----opseq';
        const payload = Buffer.concat([
          Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
          jpeg, Buffer.from(`\r\n--${boundary}--\r\n`),
        ]);
        return write(
          { method: 'POST', url: illustration, payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } },
          { status: 200, apply: (reply) => {
            world.images[m] = reply.body.illustrationUrl;
            world.counts[m] = palletCount(world, m);
            record(world, m, Action.UPSERT_ILLUSTRATION);
            stats.saves++;
          } });
      }
      case 'aRemoveImage': {
        if (!screen.hasImage[m]) return false;
        return write({ method: 'DELETE', url: illustration }, { status: 204, apply: () => {
          // 台数か画像を一度でも保存した加工機だけ、削除の記録が残る。
          if (world.counts[m] === undefined) return;
          if (world.images[m] === null) count(stats.known, '画像が無いのに削除の記録が残る');
          world.images[m] = null;
          record(world, m, Action.DELETE_ILLUSTRATION);
          stats.saves++;
        } });
      }
      default: return false;
    }
  }

  /** 保存されている内容が、模型と一致する。 */
  private async verify() {
    const world = this.world;
    const where = { resourceCd: { in: MACHINES } };
    const index = (cd: string) => MACHINES.indexOf(cd);
    const [items, illustrations, events, plans, drafts, bindings, types] = await Promise.all([
      db.machinePalletItem.findMany({ where, orderBy: [{ resourceCd: 'asc' }, { palletNo: 'asc' }, { displayOrder: 'asc' }] }),
      db.palletMachineIllustration.findMany({ where }),
      db.machinePalletEvent.groupBy({ by: ['resourceCd', 'actionType'], where, _count: { _all: true } }),
      db.jigPlacement.findMany({ where, include: { slots: { orderBy: { position: 'asc' } } } }),
      db.jigPlacementDraft.findMany({ where: { clientDeviceId: { in: devices.map((d) => d.id) } } }),
      db.jigSetupCamera.findMany({ where }),
      db.jigType.findMany({ where: { code: { startsWith: PREFIX } }, orderBy: { code: 'asc' } }),
    ]);
    const actual = {
      items: items.map((i) => [index(i.resourceCd), i.palletNo, i.id, i.fhincd]),
      illustrations: MACHINES.map((cd) => {
        const row = illustrations.find((i) => i.resourceCd === cd);
        return row ? [row.palletCount, row.imageRelativeUrl] : null;
      }),
      events: events.map((e) => `${index(e.resourceCd)} ${e.actionType} ${e._count._all}`).sort(),
      plans: plans.map((p) => [planKey(index(p.resourceCd), ORDERS.findIndex((o) => o.fhincd === p.fhincd), p.palletNo),
        cameraIds.indexOf(p.cameraId), p.updatedAt.toISOString(), p.slots.map((s) => [s.jigTypeId, s.angle])]).sort(),
      drafts: drafts.map((d) => [devices.findIndex((x) => x.id === d.clientDeviceId), d.photoId, cameraIds.indexOf(d.cameraId), d.palletNo]).sort(),
      bindings: MACHINES.map((cd) => { const row = bindings.find((b) => b.resourceCd === cd); return row ? cameraIds.indexOf(row.cameraId) : null; }),
      types: types.map((t) => [t.id, t.code, t.name, t.enabled]),
    };
    const expected = {
      items: world.items.flatMap((pallets, m) => [...pallets].sort(([a], [b]) => a - b)
        .flatMap(([no, list]) => list.map((i) => [m, no, i.id, ORDERS[i.order]!.fhincd]))),
      illustrations: MACHINES.map((_, m) => (world.counts[m] === undefined ? null : [world.counts[m], world.images[m]])),
      events: world.events.flatMap((byAction, m) => Object.entries(byAction).map(([a, n]) => `${m} ${a} ${n}`)).sort(),
      plans: [...world.plans].map(([key, p]) => [key, p.camera, p.iso, p.slots.map((s) => [world.types[s.type]!.id, s.angle])]).sort(),
      drafts: [...world.drafts].map(([device, d]) => [device, d.photoId, d.camera, d.palletNo]).sort(),
      bindings: world.binding,
      types: [...world.types].sort((a, b) => (a.code < b.code ? -1 : 1)).map((t) => [t.id, t.code, t.name, t.enabled]),
    };
    expect(actual, '決まりD[受け付けた通りにだけ変わる]').toEqual(expected);
    for (const url of world.images) {
      if (url) expect((await app.inject({ method: 'GET', url })).statusCode, '決まりL[登録した画像は取得できる]').toBe(200);
    }
  }

  async step([kind, values]: Step) {
    this.executed.push([kind, values]);
    this.clock++;
    const [who = 0, n = 0] = values;
    const device = who % 2;
    const choice = n % 100;
    const delivery = DELIVERIES[Math.floor(n / 100) % DELIVERIES.length]!;
    const done = kind.startsWith('p') ? await this.palletStep(kind, device, choice, delivery)
      : kind.startsWith('j') ? await this.jigStep(kind, device, choice, delivery)
        : await this.adminStep(kind, choice, delivery);
    this.outcomes += done ? 'o' : '-';
    if (done) {
      count(stats.commands, kind);
      await this.verify();
    }
  }
}

/** 自分で作った行だけを消す（種の行と予定は残す）。 */
async function clearRun() {
  const where = { resourceCd: { in: MACHINES } };
  await db.machinePalletEvent.deleteMany({ where });
  await db.machinePalletItem.deleteMany({ where });
  await db.palletMachineIllustration.deleteMany({ where });
  await db.jigPlacement.deleteMany({ where });
  await db.jigPlacementDraft.deleteMany({ where: { clientDeviceId: { in: devices.map((d) => d.id) } } });
  await db.jigSetupCamera.deleteMany({ where });
  await db.jigType.deleteMany({ where: { code: { startsWith: PREFIX } } });
  await db.palletTrackingCamera.updateMany({ where: { id: { in: cameraIds } }, data: { enabled: true } });
}

async function play(run: (terminals: Terminals) => Promise<void>) {
  await clearRun();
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

// 途中の状態から始める段。後ろほど用意が多い。
const SETUP: Step[] = [
  ['aType', [0, 1]], ['aType', [0, 6]], ['aCamera', [0, 0]], ['aCamera', [0, 3]],
];
const FILLED: Step[] = [...SETUP, ['pScan', [0, 0]], ['pScan', [0, 1]], ['pRefresh', [1, 0]]];
const REGISTERING: Step[] = [...FILLED, ['jScan', [0, 0]], ['jMode', [0, 0]], ['jCapture', [0, 0]], ['jDraw', [0, 0]]];
// 2台が同じ配置を撮り終えた段。
const TWO_PHOTOS: Step[] = [
  ...REGISTERING, ['jScan', [1, 0]], ['jMode', [1, 0]], ['jCapture', [1, 0]], ['jDraw', [1, 1]],
];
const STAGES: Step[][] = [[], SETUP, FILLED, REGISTERING, TWO_PHOTOS];

const FIXED: [name: string, steps: Step[], outcomes: string, statuses: number[], known?: string][] = [
  ['追加・上書き・外す・全削除', [
    ['pScan', [0, 0]], ['pScan', [0, 1]], ['pSelect', [0, 0]], ['pScan', [0, 1]], ['pSelect', [0, 1]], ['pDelete', [0, 0]], ['pClear', [0, 0]],
  ], 'ooooooo', [200, 200, 200, 204, 204]],
  ['応答を失った追加の送り直しは、別の端末が外した後でも増えない', [
    ['pScan', [0, LOST_REPLY]], ['pRefresh', [1, 0]], ['pSelect', [1, 0]], ['pDelete', [1, 0]], ['pFlush', [0, 0]],
  ], 'ooooo', [200, 204, 200]],
  ['全削除の後に、届かなかった追加が入る', [
    ['pScan', [0, LOST_REQUEST]], ['pClear', [1, 0]], ['pFlush', [0, 0]],
  ], 'ooo', [0, 204, 200], '全削除の後に未送信の追加が届く'],
  ['届かなかった上書きが、後の上書きを戻す', [
    ['pScan', [0, 0]], ['pRefresh', [1, 0]], ['pSelect', [0, 0]], ['pScan', [0, LOST_REQUEST + 1]],
    ['pSelect', [1, 0]], ['pScan', [1, 0]], ['pFlush', [0, 0]],
  ], 'ooooooo', [200, 0, 200, 200], '未送信の上書きが後の上書きを戻す'],
  ['外された項目を選んだままの読み取りは断られる', [
    ['pScan', [0, 0]], ['pRefresh', [1, 0]], ['pSelect', [1, 0]], ['pSelect', [0, 0]], ['pDelete', [0, 0]], ['pScan', [1, 0]],
  ], 'oooooo', [200, 204, 404]],
  ['通信断の間の読み取りは1件だけ持ち、戻ると送る', [
    ['pOnline', [0, 0]], ['pScan', [0, 0]], ['pScan', [0, 1]], ['pReopen', [0, 0]], ['pOnline', [0, 0]],
  ], 'oo--o', [200]],
  ['台数を減らした後の古い画面', [
    ['pPallet', [0, 2]], ['aCount', [0, 0]], ['pClear', [0, 0]], ['pScan', [0, 0]],
  ], 'oooo', [200, 400, 400]],
  ['登録のあるパレットより少ない台数にはできない', [
    ['pPallet', [0, 1]], ['pScan', [0, 0]], ['aCount', [0, 0]],
  ], 'ooo', [200, 400]],
  ['治具の登録、上書き、応答を失った保存の押し直し', [
    ...REGISTERING, ['jSave', [0, LOST_REPLY]], ['jSave', [0, 0]], ['jCapture', [0, 0]], ['jDraw', [0, 1]], ['jSave', [0, 0]], ['jRefresh', [0, 0]],
  ], 'ooooooooooooooooo', [201, 201, 200, 200, 200, 200, 200, 200, 204, 409, 200, 204]],
  ['ほかの端末が先に保存した', [
    ...REGISTERING, ['jScan', [1, 0]], ['jMode', [1, 0]], ['jCapture', [1, 0]], ['jDraw', [1, 0]],
    ['jSave', [1, 0]], ['jSave', [0, 0]],
  ], 'ooooooooooooooooo', [201, 201, 200, 200, 200, 200, 200, 200, 200, 200, 204, 409]],
  ['撮影の後にカメラを差し替える・治具を無効にする', [
    ...REGISTERING, ['aCamera', [0, 2]], ['jSave', [0, 0]], ['aCamera', [0, 0]], ['aType', [0, 44]], ['jSave', [0, 0]],
  ], 'oooooooooooooooo', [201, 201, 200, 200, 200, 200, 200, 200, 200, 409, 200, 200, 400]],
  ['古い管理画面から画像をもう一度消す', [
    ['aUpload', [0, 0]], ['aRemoveImage', [0, LOST_REPLY]], ['aRemoveImage', [0, 0]],
  ], 'ooo', [200, 204, 204], '画像が無いのに削除の記録が残る'],
];

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('パレット（治具配置）の操作の並び', () => {
  const originalEnv = { ...process.env };
  const scheduleRowIds: string[] = [];
  let storage = '';
  let camera: Server;
  let adminId = '';

  beforeAll(async () => {
    storage = await mkdtemp(path.join(tmpdir(), 'jig-opseq-'));
    process.env.DATABASE_URL = url;
    process.env.PHOTO_STORAGE_DIR = storage;
    process.env.FILE_STORAGE_ROOT = storage;
    jpeg = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#808080' } }).jpeg().toBuffer();
    camera = createServer((_request, response) => { response.setHeader('content-type', 'image/jpeg'); response.end(jpeg); });
    await new Promise<void>((resolve) => camera.listen(0, '127.0.0.1', resolve));

    ({ prisma: db } = await import('../../lib/prisma.js'));
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerJigPlacementRoutes } = await import('../jig-placement.js');
    const { registerKioskPalletVisualizationRoutes } = await import('../kiosk/pallet-visualization.js');
    const { requireClientDevice } = await import('../kiosk/shared.js');
    const { registerToolsPalletVisualizationRoutes } = await import('../tools/pallet-visualization.js');
    const { registerPalletMachineIllustrationStorageRoutes } = await import('../storage/pallet-machine-illustrations.js');
    const { PRODUCTION_SCHEDULE_DASHBOARD_ID } = await import('../../services/production-schedule/constants.js');
    const { encryptCameraAddress } = await import('../../services/pallet-tracking/camera-address-crypto.js');
    const { PalletMachineIllustrationStorage } = await import('../../lib/pallet-machine-illustration-storage.js');
    ({ DEFAULT_MACHINE_PALLET_COUNT: defaultPalletCount } = await import('../../services/pallet-visualization/pallet-count-bounds.js'));
    const helpers = await import('./helpers.js');
    await PalletMachineIllustrationStorage.initialize();

    app = Fastify();
    registerErrorHandler(app);
    await app.register(multipart);
    await app.register(async (api) => {
      registerJigPlacementRoutes(api);
      await registerKioskPalletVisualizationRoutes(api, { requireClientDevice });
      await api.register(async (tools) => registerToolsPalletVisualizationRoutes(tools), { prefix: '/tools' });
      registerPalletMachineIllustrationStorageRoutes(api);
    }, { prefix: '/api' });

    const admin = await helpers.createTestUser('ADMIN');
    adminId = admin.user.id;
    adminHeaders = helpers.createAuthHeader(admin.token);
    for (const device of [0, 1]) devices.push(await helpers.createTestClientDevice(`${PREFIX}-client-${device}`));
    for (const resourceCd of MACHINES) {
      await db.productionScheduleResourceMaster.create({
        data: { resourceCd, resourceName: `test ${resourceCd}`, resourceClassCd: 'T', resourceGroupCd: 'T' },
      });
    }
    for (const index of [0, 1]) {
      cameraIds.push((await db.palletTrackingCamera.create({ data: {
        name: `${PREFIX}-camera-${index}`, sourceKind: PalletTrackingSourceKind.http_jpeg,
        addressCiphertext: encryptCameraAddress(`http://127.0.0.1:${(camera.address() as AddressInfo).port}/${index}`),
      } })).id);
    }
    await db.csvDashboard.upsert({
      where: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID }, update: {},
      create: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID, name: 'test production schedule', columnDefinitions: {}, templateConfig: {} },
    });
    for (const order of ORDERS) {
      scheduleRowIds.push((await db.csvDashboardRow.create({ data: {
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, occurredAt: new Date(),
        rowData: {
          ProductNo: order.barcode, FSEIBAN: order.fseiban, FHINCD: order.fhincd, FHINMEI: order.fhinmei,
          FSIGENCD: MACHINES[order.machine]!, FKOJUN: order.processOrder,
        },
      } })).id);
    }
  }, 60000);

  afterAll(async () => {
    if (db) {
      await clearRun();
      await db.csvDashboardRow.deleteMany({ where: { id: { in: scheduleRowIds } } });
      await db.productionScheduleResourceMaster.deleteMany({ where: { resourceCd: { in: MACHINES } } });
      await db.palletTrackingCamera.deleteMany({ where: { id: { in: cameraIds } } });
      await db.clientDevice.deleteMany({ where: { id: { in: devices.map((d) => d.id) } } });
      if (adminId) await db.user.delete({ where: { id: adminId } });
    }
    await app?.close();
    camera?.close();
    await db?.$disconnect();
    for (const key of ['DATABASE_URL', 'PHOTO_STORAGE_DIR', 'FILE_STORAGE_ROOT']) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    if (storage) await rm(storage, { recursive: true, force: true });
  }, 120000);

  it.skipIf(REPLAY).each(FIXED)('決まった手順: %s', async (_name, steps, outcomes, statuses, known = '') => {
    const before = stats.known[known] ?? 0;
    const terminals = await play(async (t) => { for (const step of steps) await t.step(step); });
    expect(terminals.outcomes).toEqual(outcomes);
    expect(terminals.statusLog).toEqual(statuses);
    if (known) expect((stats.known[known] ?? 0) - before).toBeGreaterThan(0);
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
        fc.nat(STAGES.length - 1), fc.commands(commandArbitraries, { maxCommands: MAX_COMMANDS, size: 'max' }),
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
        }).then(() => undefined)),
      { numRuns: RUNS, seed: SEED, interruptAfterTimeLimit: TIME_LIMIT_MS, markInterruptAsFailure: false, endOnFailure: false });
    } finally {
      await (active as Promise<void> | undefined)?.catch(() => undefined);
      console.log(`パレット（治具配置）: ${stats.runs} 通り、成功した変更 ${stats.saves}、操作 ${JSON.stringify(stats.commands)}、断り ${JSON.stringify(stats.refused)}、既知 ${JSON.stringify(stats.known)}`);
      emit({
        type: 'random', seed: SEED, runs: stats.runs, saves: stats.saves, commands: stats.commands,
        interrupted: Date.now() - started >= TIME_LIMIT_MS,
        failure: last ? { ...describeFailure(last.error), steps: last.steps } : null,
        error: other ? (other instanceof Error ? other.message : String(other)).slice(0, 600) : null,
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
