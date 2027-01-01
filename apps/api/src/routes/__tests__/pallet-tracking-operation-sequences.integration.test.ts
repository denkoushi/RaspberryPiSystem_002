/**
 * パレット追跡の操作を、本物の API・DB・写真の保存先と、本物の取り込み・解析・掃除（PalletTrackingScheduler）で
 * 組み合わせて流す。画面はキオスク2台と管理画面2台の模型（React なので動かさない）で、覚える内容
 * （時間帯の写し、結び付けの一覧、カメラの一覧、入力中の値）と送る内容を写す。
 * - キオスク /kiosk/pallet-tracking: 時間帯（直近1時間・4時間・今日・日付）、写真、製番の部品をドラッグして結ぶ、✕で外す
 * - 管理画面 /admin/pallet-tracking-cameras: 一覧、行の選択、保存（新規・変更）、1枚撮る、削除、床合わせの保存と消去
 * - 画面の外で起きること: 時間の経過、撮影、撮影の失敗、解析（成功・失敗・人が写る）、パレットの出し入れ、夜の掃除
 *
 * 偽にする物: カメラ（frame-source の createFrameSource だけ）と映像解析（PalletVisionPort）。業務 LLM もカメラも呼ばない。
 * 時計は手順の中だけ偽の時刻（Date のみ）にする。
 *
 * 画面にない送り方（ここでは流さない）: GET /kiosk/pallet-tracking/cameras（web のどの画面も呼ばない）、
 * 形の壊れた本文、100件を超える objectIds。画面の保存ボタンが押せない入力は送らない。
 *
 * 偽の映像の制限（本物の映像では起き得る形を作らない）: 見た目は別のパレットを完全な別物、同じパレットを
 * 完全な同じ物とする。確定前のパレットを、別のカメラが同時に写す形は作らない。1コマに同じ物は1回だけ。
 *
 * 今の実装のまま合格にしている決まり: カメラを消すと写真と検出は消えるが、追跡したパレットと製番の結び付けは
 * 残る（カメラなしになり、残った別のカメラはどのカメラの物とも位置で結べる）。
 * 同じ時刻に撮った2台はどちらから解析してもよいので、同じ種でも件数が少し変わる。
 *
 * まだ確かめていない範囲: 映像解析そのもの（検出の精度、似たパレットの取り違え、変化の無いコマの使い回し）、
 * 実機のカメラ（RTSP・ffmpeg・HTTP の取得）、出来事のうち停止・移動・載せ替え、画面の描画（地図・再生・
 * 時間軸・ドラッグの当たり判定・過去の時刻での札の出し分け）、製番の棚の中身（製番ボードのデータ）、
 * 住所を読めなくなった状態（鍵の変更）、保存容量の上限と削除失敗、撮影の間隔の timer と解析の待ち時間、
 * 同時に届く要求（順番に1件ずつ流す）、認証の無い要求（pallet-tracking.test.ts が見る）。
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Fastify, { type FastifyInstance } from 'fastify';
import * as fc from 'fast-check';
import type { AsyncCommand } from 'fast-check';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DEFAULT_EVENT_CONFIG } from '../../services/pallet-tracking/events.js';
import type { PalletVisionPort, PalletVisionResult } from '../../services/pallet-tracking/pallet-vision.port.js';
import { DEFAULT_TRACKER_CONFIG, type Box } from '../../services/pallet-tracking/tracker.js';
import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

/** 偽のカメラ。住所の末尾の scene 番号の場面を撮る。 */
const camera = vi.hoisted(() => ({ grab: async (_address: string): Promise<Buffer> => Buffer.alloc(0) }));
vi.mock('../../services/pallet-tracking/frame-source.js', async (original) => ({
  ...await original<typeof import('../../services/pallet-tracking/frame-source.js')>(),
  createFrameSource: (_kind: string, address: string) => ({ grab: () => camera.grab(address) })
}));

const positive = (value: string | undefined, fallback: number) =>
  Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
const SEED = positive(process.env.PALLET_TRACKING_SEQUENCE_SEED, 20270102);
const RUNS = positive(process.env.PALLET_TRACKING_SEQUENCE_RUNS, 100);
const MAX_COMMANDS = 40;
const TIME_LIMIT_MS = positive(process.env.PALLET_TRACKING_SEQUENCE_TIME_LIMIT_MS, 240_000);
type Step = [kind: Kind, values: number[]];
const REPLAY: { id: string; steps: Step[] }[] | undefined = process.env.PALLET_TRACKING_SEQUENCE_REPLAY
  ? JSON.parse(process.env.PALLET_TRACKING_SEQUENCE_REPLAY) : undefined;

// 同じ DB で並行して流すので、自分の行だけを作り、自分の行だけを消す。
const PREFIX = `PLT${process.pid.toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
const SECRET = 'opseq-secret';
const DELIVERY = ['ok', 'ok', 'ok', 'lost-request', 'lost-reply'] as const;
type Delivery = typeof DELIVERY[number];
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
const same = (rule: string, told: string, got: unknown, want: unknown) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    throw new Error(`決まり${rule}: ${told} 実際=${JSON.stringify(got)} 期待=${JSON.stringify(want)}`);
  }
};

let db: typeof import('../../lib/prisma.js')['prisma'];
let app: FastifyInstance;
let Scheduler: typeof import('../../services/pallet-tracking/pallet-tracking.scheduler.js')['PalletTrackingScheduler'];
let retentionDays = 0;
let maxLagMs = 0;
let login: () => Promise<string>;
let adminUserId = '';
let storageRoot = '';
const devices: { id: string; apiKey: string }[] = [];
const stats = { runs: 0, saves: 0, commands: {} as Record<string, number>, refused: {} as Record<string, number> };

// ---- 時刻 ----
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const JST = 9 * HOUR;
const START = Date.parse('2027-01-05T09:00:00+09:00');
const jstMidnight = (ms: number) => Math.floor((ms + JST) / DAY) * DAY - JST;
const MODES = ['hour', 'hours4', 'today', 'date', 'date-1'] as const;
type Mode = typeof MODES[number];
/** キオスクの時間帯ボタンが送る範囲（palletTrackingModel.ts の resolveRange）。 */
function rangeOf(mode: Mode, now: number) {
  const to = Math.floor(now / 30_000) * 30_000;
  if (mode === 'hour') return { from: to - HOUR, to };
  if (mode === 'hours4') return { from: to - 4 * HOUR, to };
  if (mode === 'today') return { from: Math.max(jstMidnight(to), to - 12 * HOUR), to };
  const start = jstMidnight(to) - (mode === 'date-1' ? DAY : 0);
  return { from: start + 6 * HOUR, to: start + 18 * HOUR };
}

// ---- あるべき姿 ----
type Kinds = 'rtsp' | 'http_jpeg';
/** DB の jsonb と同じ並び（floor, image）にして、そのまま比べる。 */
type Point = { floor: [number, number]; image: [number, number] };
type Cam = {
  id: string; name: string; kind: Kinds; scene: number; enabled: boolean; interval: number;
  calibration: Point[] | null; lastCapture: number | null; error: { code: string; at: number } | null;
};
type Frame = {
  id: string; cam: string; at: number; key: string; status: 'pending' | 'analyzed' | 'skipped' | 'failed';
  masked: boolean; people: number; shot: number;
};
type Obj = { id: string; seq: number; pallet: number; cam: string | null; first: number; last: number; box: Box; hits: number; confirmed: boolean };
type Detection = { frame: string; cam: string; at: number; obj: Obj | null; box: Box; load: number; mm: [number, number] | null };
type Link = { id: string; device: number; object: string; part: number; seiban: string; partName: string; color: string };
type Pallet = { n: number; scene: number; slot: number | null; load: number };
type World = {
  now: number; cams: Cam[]; frames: Frame[]; objects: Obj[]; detections: Detection[]; links: Link[];
  pallets: Pallet[]; broken: boolean[]; shots: number; snapshots: Map<number, Pallet[]>;
  /** カメラごとの、取り込みが最後に撮ろうとした時刻 */
  attempts: Map<string, number>;
  /** この試験より前からある物（比べない）と、その番号の最大 */
  foreign: Set<string>; foreignSeq: number;
};

/** 棚の部品。1つ目と2つ目は品番の後ろの空白だけが違い、同じ部品。 */
const PARTS = [
  { seiban: 'A1', code: 'BS-1', no: 'P1' }, { seiban: 'A1', code: 'BS-1  ', no: 'P1' },
  { seiban: 'A1', code: 'BS-2', no: 'P2' }, { seiban: 'B9', code: 'G2', no: 'P1' }
];
const partId = (n: number) => { const p = PARTS[n]!; return [p.seiban, p.code.trim(), p.no].join('\0'); };
const NAMES = ['入口', '出口', '奥'];
const ADDRESS: Record<Kinds, string> = { rtsp: 'rtsp', http_jpeg: 'http' };
const addressOf = (kind: Kinds, scene: number) => `${ADDRESS[kind]}://${SECRET}.invalid/scene${scene}`;
const boxOf = (slot: number): Box => [0.1 + 0.25 * slot, 0.3, 0.2 + 0.25 * slot, 0.5];
const LOADS = [0.2, 0.5, 0.8];
/** 画像の四隅を床の長方形に合わせる。4点未満は画面が送らず、一直線の点はサーバーが断る。 */
const CORNERS: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
const LINE: [number, number][] = [[0, 0], [0.25, 0.25], [0.5, 0.5], [1, 1]];
const calibrationOf = (image: [number, number][], scale: number): Point[] =>
  image.map(([x, y]) => ({ floor: [x * 4000 * scale, y * 3000 * scale], image: [x, y] }));
const usable = (points: Point[] | null) => !!points && new Set(points.map((p) => `${p.image[0] - p.image[1]}`)).size > 1;

/** 追跡の決まり。見た目が同じパレットだけを結ぶ（偽の映像の制限は冒頭を参照）。 */
function track(world: World, frame: Frame, seen: { pallet: number; box: Box; load: number }[]) {
  let seq = Math.max(world.foreignSeq, ...world.objects.map((o) => o.seq));
  const c = DEFAULT_TRACKER_CONFIG;
  const window = world.objects.filter((o) => o.last >= frame.at - c.reidKeepSec * 1000);
  const sameCamera = (o: Obj) => o.cam === null || o.cam === frame.cam;
  const distance = (a: Box, b: Box) => Math.hypot((a[0] + a[2] - b[0] - b[2]) / 2, (a[1] + a[3] - b[1] - b[3]) / 2) / Math.SQRT2;
  const touched = new Set<Obj>();
  const calibration = world.cams.find((x) => x.id === frame.cam)!.calibration;
  const assigned = seen.map((d) => {
    const own = window.filter((o) => o.pallet === d.pallet);
    if (own.length > 1) throw new Error('模型の前提: 同じパレットの候補が2つある');
    const o = own[0];
    const active = o && sameCamera(o) && (frame.at - o.last) / 1000 <= c.activeKeepSec;
    const matched = o && (o.confirmed || (active && distance(d.box, o.box) <= c.moveMatchDist)) ? o : undefined;
    const object: Obj = matched ?? {
      id: '', seq: ++seq, pallet: d.pallet, cam: frame.cam, first: frame.at, last: frame.at, box: d.box, hits: 0, confirmed: false
    };
    object.hits += 1;
    object.confirmed ||= object.hits >= c.minHits;
    Object.assign(object, { cam: frame.cam, last: frame.at, box: d.box });
    touched.add(object);
    if (!matched) world.objects.push(object);
    return object;
  });
  for (const o of window) {
    if (touched.has(o) || !sameCamera(o) || o.confirmed) continue;
    world.objects.splice(world.objects.indexOf(o), 1);
    for (const d of world.detections) if (d.obj === o) d.obj = null;
  }
  for (const [i, d] of seen.entries()) {
    const points = calibration && usable(calibration) ? calibration[2]!.floor : null;
    world.detections.push({
      frame: frame.id, cam: frame.cam, at: frame.at, obj: assigned[i]!, box: d.box, load: d.load,
      mm: points ? [(d.box[0] + d.box[2]) / 2 * points[0], d.box[3] * points[1]] : null
    });
  }
}

// ---- 画面 ----
type TimelineView = { objects: { id: string }[]; frames: { id: string }[]; links: Link[] };
type Form = { name: string; sourceKind: Kinds; address: string; intervalSec: number; enabled: boolean };
const NEW_FORM: Form = { name: '', sourceKind: 'rtsp', address: '', intervalSec: 5, enabled: true };
type Admin = { list: Cam[]; editing: string | null; form: Form; rows: Point[]; snapshot: boolean };
type Reply = { status: number; message?: string };

class Screens {
  readonly executed: Step[] = [];
  outcomes = '';
  readonly statusLog: number[] = [];
  readonly kiosks: TimelineView[] = [0, 1].map(() => ({ objects: [], frames: [], links: [] }));
  readonly admins: Admin[] = [0, 1].map(() => ({ list: [], editing: null, form: { ...NEW_FORM }, rows: [], snapshot: false }));
  private accepted = false;
  private token = '';
  private tokenAt = 0;
  private visionThrows = false;
  private visionPeople = 0;
  private analyzing: { frame: Frame; seen: { pallet: number; box: Box; load: number }[] } | null = null;
  private candidates: Frame[] = [];
  private readonly scheduler;

  constructor(readonly world: World) {
    const vision: PalletVisionPort = { analyze: (jpeg) => this.analyzeImage(jpeg) };
    this.scheduler = new Scheduler({ vision });
    // start() は timer と解析の繰り返しを始めるので呼ばず、1回分ずつ呼ぶ。
    Reflect.set(this.scheduler, 'running', true);
    camera.grab = async (address) => {
      const scene = Number(address.at(-1));
      if (world.broken[scene]) {
        const { FrameSourceError } = await import('../../services/pallet-tracking/frame-source.js');
        throw new FrameSourceError('connect_failed');
      }
      const shot = ++world.shots;
      world.snapshots.set(shot, world.pallets.filter((p) => p.scene === scene).map((p) => ({ ...p })));
      return sharp({ create: { width: 200 + shot, height: 150, channels: 3, background: '#c8c8c8' } }).jpeg().toBuffer();
    };
  }

  async open() {
    for (const who of [0, 1]) { await this.adminList(who); await this.look(who, 'hour'); }
  }

  /** 偽の映像解析。撮った時の場面を返す。 */
  private async analyzeImage(jpeg: Buffer): Promise<PalletVisionResult> {
    const shot = (await sharp(jpeg).metadata()).width! - 200;
    const frame = this.candidates.find((f) => f.shot === shot);
    if (!frame) {
      throw new Error(`決まりA[各カメラの最新のコマを、待たせたカメラから解析する]: shot=${shot} 候補=${this.candidates.map((f) => f.shot)}`);
    }
    const seen = this.world.snapshots.get(shot)!.flatMap((p) => {
      if (p.slot === null) return [];
      const index = p.n;
      const own = this.world.objects.find((o) => o.pallet === index && o.last >= frame.at - DEFAULT_TRACKER_CONFIG.reidKeepSec * 1000);
      // 偽の映像の制限: 確定前の物は、別のカメラには写さない。
      return own && !own.confirmed && own.cam !== null && own.cam !== frame.cam ? [] : [{ pallet: index, box: boxOf(p.slot), load: p.load }];
    });
    this.analyzing = { frame, seen };
    if (this.visionThrows) throw new Error('fake vision failed');
    return {
      modelId: 'fake',
      detections: seen.map((d) => ({
        box: d.box, score: 0.9, load: d.load, embedding: new Float32Array(8).map((_, i) => Number(i === d.pallet))
      })),
      ...(this.visionPeople < 3 ? {
        people: Array.from({ length: this.visionPeople === 2 ? 1 : 0 }, () => ({
          box: [0.8, 0.7, 0.9, 0.95] as Box, score: 0.9, keypoints: [[0.85, 0.8, 0.9] as [number, number, number]]
        }))
      } : {})
    };
  }

  private async headers(who: number | 'admin') {
    if (who !== 'admin') return { 'x-client-key': devices[who]!.apiKey };
    if (!this.token || Math.abs(this.world.now - this.tokenAt) > 5 * 60_000) {
      this.token = await login();
      this.tokenAt = this.world.now;
    }
    return { authorization: `Bearer ${this.token}` };
  }

  private async call(who: number | 'admin', method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: object) {
    const res = await app.inject({ method, url: `/api${url}`, headers: await this.headers(who), ...(body ? { payload: body } : {}) });
    // 1枚撮るの失敗だけは、502 と短い符号で返すのが決まり。
    if (res.statusCode >= 500 && !(res.statusCode === 502 && url.endsWith('/snapshot'))) {
      throw new Error(`決まりZ[サーバーの失敗を返さない]: ${method} ${url} ${res.statusCode} ${res.body}`);
    }
    if (res.body.includes(SECRET)) throw new Error(`決まりP[カメラの住所を返事に出さない]: ${method} ${url} ${res.body.slice(0, 300)}`);
    return res;
  }

  /** 1件送る。断る理由がある時だけ断り、通った時だけあるべき姿を変える。返事が届かなければ 'lost'。 */
  private async send(
    op: string, who: number | 'admin', method: 'POST' | 'PATCH' | 'DELETE', url: string, body: object | undefined,
    delivery: Delivery, want: Reply, apply?: (json: { id: string }) => void
  ): Promise<'lost' | boolean> {
    if (delivery === 'lost-request') return 'lost';
    const res = await this.call(who, method, url, body);
    this.statusLog.push(res.statusCode);
    const json = res.body && res.headers['content-type']?.toString().includes('json') ? res.json() : {};
    const told = `${op} ${method} ${url} ${JSON.stringify(body ?? {})}`;
    same('R[断る理由がある時だけ、その理由で断る]', told,
      [res.statusCode, want.message ? json.message : undefined], [want.status, want.message]);
    const ok = res.statusCode < 300;
    if (ok) apply?.(json);
    await this.verify(told);
    this.count(op, ok);
    return delivery === 'lost-reply' ? 'lost' : ok;
  }

  private count(op: string, ok: boolean) {
    if (ok) { this.accepted = true; stats.saves++; stats.commands[op] = (stats.commands[op] ?? 0) + 1; }
    else stats.refused[op] = (stats.refused[op] ?? 0) + 1;
  }

  /** DB と写真のファイルが、あるべき姿と同じか。 */
  private async verify(told: string) {
    const w = this.world;
    const ids = w.cams.map((c) => c.id);
    const [cams, frames, objects, detections, links] = await Promise.all([
      db.palletTrackingCamera.findMany({ where: { name: { startsWith: PREFIX } } }),
      db.palletTrackingFrame.findMany({ where: { cameraId: { in: ids } } }),
      db.palletTrackingObject.findMany(),
      db.palletTrackingDetection.findMany({ where: { cameraId: { in: ids } } }),
      db.palletTrackingPartLink.findMany()
    ]);
    const rule = (what: string) => `D[DBがあるべき姿と同じ・${what}]`;
    same(rule('カメラ'), told,
      cams.map((c) => [c.id, c.name, c.sourceKind, c.enabled, c.intervalSec, c.floorCalibration, c.lastCaptureAt?.getTime() ?? null, c.lastErrorCode, c.lastErrorAt?.getTime() ?? null].map((v) => JSON.stringify(v)).join('|')).sort(),
      w.cams.map((c) => [c.id, c.name, c.kind, c.enabled, c.interval, c.calibration, c.lastCapture, c.error?.code ?? null, c.error?.at ?? null].map((v) => JSON.stringify(v)).join('|')).sort());
    same(rule('コマ'), told,
      frames.map((f) => [f.id, f.cameraId, f.capturedAt.getTime(), f.status, f.peopleMaskedAt !== null].join('|')).sort(),
      w.frames.map((f) => [f.id, f.cam, f.at, f.status, f.masked].join('|')).sort());
    same(rule('パレット'), told,
      objects.filter((o) => !w.foreign.has(o.id)).map((o) => [o.id, o.seq, o.cameraId, o.firstSeenAt.getTime(), o.lastSeenAt.getTime(), o.hits, o.confirmed].join('|')).sort(),
      w.objects.map((o) => [o.id, o.seq, o.cam, o.first, o.last, o.hits, o.confirmed].join('|')).sort());
    same(rule('検出'), told,
      detections.map((d) => [d.frameId, d.objectId, JSON.stringify(d.box), d.load].join('|')).sort(),
      w.detections.map((d) => [d.frame, d.obj?.id ?? null, JSON.stringify(d.box), d.load].join('|')).sort());
    same(rule('結び付け'), told,
      links.filter((l) => !w.foreign.has(l.objectId)).map((l) => [l.id, l.siteKey, l.objectId, ...JSON.parse(l.partKey), l.seiban, l.partName, l.color].join('|')).sort(),
      w.links.map((l) => [l.id, SITES[l.device], l.object, ...partId(l.part).split('\0'), l.seiban, l.partName, l.color].join('|')).sort());
    const dir = path.join(storageRoot, 'pallet-tracking');
    const files = existsSync(dir)
      ? readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.jpg')).map((f) => `pallet-tracking/${f}`) : [];
    same('F[写真はコマの行がある分だけ残る]', told, files.sort(), w.frames.map((f) => f.key).sort());
  }

  // ---- キオスク ----

  private async links(who: number) {
    const view = this.kiosks[who]!;
    const ids = view.objects.map((o) => o.id).sort();
    if (!ids.length) { view.links = []; return; }
    const res = await this.call(who, 'GET', `/kiosk/pallet-tracking/part-links?objectIds=${ids.join(',')}`);
    same('R[断る理由がある時だけ、その理由で断る]', '結び付けの一覧', res.statusCode, 200);
    const want = this.world.links.filter((l) => l.device === who && ids.includes(l.object));
    same('I[読んだ内容はDBと同じ]', `端末${who} の結び付け`,
      (res.json() as { id: string; objectId: string; partKey: string; seiban: string; partName: string; color: string }[])
        .map((l) => [l.id, l.objectId, l.partKey, l.seiban, l.partName, l.color].join('|')).sort(),
      want.map((l) => [l.id, l.object, partId(l.part), l.seiban, l.partName, l.color].join('|')).sort());
    view.links = want.map((l) => ({ ...l }));
  }

  private async look(who: number, mode: Mode) {
    const w = this.world;
    const { from, to } = rangeOf(mode, w.now);
    // 日付が変わった直後の空の範囲は、画面が送らない。
    if (from >= to) return;
    const res = await this.call(who, 'GET', `/kiosk/pallet-tracking/timeline?from=${new Date(from).toISOString()}&to=${new Date(to).toISOString()}`);
    same('R[断る理由がある時だけ、その理由で断る]', `時間帯 ${mode} ${res.body.slice(0, 200)}`, res.statusCode, 200);
    const json = res.json() as {
      cameras: { id: string; name: string; calibrated: boolean }[];
      objects: { id: string; label: string; firstSeenAt: string; lastSeenAt: string }[];
      frames: [number, number, string | null, unknown[]][];
      samples: (number | null)[][];
      events: { placed: { object: number; t: number }[]; removed: { object: number; t: number }[] };
    };
    const told = `端末${who} の時間帯 ${mode}`;
    const rule = (what: string) => `T[時間帯の表示が記録と合う・${what}]`;
    const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
    const t = (ms: number) => round((ms - from) / 1000, 1);
    const inRange = (ms: number) => ms >= from && ms <= to;
    const detections = w.detections.filter((d) => inRange(d.at) && d.obj?.confirmed);
    const objects = [...new Set(detections.map((d) => d.obj!))];
    same(rule('カメラ'), told, json.cameras.map((c) => [c.id, c.name, c.calibrated].join('|')).sort(),
      w.cams.map((c) => [c.id, c.name, usable(c.calibration)].join('|')).sort());
    same(rule('パレット'), told,
      json.objects.map((o) => [o.id, o.label, Date.parse(o.firstSeenAt), Date.parse(o.lastSeenAt)].join('|')).sort(),
      objects.map((o) => [o.id, `P${o.seq}`, o.first, o.last].join('|')).sort());
    same(rule('位置'), told,
      json.samples.map(([o, c, ...rest]) => [json.objects[o!]!.id, json.cameras[c!]!.id, ...rest].join('|')).sort(),
      detections.map((d) => [d.obj!.id, d.cam, t(d.at), ...d.box.map((v) => round(v, 4)), d.load,
        d.mm && Math.round(d.mm[0]), d.mm && Math.round(d.mm[1])].join('|')).sort());
    const frames = w.frames.filter((f) => inRange(f.at));
    same(rule('コマ'), told,
      json.frames.map(([c, at, id, people]) => [json.cameras[c]!.id, at, id, people.length].join('|')).sort(),
      frames.map((f) => [f.cam, t(f.at), f.masked ? f.id : null, f.people].join('|')).sort());
    const ends = objects.map((o) => {
      const times = detections.filter((d) => d.obj === o).map((d) => t(d.at));
      return { o, first: Math.min(...times), last: Math.max(...times) };
    });
    const gone = (last: number) => to < w.now - 60_000 || (to - from) / 1000 - last >= DEFAULT_EVENT_CONFIG.goneSec;
    same(rule('置かれた'), told,
      json.events.placed.map((e) => `${json.objects[e.object]!.id}|${e.t}`).sort(),
      ends.filter((e) => e.o.first >= from).map((e) => `${e.o.id}|${e.first}`).sort());
    same(rule('運び出し'), told,
      json.events.removed.map((e) => `${json.objects[e.object]!.id}|${e.t}`).sort(),
      ends.filter((e) => e.o.last <= to && gone(e.last)).map((e) => `${e.o.id}|${e.last}`).sort());
    const view = this.kiosks[who]!;
    view.objects = json.objects.map((o) => ({ id: o.id })).sort((a, b) => {
      const seq = (x: { id: string }) => objects.find((o) => o.id === x.id)!.seq;
      return seq(a) - seq(b);
    });
    view.frames = frames.filter((f) => f.masked).sort((a, b) => a.shot - b.shot).map((f) => ({ id: f.id }));
    await this.links(who);
  }

  private async photo(who: number, id: string) {
    const res = await this.call(who, 'GET', `/kiosk/pallet-tracking/frames/${id}?v=masked`);
    const frame = this.world.frames.find((f) => f.id === id);
    this.statusLog.push(res.statusCode);
    same('M[写真は残っているコマだけを、人を塗りつぶして配る]', `frame ${id}`, res.statusCode, frame?.masked ? 200 : 404);
    if (!frame) return;
    const { data, info } = await sharp(res.rawPayload).raw().toBuffer({ resolveWithObject: true });
    const pixel = data[(Math.floor(info.height * 0.82) * info.width + Math.floor(info.width * 0.85)) * info.channels]!;
    same('M[写真は残っているコマだけを、人を塗りつぶして配る]', `frame ${id} 人=${frame.people} 明るさ=${pixel}`, pixel < 100, frame.people > 0);
  }

  // ---- 管理画面 ----

  private async adminList(who: number) {
    const w = this.world;
    const res = await this.call('admin', 'GET', '/pallet-tracking/admin/cameras');
    same('R[断る理由がある時だけ、その理由で断る]', `管理画面の一覧 ${res.body.slice(0, 200)}`, res.statusCode, 200);
    const rows = (res.json().cameras as (Record<string, unknown> & { name: string })[]).filter((c) => c.name.startsWith(PREFIX));
    const iso = (ms: number | null | undefined) => ms == null ? null : new Date(ms).toISOString();
    same('I[読んだ内容はDBと同じ]', `管理画面${who} の一覧`,
      rows.map((c) => JSON.stringify([c.id, c.name, c.sourceKind, c.enabled, c.intervalSec, c.floorCalibration, c.hasAddress, c.addressReadable, c.lastCaptureAt, c.lastErrorCode, c.lastErrorAt, c.framesToday])).sort(),
      w.cams.map((c) => JSON.stringify([c.id, c.name, c.kind, c.enabled, c.interval, c.calibration, true, true, iso(c.lastCapture), c.error?.code ?? null, iso(c.error?.at),
        w.frames.filter((f) => f.cam === c.id && f.at >= jstMidnight(w.now)).length])).sort());
    this.admins[who]!.list = w.cams.map((c) => ({ ...c })).sort((a, b) => a.name.localeCompare(b.name));
  }

  private select(admin: Admin, cam: Cam | null) {
    admin.editing = cam?.id ?? null;
    admin.form = cam ? { name: cam.name, sourceKind: cam.kind, address: '', intervalSec: cam.interval, enabled: cam.enabled } : { ...NEW_FORM };
    admin.snapshot = false;
    admin.rows = cam?.calibration ? cam.calibration.map((p) => ({ ...p })) : [];
  }

  /** 保存ボタン。入力を変えてから押す。 */
  private async save(who: number, delivery: Delivery) {
    const admin = this.admins[who]!;
    const w = this.world;
    const { address, sourceKind, ...rest } = admin.form;
    if (!admin.form.name.trim() || !(rest.intervalSec >= 2) || (!admin.editing && !address)) return;
    const editing = admin.list.find((c) => c.id === admin.editing);
    const changed = !!admin.editing && sourceKind !== editing?.kind;
    const body = admin.editing
      ? { ...rest, ...(changed ? { sourceKind } : {}), ...(address ? { address } : {}) }
      : { ...rest, sourceKind, address };
    const name = rest.name.trim();
    const stored = w.cams.find((c) => c.id === admin.editing);
    const kind = admin.editing ? ('sourceKind' in body ? sourceKind : stored?.kind) : sourceKind;
    const matches = !address || address.startsWith(ADDRESS[kind ?? sourceKind]);
    const want: Reply = name.length > 60 || !Number.isInteger(rest.intervalSec) || rest.intervalSec > 300 ? { status: 400 }
      : admin.editing && !stored ? { status: 404, message: 'カメラがありません' }
        : admin.editing && kind !== stored!.kind && !address ? { status: 400, message: '種類を変えるときは住所も入力してください' }
          : !matches ? { status: 400 }
            : w.cams.some((c) => c.name === name && c.id !== admin.editing) ? { status: 409, message: '同じ名前のカメラがあります' }
              : { status: admin.editing ? 200 : 201 };
    const common = { name, enabled: rest.enabled, interval: rest.intervalSec, ...(address ? { kind: kind!, scene: Number(address.at(-1)), error: null } : {}) };
    const result = await this.send('保存', 'admin', admin.editing ? 'PATCH' : 'POST',
      `/pallet-tracking/admin/cameras${admin.editing ? `/${admin.editing}` : ''}`, body, delivery, want,
      (json) => {
        if (stored) Object.assign(stored, common);
        else w.cams.push({ id: json.id, calibration: null, lastCapture: null, error: null, ...common } as Cam);
      });
    if (result !== true) return;
    await this.adminList(who);
    if (!admin.editing) this.select(admin, null);
    else admin.form = { ...admin.form, address: '' };
  }

  private async remove(who: number, delivery: Delivery) {
    const admin = this.admins[who]!;
    const w = this.world;
    const id = admin.editing;
    if (!id) return;
    const exists = w.cams.some((c) => c.id === id);
    const result = await this.send('削除', 'admin', 'DELETE', `/pallet-tracking/admin/cameras/${id}`, undefined, delivery,
      exists ? { status: 204 } : { status: 404, message: 'カメラがありません' }, () => {
        w.cams = w.cams.filter((c) => c.id !== id);
        w.frames = w.frames.filter((f) => f.cam !== id);
        w.detections = w.detections.filter((d) => d.cam !== id);
        for (const o of w.objects) if (o.cam === id) o.cam = null;
      });
    if (result !== true) return;
    this.select(admin, null);
    await this.adminList(who);
  }

  private async takeSnapshot(who: number, delivery: Delivery) {
    const admin = this.admins[who]!;
    const id = admin.editing;
    if (!id) return;
    admin.snapshot = false;
    if (delivery === 'lost-request') return;
    const cam = this.world.cams.find((c) => c.id === id);
    const broken = !!cam && this.world.broken[cam.scene]!;
    const res = await this.call('admin', 'POST', `/pallet-tracking/admin/cameras/${id}/snapshot`, {});
    this.statusLog.push(res.statusCode);
    const want = !cam ? [404, 'カメラがありません'] : broken ? [502, 'connect_failed'] : [200, 'image/jpeg'];
    same('R[断る理由がある時だけ、その理由で断る]', `1枚撮る ${id}`,
      [res.statusCode, res.statusCode === 200 ? res.headers['content-type'] : res.json().message], want);
    await this.verify('1枚撮る');
    this.count('1枚撮る', res.statusCode === 200);
    admin.snapshot = res.statusCode === 200 && delivery === 'ok';
  }

  /** 床合わせを保存（rows を送る）か、消す（null）。 */
  private async calibrate(who: number, calibration: Point[] | null, delivery: Delivery) {
    const admin = this.admins[who]!;
    const id = admin.editing!;
    const stored = this.world.cams.find((c) => c.id === id);
    const want: Reply = calibration && !usable(calibration) ? { status: 400 }
      : stored ? { status: 200 } : { status: 404, message: 'カメラがありません' };
    const result = await this.send(calibration ? '床合わせを保存' : '床合わせを消す', 'admin', 'PATCH',
      `/pallet-tracking/admin/cameras/${id}`, { floorCalibration: calibration }, delivery, want,
      () => { stored!.calibration = calibration; });
    if (result !== true) return;
    if (!calibration) admin.rows = [];
    await this.adminList(who);
  }

  // ---- 画面の外 ----

  private async capture() {
    const w = this.world;
    const due = w.cams.filter((c) => c.enabled && w.now - Math.max(c.lastCapture ?? 0, w.attempts.get(c.id) ?? 0) >= c.interval * 1000);
    for (const c of due) w.attempts.set(c.id, w.now);
    await this.scheduler.captureTick();
    await Promise.all(Reflect.get(this.scheduler, 'inFlight') as Set<Promise<unknown>>);
    const rows = await db.palletTrackingFrame.findMany({ where: { cameraId: { in: w.cams.map((c) => c.id) } } });
    const added = rows.filter((r) => !w.frames.some((f) => f.id === r.id));
    same('C[撮る時が来た有効なカメラだけを撮る]', '撮影',
      added.map((r) => r.cameraId).sort(), due.filter((c) => !w.broken[c.scene]).map((c) => c.id).sort());
    for (const cam of due) {
      if (w.broken[cam.scene]) { cam.error = { code: 'connect_failed', at: w.now }; continue; }
      const row = added.find((r) => r.cameraId === cam.id)!;
      w.frames.push({ id: row.id, cam: cam.id, at: w.now, key: row.fileKey, status: 'pending', masked: false, people: 0, shot: row.width - 200 });
      cam.lastCapture = w.now;
      cam.error = null;
    }
    await this.verify('撮影');
    if (added.length) this.count('撮影', true);
  }

  private async analyze(people: number, throws: boolean) {
    const w = this.world;
    for (const f of w.frames) if (f.status === 'pending' && f.at < w.now - maxLagMs) f.status = 'skipped';
    const pending = w.frames.filter((f) => f.status === 'pending');
    const newest = [...new Set(pending.map((f) => f.cam))].map((cam) => pending.filter((f) => f.cam === cam).reduce((a, b) => b.at > a.at ? b : a));
    const oldest = Math.min(...newest.map((f) => f.at));
    this.candidates = newest.filter((f) => f.at === oldest);
    this.analyzing = null;
    this.visionPeople = people;
    this.visionThrows = throws;
    const outcome = await this.scheduler.analyzeNext({ analyze: (jpeg) => this.analyzeImage(jpeg) });
    same('A[各カメラの最新のコマを、待たせたカメラから解析する]', '解析の結果',
      outcome, !newest.length ? 'idle' : throws ? 'failed' : 'worked');
    const picked = this.analyzing as { frame: Frame; seen: { pallet: number; box: Box; load: number }[] } | null;
    if (picked) {
      const { frame, seen } = picked;
      for (const f of pending) if (f.cam === frame.cam && f.at < frame.at) f.status = 'skipped';
      frame.status = throws ? 'failed' : 'analyzed';
      if (!throws) {
        frame.masked = people < 3;
        frame.people = people === 2 ? 1 : 0;
        track(w, frame, seen);
      }
    }
    await this.learnObjects();
    await this.verify('解析');
    if (picked) this.count('解析', !throws);
  }

  /** 新しいパレットの id は DB が受け取った側で決まる。番号は期待した値で照合する。 */
  private async learnObjects() {
    const fresh = this.world.objects.filter((o) => !o.id);
    if (!fresh.length) return;
    const rows = await db.palletTrackingObject.findMany();
    for (const o of fresh) {
      o.id = rows.find((r) => r.seq === o.seq && !this.world.foreign.has(r.id))?.id ?? `missing-${o.seq}`;
      made.objects.add(o.id);
    }
  }

  private async retention() {
    const w = this.world;
    const cutoff = w.now - retentionDays * DAY;
    await this.scheduler.runRetention();
    w.frames = w.frames.filter((f) => f.at >= cutoff);
    w.detections = w.detections.filter((d) => w.frames.some((f) => f.id === d.frame));
    const dead = new Set(w.objects.filter((o) => o.last < cutoff));
    w.objects = w.objects.filter((o) => !dead.has(o));
    for (const d of w.detections) if (d.obj && dead.has(d.obj)) d.obj = null;
    w.links = w.links.filter((l) => w.objects.some((o) => o.id === l.object));
    await this.verify('掃除');
    this.count('掃除', true);
  }

  async step([kind, values]: Step) {
    this.executed.push([kind, values]);
    this.accepted = false;
    const [who = 0, a = 0, b = 0, c = 0] = values;
    const w = this.world;
    const screen = who % 2;
    const kiosk = this.kiosks[screen]!;
    const admin = this.admins[screen]!;
    const delivery = (n: number) => DELIVERY[n % DELIVERY.length]!;
    const pick = <T,>(list: T[], n: number): T | undefined => list.length ? list[n % list.length] : undefined;
    w.now += 1000;
    vi.setSystemTime(w.now);

    switch (kind) {
      case '時間が進む':
        w.now += [5_000, 60_000, 150_000, 400_000, HOUR, 13 * HOUR][a % 6]!;
        vi.setSystemTime(w.now);
        break;
      case '撮影': await this.capture(); break;
      case '解析': await this.analyze(a % 4, b % 6 === 5); break;
      case '故障と復旧': w.broken[a % 2] = !w.broken[a % 2]; break;
      case 'パレットを動かす': {
        const pallet = w.pallets[a % w.pallets.length]!;
        // b: 0〜3=その場所へ、4=運び出す、5=隣のカメラの視界へ
        if (b % 6 === 5) pallet.scene = 1 - pallet.scene;
        else pallet.slot = b % 6 === 4 ? null : b % 6;
        pallet.load = LOADS[c % LOADS.length]!;
        break;
      }
      case '夜の掃除': {
        if (a % 2) { w.now += (retentionDays + 1) * DAY; vi.setSystemTime(w.now); }
        await this.retention();
        break;
      }
      case '時間帯を見る': await this.look(screen, MODES[a % MODES.length]!); break;
      case '写真を見る': {
        const frame = pick(kiosk.frames, a);
        if (frame) await this.photo(screen, frame.id);
        break;
      }
      case '部品を結ぶ': {
        const object = pick(kiosk.objects, a);
        if (!object) break;
        const n = b % PARTS.length;
        const part = PARTS[n]!;
        const input = { partName: `部品${c % 2}`, seiban: part.seiban, color: c % 2 ? '#aabbcc' : '#112233' };
        const existing = w.links.find((l) => l.device === screen && l.object === object.id && partId(l.part) === partId(n));
        await this.send('部品を結ぶ', screen, 'POST', '/kiosk/pallet-tracking/part-links',
          { objectId: object.id, partKey: [part.seiban, part.code, part.no].join('\0'), ...input }, delivery(values[4] ?? 0),
          w.objects.some((o) => o.id === object.id) ? { status: 200 } : { status: 404, message: 'パレットが見つかりません' },
          (json) => {
            if (existing) {
              same('K[同じ部品を結び直しても二重にならない]', '結び直し', json.id, existing.id);
              Object.assign(existing, input);
            } else w.links.push({ id: json.id, device: screen, object: object.id, part: n, ...input });
          });
        await this.links(screen);
        break;
      }
      case '部品を外す': {
        const link = pick(kiosk.links, a);
        if (!link) break;
        await this.send('部品を外す', screen, 'DELETE', `/kiosk/pallet-tracking/part-links/${link.id}`, undefined, delivery(b),
          w.links.some((l) => l.id === link.id) ? { status: 204 } : { status: 404, message: '結び付けが見つかりません' },
          () => { w.links = w.links.filter((l) => l.id !== link.id); });
        await this.links(screen);
        break;
      }
      case '一覧を開き直す':
        await this.adminList(screen);
        this.select(admin, null);
        break;
      case '行を選ぶ': {
        const cam = pick(admin.list, a);
        if (cam) this.select(admin, cam);
        break;
      }
      case '新規の入力':
      case '入力を変える': {
        if (kind === '新規の入力') this.select(admin, null);
        const sourceKind: Kinds = a % 2 ? 'http_jpeg' : 'rtsp';
        const form = { ...admin.form };
        // c: どの項目を触るか。新規は全部入れる。
        const all = kind === '新規の入力';
        if (all || c % 5 === 0) form.name = b % 11 === 10 ? 'x'.repeat(61) : `${PREFIX}-${NAMES[b % NAMES.length]}`;
        if (all || c % 5 === 1) form.sourceKind = sourceKind;
        // 住所の種類を時々わざと取り違える。
        if (all || c % 5 === 2) form.address = addressOf(b % 7 === 6 ? (form.sourceKind === 'rtsp' ? 'http_jpeg' : 'rtsp') : form.sourceKind, a % 4 >> 1);
        if (c % 5 === 3) form.intervalSec = [5, 2, 30, 1, 301, 2.5][b % 6]!;
        if (c % 5 === 4) form.enabled = !form.enabled;
        admin.form = form;
        break;
      }
      case '保存': await this.save(screen, delivery(a)); break;
      case '1枚撮る': await this.takeSnapshot(screen, delivery(a)); break;
      case '削除': await this.remove(screen, delivery(a)); break;
      case '床合わせを保存': {
        if (!admin.editing) break;
        // 撮った画像を押して点を打ち直すか、読み込んだ点をそのまま使う。
        if (admin.snapshot && a % 3) admin.rows = calibrationOf(a % 8 === 7 ? LINE : CORNERS, 1 + b % 2);
        if (admin.rows.length >= 4) await this.calibrate(screen, admin.rows.map((p) => ({ ...p })), delivery(c));
        break;
      }
      case '床合わせを消す':
        if (admin.editing && admin.rows.length) await this.calibrate(screen, null, delivery(a));
        break;
    }
    this.outcomes += this.accepted ? 'o' : '-';
  }
}

const KINDS = ['時間が進む', '撮影', '解析', '故障と復旧', 'パレットを動かす', '夜の掃除', '時間帯を見る', '写真を見る',
  '部品を結ぶ', '部品を外す', '一覧を開き直す', '行を選ぶ', '新規の入力', '入力を変える', '保存', '1枚撮る', '削除',
  '床合わせを保存', '床合わせを消す'] as const;
type Kind = typeof KINDS[number];
const WEIGHTS: Record<Kind, number> = {
  時間が進む: 5, 撮影: 10, 解析: 10, 故障と復旧: 1, パレットを動かす: 5, 夜の掃除: 1, 時間帯を見る: 8, 写真を見る: 3,
  部品を結ぶ: 6, 部品を外す: 3, 一覧を開き直す: 2, 行を選ぶ: 6, 新規の入力: 3, 入力を変える: 5, 保存: 7, '1枚撮る': 5, 削除: 2,
  床合わせを保存: 6, 床合わせを消す: 2
};
/** 途中の段階から始める。0=何も撮っていない、1=確定したパレットがある、2=結び付けと、管理画面で選んで撮った画像もある。 */
const CONFIRMED: Step[] = [['撮影', []], ['解析', [0, 2]], ['解析', [0, 0]], ['時間が進む', [0, 1]], ['撮影', []], ['解析', [0, 0]], ['解析', [0, 0]],
  ['時間が進む', [0, 1]], ['時間帯を見る', [0, 0]], ['時間帯を見る', [1, 0]]];
const STAGES: Step[][] = [[], CONFIRMED, [...CONFIRMED, ['部品を結ぶ', [0, 0, 0, 0, 0]], ['部品を結ぶ', [1, 1, 2, 1, 0]],
  ['行を選ぶ', [0, 0]], ['1枚撮る', [0, 0]]]];
/** 手順、手順ごとの期待する結果（何も通らなければ '-'）、サーバーの返事の番号。 */
const FIXED: [name: string, steps: Step[], outcomes: string, statuses: number[]][] = [
  ['2回写ったパレットに部品を結び、結び直し、外す', [...CONFIRMED, ['部品を結ぶ', [0, 0, 0, 0, 0]], ['部品を結ぶ', [0, 0, 1, 1, 0]],
    ['部品を外す', [0, 0, 0]], ['写真を見る', [0, 0]], ['写真を見る', [0, 1]]], 'ooo-ooo---ooo--', [200, 200, 204, 200, 200]],
  ['返事を失った結び付けは、結び直しても二重にならない', [...CONFIRMED, ['部品を結ぶ', [0, 0, 0, 0, 4]], ['部品を結ぶ', [0, 0, 0, 0, 0]]],
    'ooo-ooo---oo', [200, 200]],
  ['掃除で消えたパレットへの、古い画面からの結び付けと写真', [...CONFIRMED, ['夜の掃除', [0, 1]], ['写真を見る', [0, 1]], ['部品を結ぶ', [0, 0, 0, 0, 0]]],
    'ooo-ooo---o--', [404, 404]],
  ['撮った画像で床を合わせると地図の位置が出て、消せる。一直線の点は断る', [['行を選ぶ', [0, 0]], ['1枚撮る', [0, 0]],
    ['床合わせを保存', [0, 7, 0, 0]], ['床合わせを保存', [0, 1, 0, 0]], ['行を選ぶ', [0, 1]], ['1枚撮る', [0, 0]], ['床合わせを保存', [0, 1, 1, 0]],
    ...CONFIRMED, ['床合わせを消す', [0, 0]]], '-o-o-ooooo-ooo---o', [200, 400, 200, 200, 200, 200]],
  ['消したカメラは、別の管理画面の古い選択からは変えられない', [['行を選ぶ', [0, 0]], ['行を選ぶ', [1, 0]], ['削除', [0, 0]],
    ['入力を変える', [1, 0, 0, 4]], ['保存', [1, 0]], ['1枚撮る', [1, 0]], ['削除', [1, 0]]], '--o----', [204, 404, 404, 404]],
  ['同じ名前の新規登録は、返事を失って押し直すと断る', [['新規の入力', [0, 0, 2, 0]], ['保存', [0, 4]], ['保存', [0, 0]]], '-o-', [201, 409]]
];

const SITES = ['第2工場', '第1工場'];
let run = 0;
const made = { cameras: new Set<string>(), objects: new Set<string>() };

async function clearRuns() {
  const cameras = await db.palletTrackingCamera.findMany({ where: { name: { startsWith: PREFIX } }, select: { id: true } });
  const ids = [...cameras.map((c) => c.id), ...made.cameras];
  await db.palletTrackingObject.deleteMany({ where: { OR: [{ id: { in: [...made.objects] } }, { cameraId: { in: ids } }] } });
  await db.palletTrackingCamera.deleteMany({ where: { id: { in: ids } } });
  made.cameras.clear();
  made.objects.clear();
  rmSync(path.join(storageRoot, 'pallet-tracking'), { recursive: true, force: true });
  rmSync(path.join(storageRoot, '.integrity'), { recursive: true, force: true });
}

/** カメラ2台（入口=scene0 の JPEG、出口=scene1 の RTSP）と、その前のパレット3つ。 */
async function arrange(): Promise<World> {
  await clearRuns();
  run++;
  const { encryptCameraAddress } = await import('../../services/pallet-tracking/camera-address-crypto.js');
  const { getFileStorageRuntime } = await import('../../services/file-storage/file-storage-runtime.js');
  await getFileStorageRuntime().store.initialize(['pallet-tracking', '.integrity']);
  const foreign = await db.palletTrackingObject.findMany({ select: { id: true, seq: true } });
  const world: World = {
    attempts: new Map(), foreign: new Set(foreign.map((o) => o.id)), foreignSeq: Math.max(0, ...foreign.map((o) => o.seq)),
    now: START, cams: [], frames: [], objects: [], detections: [], links: [],
    pallets: [0, 1, 2].map((n) => ({ n, scene: n === 2 ? 1 : 0, slot: n, load: 0.5 })), broken: [false, false],
    shots: 0, snapshots: new Map()
  };
  for (const [i, kind] of (['http_jpeg', 'rtsp'] as const).entries()) {
    const row = await db.palletTrackingCamera.create({ data: {
      name: `${PREFIX}-${NAMES[i]}`, sourceKind: kind, addressCiphertext: encryptCameraAddress(addressOf(kind, i)), intervalSec: 5
    } });
    made.cameras.add(row.id);
    world.cams.push({ id: row.id, name: row.name, kind, scene: i, enabled: true, interval: 5, calibration: null, lastCapture: null, error: null });
  }
  return world;
}

async function play(body: (screens: Screens) => Promise<unknown>) {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(START);
    const screens = new Screens(await arrange());
    await screens.open();
    stats.runs++;
    await body(screens);
    return screens;
  } finally {
    vi.useRealTimers();
  }
}

class Command implements AsyncCommand<object, Screens> {
  constructor(private readonly kind: Kind, private readonly values: number[]) {}
  check = () => true;
  run = (_model: object, screens: Screens) => screens.step([this.kind, this.values]);
  toString = () => `${this.kind}(${this.values.join(',')})`;
  [fc.cloneMethod] = () => new Command(this.kind, this.values);
}

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('パレット追跡の操作の並び', () => {
  const STORAGE_KEYS = ['FILE_STORAGE_ROOT', 'PHOTO_STORAGE_DIR', 'PDF_STORAGE_DIR', 'CSV_DASHBOARD_STORAGE_DIR'];
  const original = new Map(['DATABASE_URL', ...STORAGE_KEYS].map((key) => [key, process.env[key]]));
  let ready = false;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    storageRoot = mkdtempSync(path.join(tmpdir(), 'pallet-opseq-'));
    for (const key of STORAGE_KEYS) delete process.env[key];
    process.env.FILE_STORAGE_ROOT = storageRoot;
    ({ prisma: db } = await import('../../lib/prisma.js'));
    const { env } = await import('../../config/env.js');
    retentionDays = env.PALLET_TRACKING_RETENTION_DAYS;
    maxLagMs = env.PALLET_TRACKING_MAX_LAG_SEC * 1000;
    ({ PalletTrackingScheduler: Scheduler } = await import('../../services/pallet-tracking/pallet-tracking.scheduler.js'));
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerPalletTrackingRoutes } = await import('../pallet-tracking/index.js');
    const { createAuthSession } = await import('../../services/auth/auth-session.service.js');
    const helpers = await import('./helpers.js');
    app = Fastify();
    registerErrorHandler(app);
    await app.register(registerPalletTrackingRoutes, { prefix: '/api' });
    for (const [i, siteKey] of SITES.entries()) {
      const device = await helpers.createTestClientDevice(`${PREFIX}-client-${i}`);
      devices.push(await db.clientDevice.update({ where: { id: device.id }, data: { siteKey } }));
    }
    const admin = await helpers.createTestUser('ADMIN');
    adminUserId = admin.user.id;
    login = async () => (await createAuthSession(admin.user)).accessToken;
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
    if (storageRoot) rmSync(storageRoot, { recursive: true, force: true });
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }, 120000);

  it.skipIf(REPLAY).each(FIXED)('決まった手順: %s', async (_name, steps, outcomes, statuses) => {
    const screens = await play(async (s) => { for (const step of steps) await s.step(step); });
    expect(screens.statusLog).toEqual(statuses);
    expect(screens.outcomes).toEqual(outcomes);
  }, 120000);

  it.skipIf(REPLAY)('自動で作る操作の並び', async () => {
    Object.assign(stats, { runs: 0, saves: 0, commands: {}, refused: {} });
    const started = Date.now();
    let last: { steps: Step[]; error: unknown } | undefined;
    let other: unknown;
    let active: Promise<void> | undefined;
    const commandArbitraries = KINDS.flatMap((kind) => Array.from({ length: WEIGHTS[kind] }, () =>
      fc.tuple(fc.nat(5), fc.nat(11), fc.nat(19), fc.nat(19), fc.nat(9)).map((values) => new Command(kind, values))));
    try {
      await fc.assert(fc.asyncProperty(
        fc.nat(STAGES.length - 1),
        fc.commands(commandArbitraries, { maxCommands: MAX_COMMANDS, size: 'max' }),
        (stage, commands) => active = play(async (screens) => {
          try {
            for (const step of STAGES[STAGES.length - 1 - stage]!) await screens.step(step);
            await fc.asyncModelRun(() => ({ model: {}, real: screens }), commands);
          } catch (error) {
            const steps = [...screens.executed];
            if (!isDefect(error, steps)) other = error;
            else if (!last || steps.length <= last.steps.length) last = { steps, error };
            throw error;
          }
        }).then((): void => undefined) // fast-check は void 以外の戻り値を不合格にする
      ), { numRuns: RUNS, seed: SEED, interruptAfterTimeLimit: TIME_LIMIT_MS, markInterruptAsFailure: false, endOnFailure: false });
    } finally {
      await (active as Promise<void> | undefined)?.catch(() => undefined);
      console.log(`パレット追跡 ${stats.runs} 通り、成功: ${JSON.stringify(stats.commands)}、断られた: ${JSON.stringify(stats.refused)}`);
      emit({
        type: 'random', seed: SEED, runs: stats.runs, saves: stats.saves, commands: stats.commands,
        interrupted: Date.now() - started >= TIME_LIMIT_MS,
        failure: last ? { ...describeFailure(last.error), steps: last.steps } : null,
        error: other ? (other instanceof Error ? other.message : String(other)).slice(0, 600) : null
      });
    }
    if (last) throw last.error;
    if (other) throw other;
  }, 900000);

  it.skipIf(!REPLAY)('渡された手順の再生', async () => {
    const failed: string[] = [];
    for (const { id, steps } of REPLAY!) {
      let screens: Screens | undefined;
      try {
        await play(async (s) => { screens = s; for (const step of steps) await s.step(step); });
        emit({ type: 'replay', id, ok: true });
      } catch (error) {
        failed.push(id);
        emit(isDefect(error, screens?.executed ?? [])
          ? { type: 'replay', id, ok: false, ...describeFailure(error) }
          : { type: 'replay', id, error: describeFailure(error).message });
      }
    }
    expect(failed).toEqual([]);
  }, 900000);
});
