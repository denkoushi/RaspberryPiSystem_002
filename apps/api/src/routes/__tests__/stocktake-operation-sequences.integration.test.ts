/**
 * 棚卸の記録を、本物の API と DB で3台の端末(0と2はスマホ、1はタブレット)と管理画面から組み合わせて流す。
 * 画面は、覚える内容(一覧の写し。開き直すまで古いまま)と送る内容を写した模型(React なので動かさない)。
 * - スマホ: /kiosk/mobile-placement/stocktake(記録を作る・票を読む・部品と棚を決める・個数・写真・票・消す)
 * - タブレット: 閲覧画面の棚卸(同じ操作と、配膳した品の「対象」の切り替え、有効の切り替え)
 * - 管理画面: /admin/stocktake の CSV の取り込みと全件削除
 * 画面は自動で送り直さず、冪等キーもない。通信を失った後は、利用者が同じボタンを押し直す(同じ要求をもう一度送る)。
 * 「対象」を外す要求は棚を指定しないので、古い写しから押すと、別の棚へ移された空の記録も消す。今の作りとしてそのまま期待する。
 * 棚なしで記録を作る要求は、返事を失って押し直すと2件になる。今の作りとしてそのまま期待する。
 * 画面にない送り方: 作り分けた形はない。ただし手順の作り方の都合で、押し直しは間に別の端末の操作や
 * 同じ端末の一覧の開き直しを挟んでも起きる。
 * まだ確かめていない範囲: 生産日程のある部品(製造オーダー番号の移動票・購買の票の照合、XLSX の取り込み)、
 * 配膳の分岐の記録、PDF のメール送信、CSV の行の入力間違い(重複を除く)、棚の無効・未登録、写真の形式と大きさの拒否、
 * 本当に同時に届く要求(1件ずつ順に届く)、画面の React の動き。
 * 全件削除と「有効」は DB 全体に効くので、ほかの棚卸の試験と同じ DB で並行して流さない(手元は直列、CI は作業者ごとの DB)。
 */
import { randomUUID } from 'node:crypto';

import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import * as fc from 'fast-check';
import type { AsyncCommand } from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

const positive = (value: string | undefined, fallback: number) =>
  Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
const SEED = positive(process.env.STOCKTAKE_SEQUENCE_SEED, 20270101);
const RUNS = positive(process.env.STOCKTAKE_SEQUENCE_RUNS, 100);
const MAX_COMMANDS = 25;
const TIME_LIMIT_MS = positive(process.env.STOCKTAKE_SEQUENCE_TIME_LIMIT_MS, 240_000);
type Step = [kind: Kind, values: number[]];
const REPLAY: { id: string; steps: Step[] }[] | undefined = process.env.STOCKTAKE_SEQUENCE_REPLAY
  ? JSON.parse(process.env.STOCKTAKE_SEQUENCE_REPLAY) : undefined;

// 同じ DB を使うので、自分の行だけを作り、自分の行だけを消す(全件削除の操作を除く)。
const PREFIX = `SK${process.pid.toString(36)}X${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
/** 製番はハイフンなし。現品票は「製番-品番」。 */
const SEIBAN = PREFIX;
/** PA-002 は PA の数字の枝番。NO はどこにもない品番。 */
const PARTS = ['PA', 'PB', 'PA-002', 'NO'] as const;
const SHELVES = [`${PREFIX}-S0`, `${PREFIX}-S1`];
const shelfLabel = (code: string) => code === SHELVES[0] ? `${PREFIX}の棚` : code;
/** 配膳した品(「対象」ボタンが出る行)。 */
const PLACED = [{ part: 'PA', shelf: SHELVES[0]! }, { part: 'PA', shelf: SHELVES[1]! }, { part: 'PB', shelf: SHELVES[0]! }];
const HAIZEN = { partName: '配膳品', machineName: '配膳機', quantity: 7 };
const DELIVERY = ['ok', 'ok', 'ok', 'lost-request', 'lost-reply'] as const;
type Delivery = typeof DELIVERY[number];
const TABLET = 1;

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
const devices: { id: string; apiKey: string }[] = [];
let admin: { id: string; token: string };

type SlipKind = 'transfer' | 'actual';
type Slip = { kind: SlipKind; raw: string };
/** 記録の、あるべき姿。 */
type Rec = {
  id: string; createdAt: number; part: string | null; partName: string | null; machineName: string | null; quantity: number | null;
  sortOrder: number; listed: boolean; shelf: string | null; count: number | null;
  transfer: string | null; actual: string | null; transferMatch: boolean | null; actualMatch: boolean | null;
  photos: Record<number, number>;
};
type Fields = Partial<Pick<Rec, 'partName' | 'machineName' | 'quantity' | 'sortOrder' | 'listed'>>;
type ImportRow = { part: string; version: number };
type Request =
  | { op: 'create'; part?: string; shelf?: string; slip?: Slip }
  | { op: 'part'; id: string; part: string }
  | { op: 'shelf'; id: string; shelf: string }
  | { op: 'count'; id: string; value: number | null }
  | { op: 'photo'; id: string; slot: number; variant: number }
  | { op: 'slip'; id: string; slip: Slip; onlyIfEmpty?: boolean }
  | { op: 'delete'; id: string; ifBlank?: boolean }
  | { op: 'import'; rows: ImportRow[] }
  | { op: 'clear' }
  | { op: 'enabled'; value: boolean };
type Expected = { status: number; message?: string; id?: string | null; body?: object; apply?: (id: string) => void };
type Terminal = { list: Rec[]; retry?: Request };
type Reply = { status: number; json: any };

/** 数字の枝番を除いた品番。同じ部品とみなす範囲。 */
const base = (part: string) => part.replace(/-\d+$/, '');
const samePart = (list: Rec[], part: string) => {
  const exact = list.filter((r) => r.part === part);
  return exact.length ? exact : list.filter((r) => r.part !== null && base(r.part) === base(part));
};
const blank = (r: Rec) => r.count === null && r.transfer === null && r.actual === null && !Object.keys(r.photos).length;
const slipMatch = (kind: SlipKind, raw: string, part: string | null) => {
  // 移動票は製造オーダー番号なので、日程のないこの試験では照合できない。
  if (!part || kind === 'transfer' || !raw.startsWith(`${SEIBAN}-`)) return null;
  return raw === `${SEIBAN}-${part}`;
};
const combined = (r: Rec) => {
  const matches = [...(r.transfer ? [r.transferMatch] : []), ...(r.actual ? [r.actualMatch] : [])];
  if (matches.includes(false)) return false;
  return matches.length > 0 && matches.every((m) => m === true) ? true : null;
};
const complete = (r: Rec) => Boolean(r.part && r.shelf) && r.count !== null
  && [1, 2, 3].every((slot) => slot in r.photos) && combined(r) !== false;
/** 画面に返る1件の内容。 */
const shape = (r: Rec) => ({
  id: r.id, machineName: r.machineName, fseiban: r.part ? SEIBAN : null, partName: r.partName, quantity: r.quantity,
  countedQuantity: r.count, listed: r.listed, fhincd: r.part, sortOrder: r.sortOrder, shelfCodeRaw: r.shelf,
  shelfName: r.shelf ? shelfLabel(r.shelf) : null, linked: r.shelf !== null,
  transferOrderBarcodeRaw: r.transfer, actualSlipRaw: r.actual, transferSlipMatch: r.transferMatch,
  actualSlipMatch: r.actualMatch, slipMatch: combined(r), slipped: Boolean(r.transfer || r.actual),
  photos: Object.keys(r.photos).map(Number).sort()
});
const shapeOf = (dto: any) => ({
  id: dto.id, machineName: dto.machineName, fseiban: dto.fseiban, partName: dto.partName, quantity: dto.quantity,
  countedQuantity: dto.countedQuantity, listed: dto.listed, fhincd: dto.fhincd, sortOrder: dto.sortOrder,
  shelfCodeRaw: dto.shelfCodeRaw, shelfName: dto.shelfName, linked: dto.shelfLinkedAt !== null,
  transferOrderBarcodeRaw: dto.transferOrderBarcodeRaw, actualSlipRaw: dto.actualSlipRaw,
  transferSlipMatch: dto.transferSlipMatch, actualSlipMatch: dto.actualSlipMatch, slipMatch: dto.slipMatch,
  slipped: dto.slipLinkedAt !== null, photos: dto.photos.map((p: { slot: number }) => p.slot)
});
const jpeg = (variant: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, variant, 0xff, 0xd9]);
const copy = (r: Rec): Rec => ({ ...r, photos: { ...r.photos } });

const ownRows = () => db.stocktakeTarget.findMany({
  where: { OR: [{ fseiban: SEIBAN }, { updatedByClientDeviceId: { in: devices.map((d) => d.id) } }] },
  include: { photos: true }
});
/** 入力済みの内容。消す以外の操作で、ほかの記録の内容は変わらない。 */
const evidence = async () => new Map((await ownRows()).flatMap((r) =>
  r.countedQuantity === null && !r.transferOrderBarcodeRaw && !r.actualSlipRaw && !r.photos.length ? []
    : [[r.id, JSON.stringify([r.countedQuantity, r.transferOrderBarcodeRaw, r.actualSlipRaw,
      r.photos.map((p) => [p.slot, p.bytes[4]]).sort()])] as const]));

class Terminals {
  readonly executed: Step[] = [];
  private readonly terminals: Terminal[] = [0, 1, 2].map(() => ({ list: [] }));
  private readonly records = new Map<string, Rec>();
  private enabled = true;

  /** 一覧の順。 */
  private ordered() {
    return [...this.records.values()].sort((a, b) =>
      Number(b.listed) - Number(a.listed) || a.sortOrder - b.sortOrder || a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  }

  /** 日程にない部品は、記録にある値を使う。 */
  private known(part: string): { partName: string | null; machineName: string | null } | undefined {
    const found = this.ordered().find((r) => r.part === part);
    return found && { partName: found.partName, machineName: found.machineName };
  }

  private listFields(part: string): Fields {
    const found = samePart(this.ordered().filter((r) => r.listed), part)[0];
    if (!found) return { listed: false };
    const { partName, machineName, quantity, sortOrder } = found;
    return { partName, machineName, quantity, sortOrder, listed: true };
  }

  /** 同じ部品の空の記録を合流させる。同じ棚に入力ありの記録があれば 'duplicate'。 */
  private merge(id: string, part: string, shelf: string | null) {
    const others = this.ordered().filter((r) => r.id !== id && (r.shelf === null || r.shelf === shelf)
      && r.part !== null && base(r.part) === base(part));
    if (shelf !== null && others.some((r) => r.shelf === shelf && !blank(r))) return 'duplicate' as const;
    const blanks = others.filter(blank);
    const fields = blanks.length ? this.listFields(part) : null;
    return { fields, remove: () => blanks.forEach((r) => this.records.delete(r.id)) };
  }

  private add(data: Partial<Rec>) {
    return (id: string) => {
      this.records.set(id, {
        id, createdAt: Number.MAX_SAFE_INTEGER, part: null, partName: null, machineName: null, quantity: null, sortOrder: 1_000_000,
        listed: false, shelf: null, count: null, transfer: null, actual: null, transferMatch: null, actualMatch: null,
        photos: {}, ...data
      });
    };
  }

  private slipData(part: string | null, { kind, raw }: Slip): Partial<Rec> {
    return kind === 'transfer'
      ? { transfer: raw, transferMatch: slipMatch(kind, raw, part) }
      : { actual: raw, actualMatch: slipMatch(kind, raw, part) };
  }

  /** サーバーが返すべき内容。 */
  private expectation(request: Request): Expected {
    const refuse = (status: number, message?: string) => ({ status, message });
    const dup = refuse(409, '同じ棚にこの部品の記録があります。どちらかを消してください');
    const noPart = refuse(404, '生産日程に見つかりません');

    if (request.op === 'enabled') {
      return { status: 200, body: { enabled: request.value }, apply: () => { this.enabled = request.value; } };
    }
    if (request.op === 'import') {
      const seen = new Set<string>();
      const errors: { line: number; reason: string }[] = [];
      const valid = request.rows.flatMap((row, sortOrder) => {
        if (seen.has(base(row.part))) {
          errors.push({ line: sortOrder + 2, reason: '同じ製番・品番の行がすでにあります' });
          return [];
        }
        seen.add(base(row.part));
        return [{ ...row, sortOrder }];
      });
      const added = valid.filter((row) => !samePart([...this.records.values()], row.part).length).length;
      return { status: 200, body: { added, updated: valid.length - added, errors }, apply: () => {
        for (const row of valid) {
          const data = {
            partName: `品${row.part}${row.version}`, machineName: `機${row.version}`, quantity: row.version,
            sortOrder: row.sortOrder, listed: true
          };
          const matching = samePart(this.ordered(), row.part);
          if (matching.length) matching.forEach((r) => Object.assign(r, data));
          else this.add({ ...data, part: row.part })(randomUUID());
        }
      } };
    }
    if (request.op === 'clear') {
      const removed = [...this.records.values()].filter((r) => r.shelf === null && blank(r));
      const unlisted = [...this.records.values()].filter((r) => r.listed && !removed.includes(r));
      return { status: 200, body: { deleted: removed.length, unlisted: unlisted.length }, apply: () => {
        removed.forEach((r) => this.records.delete(r.id));
        unlisted.forEach((r) => { r.listed = false; });
      } };
    }
    if (request.op === 'create') {
      const { part, shelf, slip } = request;
      if (part && shelf) {
        const existing = samePart(this.ordered().filter((r) => r.shelf === shelf), part)[0];
        if (existing) return { status: 200, id: existing.id };
        const found = this.known(part)
          ?? (PLACED.some((p) => p.part === part && p.shelf === shelf) ? HAIZEN : undefined);
        const unlinked = samePart(this.ordered().filter((r) => r.shelf === null), part)[0];
        if (unlinked) return { status: 200, id: unlinked.id, apply: () => { unlinked.shelf = shelf; } };
        if (!found) return noPart;
        return { status: 201, id: null, apply: this.add({
          part, ...found, ...(slip ? this.slipData(part, slip) : {}), ...this.listFields(part), listed: false, shelf
        }) };
      }
      const found = part ? this.known(part) : {};
      if (!found) return noPart;
      return { status: 201, id: null, apply: this.add({
        part: part ?? null, ...found, ...(slip ? this.slipData(part ?? null, slip) : {}), ...(part ? this.listFields(part) : {})
      }) };
    }

    const record = this.records.get(request.id);
    if (request.op === 'delete') {
      if (!record) return refuse(404, '記録が見つかりません');
      const remove = { status: 204, apply: () => { this.records.delete(record.id); } };
      if (!request.ifBlank) return remove;
      if (blank(record) && !record.listed) return remove;
      // 取り込んだ対象は残し、棚だけを外す。
      if (blank(record)) return { status: 204, apply: () => { record.shelf = null; } };
      return refuse(409, '入力済みの記録は外せません');
    }
    if (!record) return refuse(404);
    const saved = (apply: () => void): Expected => ({ status: 200, id: record.id, apply });
    if (request.op === 'count') return saved(() => { record.count = request.value; });
    if (request.op === 'photo') return saved(() => { record.photos[request.slot] = request.variant; });
    if (request.op === 'slip') {
      const field = request.slip.kind === 'transfer' ? record.transfer : record.actual;
      if (request.onlyIfEmpty && field) return { status: 200, id: record.id };
      return saved(() => { Object.assign(record, this.slipData(record.part, request.slip)); });
    }
    if (request.op === 'shelf') {
      if (!record.part) return saved(() => { record.shelf = request.shelf; });
      const merged = this.merge(record.id, record.part, request.shelf);
      if (merged === 'duplicate') return dup;
      return saved(() => { merged.remove(); Object.assign(record, merged.fields, { shelf: request.shelf }); });
    }
    const found = this.known(request.part);
    if (!found) return noPart;
    const merged = this.merge(record.id, request.part, record.shelf);
    if (merged === 'duplicate') return dup;
    if (record.part) return refuse(409, '部品か票が更新されました。もう一度お試しください');
    return saved(() => {
      const fields = merged.fields ?? this.listFields(request.part);
      merged.remove();
      Object.assign(record, { part: request.part, ...found }, fields, {
        transferMatch: record.transfer ? slipMatch('transfer', record.transfer, request.part) : null,
        actualMatch: record.actual ? slipMatch('actual', record.actual, request.part) : null
      });
    });
  }

  private async send(dev: number, request: Request): Promise<Reply> {
    const url = '/api/mobile-placement/stocktake';
    const terminal = { 'x-client-key': devices[dev]!.apiKey };
    const auth = { Authorization: `Bearer ${admin.token}` };
    const call = async (method: 'POST' | 'PUT' | 'DELETE', path: string, payload?: object | string, headers: object = terminal) => {
      const res = await app.inject({ method, url: path, headers: headers as Record<string, string>, payload });
      return { status: res.statusCode, json: res.body ? res.json() : undefined };
    };
    switch (request.op) {
      case 'create': {
        const { part, shelf, slip } = request;
        return call('POST', `${url}/targets`, {
          ...(part ? { fseiban: SEIBAN, fhincd: part } : {}), ...(slip ? { slip } : {}), ...(shelf ? { shelfCodeRaw: shelf } : {})
        });
      }
      case 'part': return call('PUT', `${url}/targets/${request.id}/part`, { fseiban: SEIBAN, fhincd: request.part });
      case 'shelf': return call('PUT', `${url}/targets/${request.id}/shelf`, { shelfCodeRaw: request.shelf });
      case 'count': return call('PUT', `${url}/targets/${request.id}/count`, { countedQuantity: request.value });
      case 'photo': return call('PUT', `${url}/targets/${request.id}/photos/${request.slot}`,
        { contentType: 'image/jpeg', dataBase64: jpeg(request.variant).toString('base64') });
      case 'slip': return call('PUT', `${url}/targets/${request.id}/slip`,
        { ...request.slip, ...(request.onlyIfEmpty ? { onlyIfEmpty: true } : {}) });
      case 'delete': return call('DELETE', `${url}/targets/${request.id}${request.ifBlank ? '?ifBlank=true' : ''}`);
      case 'enabled': return call('PUT', `${url}/enabled`, { enabled: request.value });
      case 'clear': return call('DELETE', '/api/admin/stocktake/targets', undefined, auth);
      case 'import': {
        const csv = ['機種名,製番,品名,個数,品番', ...request.rows.map((r) =>
          `機${r.version},${SEIBAN},品${r.part}${r.version},${r.version},${r.part}`)].join('\r\n');
        const boundary = 'stocktake-sequence';
        return call('POST', '/api/admin/stocktake/import',
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="t.csv"\r\nContent-Type: text/csv\r\n\r\n${csv}\r\n--${boundary}--\r\n`,
          { ...auth, 'content-type': `multipart/form-data; boundary=${boundary}` });
      }
    }
  }

  /** 要求を1回届けて、返事と DB をあるべき姿と比べる。 */
  private async deliver(dev: number, request: Request): Promise<Reply> {
    // 全件削除はほかの行にも効くので、その分を先に数える。
    const foreign = request.op === 'clear' ? await this.foreignForClear() : { deleted: 0, unlisted: 0 };
    const expected = this.expectation(request);
    const before = await evidence();
    const reply = await this.send(dev, request);
    this.statusLog.push(reply.status);
    const told = `${JSON.stringify(request)} 端末${dev} → ${reply.status} ${reply.json?.message ?? ''}`;
    if (reply.status >= 500) throw new Error(`決まりZ[サーバーの失敗を返さない]: ${told}`);
    if (reply.status !== expected.status || (expected.message && reply.json.message !== expected.message)) {
      throw new Error(`決まりR[断る理由がある時だけ、その理由で断る]: ${told} (期待 ${expected.status} ${expected.message ?? ''})`);
    }
    if (reply.status < 300) {
      let id = expected.id ?? '';
      if (expected.id === null) {
        id = reply.json.id;
        if (!id || this.records.has(id)) throw new Error(`決まりI[新しい記録は新しい id を返す]: ${told} ${id}`);
      } else if (expected.id && request.op !== 'photo' && reply.json.id !== expected.id) {
        throw new Error(`決まりI[すでにある記録への登録はその記録を返す]: ${told} 返事 ${reply.json.id} 期待 ${expected.id}`);
      }
      expected.apply?.(id);
      if (expected.apply) stats.saves++;
      if (expected.body) {
        const body = { ...expected.body } as { deleted?: number; unlisted?: number };
        if (request.op === 'clear') {
          body.deleted! += foreign.deleted;
          body.unlisted! += foreign.unlisted;
        }
        if (JSON.stringify(reply.json) !== JSON.stringify(body)) {
          throw new Error(`決まりN[件数と結果の返事は実際の通り]: ${told} ${JSON.stringify(reply.json)} 期待 ${JSON.stringify(body)}`);
        }
      } else if (request.op === 'photo') {
        if (reply.json.photo?.slot !== request.slot) throw new Error(`決まりD2[返事は保存した内容]: ${told}`);
      } else if (reply.status !== 204) {
        const got = JSON.stringify(shapeOf(reply.json));
        const want = JSON.stringify(shape(this.records.get(id)!));
        if (got !== want) throw new Error(`決まりD2[返事は保存した内容]: ${told} 返事=${got} 期待=${want}`);
      }
    } else {
      count(stats.refused, `${request.op} ${reply.status}`);
    }
    const after = await evidence();
    const target = 'id' in request ? request.id : undefined;
    for (const [id, value] of before) {
      if (id !== target && after.get(id) !== value) {
        throw new Error(`決まりK[入力済みの内容は、その記録への操作でしか変わらない]: ${told} ${id} ${value} → ${after.get(id)}`);
      }
    }
    await this.verify(told);
    return reply;
  }

  private async foreignForClear() {
    const own = (await ownRows()).map((r) => r.id);
    const others = await db.stocktakeTarget.findMany({ where: { id: { notIn: own } }, include: { photos: { select: { slot: true } } } });
    const removed = others.filter((r) => r.shelfCodeRaw === null && r.countedQuantity === null
      && r.transferOrderBarcodeRaw === null && r.actualSlipRaw === null && !r.photos.length);
    return { deleted: removed.length, unlisted: others.filter((r) => r.listed && !removed.includes(r)).length };
  }

  private async verify(told: string) {
    const rows = await ownRows();
    const shelved = rows.flatMap((r) => r.shelfCodeRaw && r.fhincd ? [`${r.shelfCodeRaw} ${base(r.fhincd)}`] : []);
    if (new Set(shelved).size !== shelved.length) {
      throw new Error(`決まりU[同じ棚の同じ部品の記録は1件まで]: ${told} ${JSON.stringify(shelved.sort())}`);
    }
    // 取り込みで作られた記録の id は、返事に出ないので DB から写す。
    for (const [temporary, record] of [...this.records]) {
      const same = rows.find((r) => r.id === temporary);
      // 作った時刻は変わらない。一覧の順の最後の決め手(同じ時刻なら id の順)に使う。
      if (same) {
        record.createdAt = same.createdAt.getTime();
        continue;
      }
      const real = rows.find((r) => !this.records.has(r.id) && r.fhincd === record.part && r.sortOrder === record.sortOrder);
      if (!real) continue;
      this.records.delete(temporary);
      record.id = real.id;
      record.createdAt = real.createdAt.getTime();
      this.records.set(real.id, record);
    }
    const headers = { 'x-client-key': devices[0]!.apiKey };
    const url = '/api/mobile-placement/stocktake/targets';
    const full = (await app.inject({ method: 'GET', url, headers })).json();
    const keys = (await app.inject({ method: 'GET', url: `${url}/keys`, headers })).json();
    const ids = new Set(rows.map((r) => r.id));
    const mine = (list: any[]) => list.filter((t) => ids.has(t.id));
    const want = this.ordered();
    const got = JSON.stringify(mine(full.targets).map(shapeOf));
    if (got !== JSON.stringify(want.map(shape))) {
      throw new Error(`決まりD[受け付けた通りにだけ変わる]: ${told} 一覧=${got} 期待=${JSON.stringify(want.map(shape))}`);
    }
    const gotKeys = JSON.stringify(mine(keys.targets));
    const wantKeys = JSON.stringify(want.map((r) => ({
      id: r.id, fseiban: r.part ? SEIBAN : null, fhincd: r.part, shelfCodeRaw: r.shelf
    })));
    if (gotKeys !== wantKeys) throw new Error(`決まりL[対象の印の一覧は全件の一覧と合う]: ${told} ${gotKeys} 期待 ${wantKeys}`);
    const { isStocktakeComplete } = await import('@raspi-system/slip-match-core');
    const othersDone = full.targets.filter((t: any) => !ids.has(t.id) && isStocktakeComplete(t)).length;
    if (full.completed - othersDone !== want.filter(complete).length) {
      throw new Error(`決まりC[完了の数は、部品・棚・個数・写真3枚がそろい票が不一致でない記録の数]: ${told} ${full.completed - othersDone}`);
    }
    if (full.enabled !== this.enabled || keys.enabled !== this.enabled) {
      throw new Error(`決まりE[有効の切り替えはどの端末にも同じに出る]: ${told}`);
    }
    const bytes = JSON.stringify(rows.flatMap((r) => r.photos.map((p) => `${r.id} ${p.slot} ${p.bytes[4]}`)).sort());
    const wantBytes = JSON.stringify(want.flatMap((r) => Object.entries(r.photos).map(([slot, v]) => `${r.id} ${slot} ${v}`)).sort());
    if (bytes !== wantBytes) throw new Error(`決まりD[受け付けた通りにだけ変わる]: ${told} 写真=${bytes} 期待=${wantBytes}`);
  }

  /** 端末の1回の操作の通信。返事が届かなければ undefined。 */
  private async write(dev: number, request: Request, delivery: Delivery) {
    const terminal = this.terminals[dev]!;
    const reply = delivery === 'lost-request' ? undefined : await this.deliver(dev, request);
    if (delivery !== 'ok') {
      terminal.retry = request;
      return undefined;
    }
    terminal.retry = undefined;
    if (reply!.status < 300) this.reflect(dev, request);
    return reply;
  }

  /** 成功の後に端末の写しが変わる範囲。個数・写真・票はその記録だけ、ほかは一覧を取り直す。 */
  private reflect(dev: number, request: Request) {
    const terminal = this.terminals[dev]!;
    if (request.op === 'count' || request.op === 'photo' || request.op === 'slip') {
      const saved = this.records.get(request.id);
      terminal.list = terminal.list.map((r) => r.id === request.id && saved ? copy(saved) : r);
    } else if (request.op === 'create' || request.op === 'delete' || request.op === 'shelf' || request.op === 'part') {
      terminal.list = this.ordered().map(copy);
    }
  }

  private async apply(kind: Kind, [dev = 0, a = 0, b = 0, d = 0]: number[]): Promise<boolean> {
    const terminal = this.terminals[dev]!;
    const delivery = DELIVERY[d % DELIVERY.length]!;
    const pick = <T>(list: T[], n: number): T | undefined => list[n % Math.max(list.length, 1)];
    const done = async (request: Request) => {
      const reply = await this.write(dev, request, delivery);
      return !reply || reply.status < 300;
    };
    const record = pick(terminal.list, a);
    const raw = (n: number) => `${SEIBAN}-${PARTS[n % PARTS.length]}`;
    const slipOf = (n: number): Slip => n % 6 === 5 ? { kind: 'transfer', raw: `${PREFIX}T` }
      : n % 6 === 4 ? { kind: 'actual', raw: `${PREFIX}U` } : { kind: 'actual', raw: raw(n % 6) };
    /** 票を読んで部品を調べる(取得だけ)。 */
    const lookup = async (code: string) => {
      const res = await app.inject({
        method: 'GET', url: `/api/mobile-placement/stocktake/parts/by-slip?raw=${encodeURIComponent(code)}`,
        headers: { 'x-client-key': devices[dev]!.apiKey }
      });
      const matches = this.ordered().filter((r) => r.part && `${SEIBAN}-${r.part}` === code);
      const first = matches[0];
      const want = first ? {
        part: { fseiban: SEIBAN, fhincd: first.part, partName: first.partName, machineName: first.machineName },
        kind: 'actual', targetIds: matches.map((r) => r.id)
      } : undefined;
      const got = res.json();
      const sorted = (part: any) => part && { fseiban: part.fseiban, fhincd: part.fhincd, partName: part.partName, machineName: part.machineName };
      if (res.statusCode !== (want ? 200 : 404)
        || (want && JSON.stringify([sorted(got.part), got.kind, got.targetIds]) !== JSON.stringify([want.part, want.kind, want.targetIds]))) {
        throw new Error(`決まりS[票を読むと、その部品の記録がすべて一覧の順に出る]: ${code} → ${res.statusCode} ${res.body} 期待 ${JSON.stringify(want)}`);
      }
      return want;
    };

    switch (kind) {
      case '一覧を開き直す':
        terminal.list = this.ordered().map(copy);
        return true;
      case '票なしで記録':
        return done({ op: 'create' });
      case '別の棚にもある': {
        const part = pick(terminal.list.filter((r) => r.part), a)?.part;
        return part ? done({ op: 'create', part }) : false;
      }
      case '票を読む': {
        const code = raw(b);
        const found = await lookup(code);
        if (!found) return false;
        const slip: Slip = { kind: 'actual', raw: code };
        // タブレットは先頭の記録を開く。スマホは一覧から選ぶか、別の棚の記録を作る。
        const id = dev === TABLET ? found.targetIds[0]! : found.targetIds[a % (found.targetIds.length + 1)];
        return done(id ? { op: 'slip', id, slip, onlyIfEmpty: true } : { op: 'create', part: found.part.fhincd!, slip });
      }
      case '票で部品を決める': {
        const open = pick(terminal.list.filter((r) => !r.part), a);
        if (!open) return false;
        const code = raw(b);
        const found = await lookup(code);
        if (!found) return false;
        const reply = await this.write(dev, { op: 'part', id: open.id, part: found.part.fhincd! }, delivery);
        if (!reply) return true;
        if (reply.status !== 200) return false;
        return done({ op: 'slip', id: open.id, slip: { kind: 'actual', raw: code }, onlyIfEmpty: true });
      }
      case '部品を決める': {
        const open = pick(terminal.list.filter((r) => !r.part), a);
        const shown = terminal.list.flatMap((r) => r.part ? [r.part] : []);
        const part = pick(shown, b);
        return open && part ? done({ op: 'part', id: open.id, part }) : false;
      }
      case '棚を決める':
        return record ? done({ op: 'shelf', id: record.id, shelf: SHELVES[b % 2]! }) : false;
      case '個数': {
        if (!record) return false;
        const value = [Math.max(0, (record.count ?? 0) - 1), (record.count ?? 0) + 1, 0, 12, null][b % 5]!;
        return done({ op: 'count', id: record.id, value });
      }
      case '写真':
        return record ? done({ op: 'photo', id: record.id, slot: 1 + (b % 3), variant: b % 250 }) : false;
      case '3枚撮る': {
        if (!record) return false;
        for (const slot of [1, 2, 3]) {
          const reply = await this.write(dev, { op: 'photo', id: record.id, slot, variant: slot }, delivery);
          if (!reply) return true;
          if (reply.status !== 200) return false;
        }
        return true;
      }
      case '写真を見る': {
        if (!record) return false;
        const slot = 1 + (b % 3);
        const res = await app.inject({
          method: 'GET', url: `/api/mobile-placement/stocktake/targets/${record.id}/photos/${slot}`,
          headers: { 'x-client-key': devices[dev]!.apiKey }
        });
        const variant = this.records.get(record.id)?.photos[slot];
        if (res.statusCode !== (variant === undefined ? 404 : 200) || (variant !== undefined && !res.rawPayload.equals(jpeg(variant)))) {
          throw new Error(`決まりF[写真は最後に保存した物が出る]: ${record.id} ${slot} → ${res.statusCode} 期待 ${variant}`);
        }
        return variant !== undefined;
      }
      case '票を付ける':
        return record ? done({ op: 'slip', id: record.id, slip: slipOf(b) }) : false;
      case '記録を消す':
        return record ? done({ op: 'delete', id: record.id }) : false;
      case '対象を切り替える': {
        const row = PLACED[a % PLACED.length]!;
        const tablet = this.terminals[TABLET]!;
        // 写しから、この棚の記録か棚のない記録を探す。棚につながっていれば外し、そうでなければ足す。
        const existing = samePart(tablet.list.filter((r) => r.shelf === row.shelf), row.part)[0]
          ?? samePart(tablet.list.filter((r) => !r.shelf), row.part)[0];
        const request: Request = existing?.shelf ? { op: 'delete', id: existing.id, ifBlank: true } : { op: 'create', ...row };
        const reply = await this.write(TABLET, request, delivery);
        if (!reply) return true;
        // 外す時の 404 は画面が成功として扱い、一覧を取り直す。
        if (reply.status === 404 && request.op === 'delete') tablet.list = this.ordered().map(copy);
        return reply.status < 300;
      }
      case '押し直す': {
        const request = terminal.retry;
        if (!request) return false;
        const reply = await this.write(dev, request, delivery);
        // 「対象」を外す押し直しの 404 も、画面は成功として扱い、一覧を取り直す。
        if (reply?.status === 404 && request.op === 'delete' && request.ifBlank) terminal.list = this.ordered().map(copy);
        return !reply || reply.status < 300;
      }
      case '取り込む': {
        const rows = PARTS.slice(0, 3).filter((_, n) => (a % 7 + 1) & (1 << n)).map((part) => ({ part, version: 1 + (b % 3) }));
        // 管理画面の操作。端末の押し直しには混ぜない。
        if (delivery !== 'lost-request') await this.deliver(0, { op: 'import', rows: b % 2 ? rows.reverse() : rows });
        return true;
      }
      case '全件削除':
        if (delivery !== 'lost-request') await this.deliver(0, { op: 'clear' });
        return true;
      case '有効を切り替える':
        // 切り替えがあるのはタブレットだけ。
        return (await this.write(TABLET, { op: 'enabled', value: a % 2 === 0 }, delivery))?.status !== 400;
    }
  }

  /** 手順ごとの結果。効いた手順は 'o'、断られたか何もしなければ '-'。 */
  outcomes = '';
  /** サーバーに届いた書き込みの返事の番号。 */
  readonly statusLog: number[] = [];

  async step([kind, values]: Step) {
    this.executed.push([kind, [...values]]);
    const done = await this.apply(kind, values);
    this.outcomes += done ? 'o' : '-';
    if (done) count(stats.commands, kind);
  }
}

const KINDS = ['一覧を開き直す', '票なしで記録', '別の棚にもある', '票を読む', '票で部品を決める', '部品を決める', '棚を決める', '個数',
  '写真', '3枚撮る', '写真を見る', '票を付ける', '記録を消す', '対象を切り替える', '押し直す', '取り込む', '全件削除', '有効を切り替える'] as const;
type Kind = typeof KINDS[number];
const WEIGHTS: Record<Kind, number> = {
  一覧を開き直す: 5, 票なしで記録: 3, 別の棚にもある: 2, 票を読む: 4, 票で部品を決める: 2, 部品を決める: 3, 棚を決める: 5, 個数: 4,
  写真: 2, '3枚撮る': 1, 写真を見る: 1, 票を付ける: 3, 記録を消す: 2, 対象を切り替える: 5, 押し直す: 4, 取り込む: 3, 全件削除: 1, 有効を切り替える: 1
};
/** 途中の段階から始める回を混ぜる。values は [端末, 対象, 内容, 通信]。 */
const LISTED: Step[] = [['取り込む', [0, 2, 0, 0]], ['一覧を開き直す', [0]], ['一覧を開き直す', [1]], ['一覧を開き直す', [2]]];
const STAGES: Step[][] = [[], LISTED, [...LISTED, ['対象を切り替える', [1, 0]], ['票なしで記録', [2]], ['一覧を開き直す', [0]]]];
/** 手順、手順ごとの期待する結果、サーバーの書き込みの返事の番号。 */
const FIXED: [name: string, steps: Step[], outcomes: string, statuses: number[]][] = [
  ['取り込み→棚→個数→写真3枚→票→全件削除で入力は残る', [['取り込む', [0, 0, 0, 0]], ['一覧を開き直す', [0]], ['棚を決める', [0, 0, 0]],
    ['個数', [0, 0, 3]], ['3枚撮る', [0, 0]], ['票を付ける', [0, 0, 0]], ['全件削除', [0]], ['写真を見る', [0, 0, 0]]],
  'oooooooo', [200, 200, 200, 200, 200, 200, 200, 200]],
  ['返事を失った記録の作成は、押し直すと2件になる', [['票なしで記録', [0, 0, 0, 4]], ['押し直す', [0]]], 'oo', [201, 201]],
  ['返事を失った部品の決定の押し直しは断る', [['取り込む', [0, 1, 0, 0]], ['票なしで記録', [0]], ['部品を決める', [0, 0, 0, 4]], ['押し直す', [0]]],
  'ooo-', [200, 201, 200, 409]],
  ['消された記録への古い写しからの保存は 404', [['票なしで記録', [0]], ['一覧を開き直す', [2]], ['記録を消す', [0, 0]],
    ['個数', [2, 0, 1]], ['写真', [2, 0, 0]], ['棚を決める', [2, 0, 0]], ['記録を消す', [2, 0]]],
  'ooo----', [201, 204, 404, 404, 404, 404]],
  ['対象の切り替え: 足す→外す、古い写しの外しは404を飲む', [['対象を切り替える', [1, 0]], ['一覧を開き直す', [0]], ['記録を消す', [0, 0]],
    ['対象を切り替える', [1, 0]], ['対象を切り替える', [1, 0, 0, 4]], ['対象を切り替える', [1, 0]]],
  'ooo-oo', [201, 204, 404, 201, 200]],
  ['古い写しの「対象」外しは、別の端末が移した後の棚の空の記録も消す(今の作り)', [['対象を切り替える', [1, 0]], ['一覧を開き直す', [0]],
    ['棚を決める', [0, 0, 1]], ['対象を切り替える', [1, 0]], ['一覧を開き直す', [0]], ['記録を消す', [0, 0]]],
  'ooooo-', [201, 200, 204]]
];

async function clearRuns() {
  await db.stocktakeTarget.deleteMany({
    where: { OR: [{ fseiban: SEIBAN }, { updatedByClientDeviceId: { in: devices.map((d) => d.id) } }] }
  });
}

/** 1通りを、記録がない状態から流す。 */
async function play(run: (terminals: Terminals) => Promise<unknown>) {
  await clearRuns();
  await db.stocktakeSetting.upsert({ where: { key: 'default' }, create: { key: 'default', enabled: true }, update: { enabled: true } });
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

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('棚卸の記録の操作の並び', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  let originalEnabled: boolean | undefined;
  let ready = false;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../lib/prisma.js'));
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerStocktakeRoutes } = await import('../stocktake/index.js');
    const helpers = await import('./helpers.js');
    app = Fastify();
    registerErrorHandler(app);
    await app.register(multipart);
    await app.register(async (api) => { registerStocktakeRoutes(api); }, { prefix: '/api' });

    originalEnabled = (await db.stocktakeSetting.findUnique({ where: { key: 'default' } }))?.enabled;
    for (const dev of [0, 1, 2]) devices.push(await helpers.createTestClientDevice(`${PREFIX}-client-${dev}`));
    const { user, token } = await helpers.createTestUser('ADMIN');
    admin = { id: user.id, token };
    for (const shelfCodeRaw of SHELVES) {
      const label = shelfLabel(shelfCodeRaw);
      await db.mobilePlacementShelf.create({ data: { shelfCodeRaw, displayLabel: label === shelfCodeRaw ? null : label } });
    }
    for (const [n, { part, shelf }] of PLACED.entries()) {
      await db.haizenCurrentPlacement.create({ data: {
        manufacturingOrderBarcodeRaw: `${PREFIX}-H${n}`, shelfCodeRaw: shelf, clientDeviceId: devices[0]!.id,
        scheduleSnapshot: { FSEIBAN: SEIBAN, FHINCD: part, FHINMEI: HAIZEN.partName, machineName: HAIZEN.machineName, quantity: HAIZEN.quantity }
      } });
    }
    ready = true;
  }, 60000);

  afterAll(async () => {
    // 準備の途中で落ちたときは消さない。
    if (db && ready) {
      await clearRuns();
      if (originalEnabled === undefined) await db.stocktakeSetting.deleteMany({ where: { key: 'default' } });
      else await db.stocktakeSetting.update({ where: { key: 'default' }, data: { enabled: originalEnabled } });
      await db.haizenCurrentPlacement.deleteMany({ where: { shelfCodeRaw: { in: SHELVES } } });
      await db.mobilePlacementShelf.deleteMany({ where: { shelfCodeRaw: { in: SHELVES } } });
      await db.clientDevice.deleteMany({ where: { id: { in: devices.map((d) => d.id) } } });
      await db.user.deleteMany({ where: { id: admin.id } });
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
      fc.tuple(fc.nat(2), fc.nat(41), fc.nat(59), fc.nat(4)).map((values) => new Command(kind, values))));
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
      console.log(`棚卸 ${stats.runs} 通り、成功: ${JSON.stringify(stats.commands)}、断られた: ${JSON.stringify(stats.refused)}`);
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
