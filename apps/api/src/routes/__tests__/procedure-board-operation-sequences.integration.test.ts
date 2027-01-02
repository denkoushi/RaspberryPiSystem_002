// 手順づくり(/kiosk/procedure-board と /:procedureId)の操作の組み合わせ点検。
// 画面の保存の列・再送・競合の扱い(useProcedureBoard.ts の本物)を端末2台分動かし、本物の API と DB に対して
// fast-check で操作を並べ、独立した盤面の模型と照合する。
//
// 画面にない送り方: addMaterial(外の取り込みで資料が増える)と ai(AI の処理役を決まった返事で1回ずつ回す)だけは
// 端末の操作ではない。React と react-query は最小の置き物にし、300ms 後の送信・再送の待ち・10秒ごとの作業時間は
// flush / wait の操作で起こす。表示の条件と操作ごとの変更内容は ProcedureBoard.tsx の通りに試験側で書いている。
// 資料の一覧と AI の案の取り直し(画面では定期的)は poll の操作で起こす。
//
// 未確認の範囲: 画面の描画、つかんで置く位置の計算、IntersectionObserver、画面が裏に回る時(visibilitychange)、
// 一覧画面の検索とページ送り、画像の取得、/trial と /metrics、AI の実際の返事、同時に届く要求の行ロックの競合。
//
// 決まり: A 保存された盤面=模型 / C 待ちのない端末の表示=受け取った盤面 / D 送る物が無くなれば受けた操作は全部保存 /
// H 画面の操作が 400 で断られない / I 他の端末の保存が無いのに 409 で断られない / J 却下した案が再び出ない /
// K 集計の数=模型 / Z 500 が出ない。
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';

import * as fc from 'fast-check';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

import type { AsyncCommand } from 'fast-check';

const positive = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};
const SEED = positive('PROCEDURE_BOARD_SEQUENCE_SEED', 20270102);
const RUNS = positive('PROCEDURE_BOARD_SEQUENCE_RUNS', 100);
const MAX_COMMANDS = positive('PROCEDURE_BOARD_SEQUENCE_MAX_COMMANDS', 30);
const TIME_LIMIT_MS = positive('PROCEDURE_BOARD_SEQUENCE_TIME_LIMIT_MS', 240_000);
const REPLAY = process.env.PROCEDURE_BOARD_SEQUENCE_REPLAY?.trim();
const ROOT = resolve(process.cwd(), '../web/src') + '/';

const KINDS = [
  'open', 'offline', 'fault', 'flush', 'wait', 'poll', 'touch', 'place', 'move', 'remove', 'edit', 'finish',
  'addText', 'duplicate', 'resize', 'page', 'format', 'formatDecide', 'decide', 'ghost', 'refresh', 'latest',
  'recover', 'addMaterial', 'ai',
] as const;
type Kind = (typeof KINDS)[number];
type Step = [Kind, number[]];
const WEIGHT: Partial<Record<Kind, number>> = {
  flush: 14, place: 7, poll: 8, decide: 8, ai: 6, move: 4, edit: 3, finish: 4, latest: 4, open: 3,
  ghost: 3, addText: 3, wait: 3, resize: 3, duplicate: 2, page: 2, touch: 2, format: 2, formatDecide: 3,
};

// ---- 独立した盤面の模型 ----
type Item = Record<string, any> & { itemId: string };
type Row = { w: number[]; cols: Item[][] };
type Layout = Row[][];

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const canon = (value: unknown): string => JSON.stringify(value, (_key, v) =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
    : typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v);
const pagesOf = (layout: any): Layout =>
  layout.pages.map((page: any) => page.rows.map((row: any) => ({ w: row.w, cols: row.cols.map((col: any) => col.items) })));
const itemsOf = (pages: Layout) => pages.flat().flatMap((row) => row.cols.flat());

function tidy(pages: Layout): Layout {
  return pages.map((rows) => rows.flatMap((row) => {
    const keep = row.cols.map((items, i) => ({ items, w: row.w[i]! })).filter((col) => col.items.length > 0);
    if (keep.length === 0) return [];
    if (keep.length === 1) return keep[0]!.items.map((item) => ({ w: [1], cols: [[item]] }));
    const total = keep.reduce((sum, col) => sum + col.w, 0);
    return [{ w: keep.map((col) => col.w / total), cols: keep.map((col) => col.items) }];
  }));
}
const take = (pages: Layout, itemId: string): Layout =>
  tidy(pages.map((rows) => rows.map((row) => ({ w: row.w, cols: row.cols.map((col) => col.filter((item) => item.itemId !== itemId)) }))));
// ページ番号は本体と同じ 1 始まり。
function put(pages: Layout, item: Item, target: any): Layout {
  const next = clone(take(pages, item.itemId));
  const rows = next[target.page - 1]!;
  if (target.mode === 'row') rows.splice(target.row, 0, { w: [1], cols: [[item]] });
  else {
    const row = rows[target.row]!;
    if (target.mode === 'col') {
      const figure = item.style === 'figure';
      const besideFigure = row.cols[0]!.every((other) => other.style === 'figure');
      row.cols.splice(target.col, 0, [item]);
      row.w = row.cols.length === 2 && figure !== besideFigure
        ? row.cols.map((col) => (col.every((other) => other.style === 'figure') ? 1 / 3 : 2 / 3))
        : row.cols.map(() => 1 / row.cols.length);
    } else row.cols[target.col]!.splice(target.index, 0, item);
  }
  return tidy(next);
}
function applyPage(pages: Layout, op: any): Layout {
  const next = clone(pages);
  const { page, from, to } = op.payload;
  if (op.type === 'page_added') next.splice(page - 1, 0, []);
  if (op.type === 'page_removed') next.splice(page - 1, 1);
  if (op.type === 'page_moved') next.splice(to - 1, 0, ...next.splice(from - 1, 1));
  return next;
}

// ---- 端末(本物の useProcedureBoard の session を使う) ----
type Timer = { fn: () => void; ms: number; every: boolean };
type Intent = { label: string; apply: (pages: Layout) => Layout };
type Terminal = {
  index: number;
  clientKey: string;
  session: any;
  board: number; // 開いている手順
  materials: any[];
  offline: boolean;
  fault: 'lost-request' | 'lost-reply' | null;
  timers: Map<number, Timer>;
  cleanups: Array<() => void>;
  intents: Map<string, { intent: Intent; mayDrop: boolean }>; // 受けたがまだ保存されていない操作(eventId)
  editing: { itemId: string; kind: string; created?: any; target?: any; text: string } | null;
  sets: Map<string, any>;
};
type Model = {
  id: string; pages: Layout; materials: number; counts: { accepted: number; modified: number; manual: number };
  shown: Set<string>; dismissed: Set<string>;
};

type World = { terminals: Terminal[]; models: Model[] };
type Web = {
  use: (procedureId: string) => { session: any };
  formatPreview: (draft: any, format: any) => any;
  api: any;
  procedureBoardApi: any;
};

const effects: Array<() => void | (() => void)> = [];
const timerOwner: { current: Terminal | null } = { current: null };
const inflight = { count: 0 };

const networkError = (config: unknown) => Object.assign(new Error('Network Error'), { config, isAxiosError: true, code: 'ERR_NETWORK' });

describe('procedure board operation sequences', () => {
  const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
  const enabled = Boolean(url) && (Boolean(ciWorkerDatabaseUrl()) || /test/i.test(new URL(url!).pathname));

  const emit = (result: Record<string, unknown>) => process.stdout.write(`\nOPSEQ_RESULT ${JSON.stringify(result)}\n`);
  const describeFailure = (error: unknown, steps: Step[]) => {
    const message = error instanceof Error ? error.message : String(error);
    const rule = message.match(/決まり[^[\s]*\[[^\]]+\]/)?.[0]
      ?? message.split('\n')[0]!.replace(/[0-9a-f-]{36}/g, '<id>').slice(0, 200);
    return { rule, message: message.slice(0, 600), steps };
  };
  const isDefect = (error: unknown, steps: Step[]) => steps.length > 0 && error instanceof Error
    && (error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError || error.message.includes('決まり'));

  describe.skipIf(!enabled)('with the real API, database and web save queue', () => {
    let app: FastifyInstance;
    let db: any;
    let web: Web;
    let worker: { tick: () => Promise<unknown> };
    const deviceIds: string[] = [];
    const procedureIds: string[] = [];
    const keys: string[] = [];
    const known: Record<string, { count: number; message: string; steps: Step[] }> = {};
    const stats = { commands: {} as Record<string, number>, saves: 0, refused: 0 };
    let world: World;
    let observed: Array<{ terminal: Terminal; path: string; method: string; status: number; body: any; reply: any; dirty: boolean; eventExisted: boolean; serverVersion: number }> = [];
    const dirty = new Set<string>(); // 資料が増えて版が上がるのを待っている手順
    const previousEnv = { database: process.env.DATABASE_URL, hermes: process.env.HERMES_KNOWLEDGE_ENABLED };

    const adapter = async (config: any) => {
      const terminal = world.terminals.find((t) => t.clientKey === config.headers['x-client-key'])!;
      if (terminal.offline) throw networkError(config);
      const target = new URL(web.api.getUri(config), 'http://x');
      const method = config.method.toUpperCase() as 'GET' | 'POST' | 'PUT';
      const body = typeof config.data === 'string' ? JSON.parse(config.data) : undefined;
      const fault = method === 'GET' ? null : terminal.fault;
      if (fault) terminal.fault = null;
      if (fault === 'lost-request') throw networkError(config);
      inflight.count += 1;
      try {
        const procedureId = procedureIds.find((id) => target.pathname.includes(id))!;
        const row = method === 'GET' ? null : await db.knowledgeProcedureBoard.findUnique({ where: { procedureId } });
        const eventIds: string[] = body?.event?.id ? [body.event.id]
          : Array.isArray(body?.events) ? body.events.map((event: any) => event.id)
          : body?.eventId ? [body.eventId] : [];
        const eventExisted = eventIds.length > 0
          && (await db.knowledgeProcedureBoardEvent.count({ where: { id: { in: eventIds } } })) > 0;
        const wasDirty = dirty.has(procedureId);
        const versionOf = async () => (await db.knowledgeProcedureBoard.findUnique({ where: { procedureId } }))?.version;
        const before = await versionOf();
        const res = await app.inject({ method, url: target.pathname + target.search, headers: config.headers.toJSON(), payload: config.data });
        const reply = res.json();
        // 増えた資料は、盤面の版を上げる要求が通るまで待ちのまま(表示の記録では上がらない)。
        if ((await versionOf()) !== before) dirty.delete(procedureId);
        if (method !== 'GET') {
          observed.push({ terminal, path: target.pathname, method, status: res.statusCode, body, reply, dirty: wasDirty, eventExisted, serverVersion: row?.version ?? -1 });
        }
        if (fault === 'lost-reply') throw networkError(config);
        const response = { data: reply, status: res.statusCode, statusText: '', headers: res.headers, config, request: {} };
        if (res.statusCode >= 200 && res.statusCode < 300) return response;
        throw Object.assign(new Error('HTTP ' + res.statusCode + ' ' + res.body.slice(0, 300)), { response, config, isAxiosError: true });
      } finally {
        inflight.count -= 1;
      }
    };

    beforeAll(async () => {
      process.env.DATABASE_URL = url;
      process.env.HERMES_KNOWLEDGE_ENABLED = 'true';
      const { prisma } = await import('../../lib/prisma.js');
      db = prisma;
      const { registerErrorHandler } = await import('../../plugins/error-handler.js');
      const { registerKioskProcedureBoardRoutes } = await import('../kiosk-procedure-boards.js');
      const { getKnowledgeRuntime } = await import('../../services/knowledge/knowledge-runtime.js');
      const { ProcedureBoardWorker } = await import('../../services/knowledge/procedure-board-worker.js');
      app = Fastify({ logger: false });
      registerErrorHandler(app);
      await app.register(async (instance) => registerKioskProcedureBoardRoutes(instance), { prefix: '/api' });
      await app.ready();

      // 決まった返事をする AI。置いていない資料を順に勧め、見出しと食い違いを1つずつ出す。整えるは2つずつ横に並べる。
      const inference = {
        suggest: async (input: any) => {
          const pages = pagesOf(input.layout);
          const placed = new Set(itemsOf(pages).map((item) => item.materialId));
          const free = input.materials.filter((m: any) => !placed.has(m.materialId));
          const placements = free.slice(0, 3).map((m: any, i: number) => ({
            id: `p-${m.materialId}`, materialId: m.materialId,
            ...(i === 1 && pages[0]!.length ? { page: 1, row: 0, col: 1, index: 0, mode: 'col' }
              : { page: 1, row: pages[0]!.length, col: 0, index: 0, mode: 'row' }),
          }));
          const [first, second] = input.materials;
                    return {
            placements,
            headings: [{ id: 'h-1', page: 1, text: '準備' }],
            gaps: [],
            conflicts: first && second
              ? [{ id: 'c-1', materialIds: [first.materialId, second.materialId], quotes: [first.source.text, second.source.text] }]
              : [],
          };
        },
        format: async (input: any) => ({
          pages: pagesOf(input.layout).map((rows, page) => {
            const ids = itemsOf([rows]).map((item) => item.itemId);
            const out: any[] = [];
            for (let i = 0; i < ids.length; i += 2) {
              const pair = ids.slice(i, i + 2);
              out.push({ cols: pair.map((id) => ({ itemIds: [id] })), w: pair.map(() => 1 / pair.length) });
            }
            return { page: page + 1, rows: out };
          }),
          styles: [],
        }),
      };
      worker = new ProcedureBoardWorker({
        repository: getKnowledgeRuntime().procedureBoards.repository, inference: inference as never, logError: () => undefined,
      });

      // 本物の画面の保存の列を読み込む。React と react-query は描画せずに呼べる置き物にする。
      const resolveWeb = createRequire(ROOT + 'main.tsx').resolve;
      const variants = (name: string) => {
        const cjs = resolveWeb(name);
        return [cjs, cjs.replace(/index\.cjs$/, 'index.js')];
      };
      const react = {
        useMemo: (factory: () => unknown) => factory(),
        useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
        useEffect: (effect: () => void) => { effects.push(effect); },
      };
      const query = {
        useQuery: () => ({ data: undefined, error: undefined }),
        useQueryClient: () => ({ invalidateQueries: async () => undefined, fetchQuery: ({ queryFn }: any) => queryFn() }),
      };
      for (const id of variants('react')) vi.doMock(id, () => ({ ...react, default: react }));
      for (const id of variants('@tanstack/react-query')) vi.doMock(id, () => query);
      let clientKey = '';
      vi.doMock(ROOT + 'lib/client-key/index.ts', () => ({
        DEFAULT_CLIENT_KEY: '',
        ensureClientKeyStorageInitialized: () => undefined,
        setClientKeyToStorage: () => undefined,
        resolveClientKey: () => ({ key: clientKey, source: 'storage' }),
      }));
      vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined });
      const hook = await import(ROOT + 'features/procedure-board/useProcedureBoard.ts');
      const { api } = await import(ROOT + 'api/http.ts');
      const { procedureBoardApi } = await import(ROOT + 'features/procedure-board/procedureBoardApi.ts');
      api.defaults.adapter = adapter;
      web = { use: hook.useProcedureBoard, formatPreview: hook.formatPreview, api, procedureBoardApi };
      // 端末ごとの鍵は、その端末の処理を動かす直前に切り替える(画面の要求は列が1本で、順に動かす)。
      setClientKey = (key) => { clientKey = key; };

      // 画面の列が使うタイマーだけを預かり、flush / wait で動かす。
      const realTimeout = globalThis.setTimeout;
      const realClearTimeout = globalThis.clearTimeout;
      const realInterval = globalThis.setInterval;
      const realClearInterval = globalThis.clearInterval;
      let timerId = 1_000_000_000;
      const owners = new Map<number, Terminal>();
      const capture = (real: any, every: boolean) => ((fn: () => void, ms?: number, ...args: unknown[]) => {
        const owner = timerOwner.current;
        if (!owner || !new Error().stack?.includes('useProcedureBoard.ts')) return real(fn, ms, ...args);
        timerId += 1;
        owners.set(timerId, owner);
        owner.timers.set(timerId, { fn, ms: ms ?? 0, every });
        return timerId;
      });
      const release = (real: any) => ((id: any) => {
        const owner = owners.get(id);
        if (owner) { owner.timers.delete(id); owners.delete(id); } else real(id);
      });
      vi.stubGlobal('setTimeout', capture(realTimeout, false));
      vi.stubGlobal('setInterval', capture(realInterval, true));
      vi.stubGlobal('clearTimeout', release(realClearTimeout));
      vi.stubGlobal('clearInterval', release(realClearInterval));
      vi.useFakeTimers({ toFake: ['Date'] });
    }, 120_000);

    let setClientKey: (key: string) => void;

    const cleanup = async () => {
      if (procedureIds.length) {
        const where = { procedureId: { in: procedureIds } };
        const boards = await db.knowledgeProcedureBoard.findMany({ where, select: { id: true } });
        const boardIds = { boardId: { in: boards.map((b: any) => b.id) } };
        await db.knowledgeProcedureBoardAi.deleteMany({ where: boardIds });
        await db.knowledgeProcedureBoardEvent.deleteMany({ where: boardIds });
        await db.knowledgeProcedureBoard.deleteMany({ where });
        await db.knowledgeProcedureMaterial.deleteMany({ where });
        await db.knowledgeProcedure.deleteMany({ where: { id: { in: procedureIds } } });
        procedureIds.length = 0;
      }
      if (deviceIds.length) {
        await db.clientDevice.deleteMany({ where: { id: { in: deviceIds } } });
        deviceIds.length = 0;
      }
    };

    afterAll(async () => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
      await cleanup();
      await app?.close();
      await db?.$disconnect();
      if (previousEnv.database === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousEnv.database;
      if (previousEnv.hermes === undefined) delete process.env.HERMES_KNOWLEDGE_ENABLED;
      else process.env.HERMES_KNOWLEDGE_ENABLED = previousEnv.hermes;
    });

    // ---- 操作の実行 ----
    const as = <T>(terminal: Terminal, run: () => T): T => {
      setClientKey(terminal.clientKey);
      timerOwner.current = terminal;
      return run();
    };
    const settle = async () => {
      let quiet = 0;
      const deadline = performance.now() + 20_000;
      while (quiet < 25) {
        if (performance.now() > deadline) throw new Error('settle timeout');
        await tick();
        quiet = inflight.count === 0 ? quiet + 1 : 0;
      }
    };
    const addMaterial = async (model: Model) => {
      const index = procedureIds.indexOf(model.id);
      model.materials += 1;
      const id = randomUUID();
      const asset = id.replaceAll('-', '').repeat(2);
      const images = model.materials % 2 === 0
        ? [{ id: asset, originalKey: `knowledge-assets/${asset}/original`, displayKey: `knowledge-assets/${asset}/display.jpg` }] : [];
      await db.knowledgeProcedureMaterial.create({ data: {
        id, intakeId: randomUUID(), sourceId: randomUUID(), procedureId: model.id, state: 'assigned', organized: {},
        source: { id, text: `資料${index}-${model.materials}の本文`, capturedAt: '2027-01-01T00:00:00.000Z', images },
      } });
    };

    const close = (terminal: Terminal) => {
      for (const dispose of terminal.cleanups) as(terminal, dispose);
      terminal.cleanups = [];
      terminal.timers.clear();
      terminal.intents.clear();
      terminal.sets.clear();
      terminal.editing = null;
    };
    const open = async (terminal: Terminal, board: number) => {
      close(terminal);
      terminal.board = board;
      const procedureId = world.models[board]!.id;
      effects.length = 0;
      as(terminal, () => {
        terminal.session = web.use(procedureId).session;
        for (const effect of effects.splice(0)) {
          const dispose = effect();
          if (dispose) terminal.cleanups.push(dispose);
        }
      });
      await settle();
      terminal.materials = terminal.offline ? [] : await as(terminal, () => web.procedureBoardApi.materials(procedureId));
    };

    const setup = async (): Promise<World> => {
      await cleanup();
      vi.setSystemTime(new Date('2027-01-02T00:00:00.000Z'));
      observed = [];
      dirty.clear();
      keys.length = 0;
      const models: Model[] = [];
      for (let i = 0; i < 2; i += 1) {
        const id = randomUUID();
        procedureIds.push(id);
        await db.knowledgeProcedure.create({ data: { id, title: `点検${i}`, category: '試験', reviewTier: 'approval_required' } });
        models.push({ id, pages: [[], [], []], materials: 0, counts: { accepted: 0, modified: 0, manual: 0 }, shown: new Set(), dismissed: new Set() });
        for (let m = 0; m < 3; m += 1) await addMaterial(models[i]!);
      }
      const terminals: Terminal[] = [];
      for (let i = 0; i < 2; i += 1) {
        const clientKey = `opseq-board-${randomUUID()}`;
        const device = await db.clientDevice.create({ data: { name: clientKey, apiKey: clientKey, procedureBoardEnabled: true, siteKey: '第2工場' } });
        deviceIds.push(device.id);
        terminals.push({
          index: i, clientKey, session: null, board: 0, materials: [], offline: false, fault: null,
          timers: new Map(), cleanups: [], intents: new Map(), editing: null, sets: new Map(),
        });
      }
      world = { terminals, models };
      for (const terminal of terminals) await open(terminal, 0);
      return world;
    };
    const teardown = async () => {
      if (world) for (const terminal of world.terminals) { terminal.offline = true; close(terminal); }
      await settle();
    };

    // 画面の change(): 受け付けられた時だけ、意図を覚える。
    const change = (terminal: Terminal, intent: Intent, changeFn: (layout: any) => any, event: any, mergeKey?: string) => {
      const before = terminal.session.snapshot();
      let applied = false;
      as(terminal, () => terminal.session.change((layout: any) => {
        applied = true;
        const next = changeFn(layout);
        return { layout: next.layout ?? next, event: typeof event === 'function' ? event(next) : event };
      }, mergeKey));
      return applied && terminal.session.snapshot().draft !== before.draft;
    };
    // 意図は、送られた要求の eventId に結び付ける(結び付く前は列の順に pending に置く)。

    const editLayout = (terminal: Terminal, intent: Intent, next: (layout: any) => any, event: any, mergeKey?: string) => {
      let eventId: string | undefined;
      const randomId = globalThis.crypto.randomUUID.bind(globalThis.crypto);
      const spy = vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(() => {
        const id = randomId();
        eventId ??= id;
        return id;
      });
      try {
        const done = change(terminal, intent, next, event, mergeKey);
        if (done) {
          const id = eventId ?? [...terminal.intents.keys()].at(-1);
          const previous = id ? terminal.intents.get(id) : undefined;
          if (!eventId && previous) {
            // まとめて1件にされた変更(同じ mergeKey)。
            const first = previous.intent;
            previous.intent = { label: intent.label, apply: (pages) => intent.apply(first.apply(pages)) };
          } else terminal.intents.set(id ?? randomUUID(), { intent, mayDrop: false });
        }
        return done;
      } finally {
        spy.mockRestore();
      }
    };

    // ---- 要求の結果を模型へ反映 ----
    const materialStyle = async (materialId: string) =>
      (await db.knowledgeProcedureMaterial.findUnique({ where: { id: materialId } })).source.images.length ? 'figure' : 'body';
    const checkStats = (model: Model, reply: any, label: string) => {
      if (reply.stats && canon(reply.stats) !== canon(model.counts)) {
        throw new Error(`決まりK[集計の食い違い ${label}] 返事=${canon(reply.stats)} 模型=${canon(model.counts)}`);
      }
    };
    const absorb = async () => {
      for (const seen of observed.splice(0)) {
        const { terminal, status, body, reply, path, method } = seen;
        const model = world.models.find((m) => path.includes(m.id))!;
        const label = `${method} ${path.slice(path.indexOf(model.id) + model.id.length).replace(/[0-9a-f-]{36}/g, ':id') || '/'} ${body?.event?.type ?? body?.decision?.action ?? body?.action ?? ''}`;
        if (status >= 500) throw new Error(`決まりZ[500 ${label}] ${JSON.stringify(reply)}`);
        if (status === 400) throw new Error(`決まりH[400 ${label}] 画面の操作が断られた: ${reply.message}`);
        if (status === 409) {
          stats.refused += 1;
          const expected = body?.decision?.expectedVersion ?? body?.version ?? body?.expectedVersion ?? body?.boardVersion;
          if (reply.errorCode !== 'PROCEDURE_BOARD_SUGGESTION_STALE' && !seen.dirty && expected === seen.serverVersion) {
            throw new Error(`決まりI[409 ${label}] 版は合っているのに断られた(${reply.message})`);
          }
          continue;
        }
        if (status >= 400) throw new Error(`決まりH[${status} ${label}] 画面の操作が断られた: ${reply.message}`);
        if (status >= 300) continue;
        if (method === 'PUT') {
          stats.saves += 1;
          const entry = terminal.intents.get(body.event.id);
          if (!seen.eventExisted) {
            if (!entry) throw new Error(`決まりA[知らない保存 ${body.event.type}] 受けた覚えのない操作が保存された`);
            model.pages = entry.intent.apply(model.pages);
            const { type, payload } = body.event;
            if (type === 'material_placed' && !model.shown.has(payload.materialId)) model.counts.manual += 1;
            if (['item_moved', 'item_removed', 'text_edited'].includes(type)) model.counts.modified += 1;
            checkStats(model, reply, type);
          }
          terminal.intents.delete(body.event.id);
        } else if (path.endsWith('/events')) {
          for (const event of body.events) if (event.type === 'placement_shown') model.shown.add(event.payload.materialId);
        } else if (path.endsWith('/decisions') && !seen.eventExisted) {
          const set = terminal.sets.get(path.split('/').at(-2)!);
          const decision = body.decision ?? body;
          const placement = set?.placements.find((p: any) => p.id === decision.proposalId);
          const heading = set?.headings.find((h: any) => h.id === decision.proposalId);
          const proposed = placement
            ? { page: placement.page, row: placement.row, col: placement.col, index: placement.index, mode: placement.mode }
            : heading && { page: heading.page, row: 0, col: 0, index: 0, mode: 'row' };
          const target = decision.action === 'relocate' ? decision.target : proposed;
          if (placement && decision.action !== 'select_conflict') {
            if (decision.action === 'dismiss') model.dismissed.add(placement.materialId);
            else {
              model.pages = put(model.pages, {
                itemId: decision.itemId, kind: 'material', materialId: placement.materialId,
                origin: 'ai-accepted', style: await materialStyle(placement.materialId),
              }, target);
            }
            if (decision.action === 'accept') model.counts.accepted += 1;
            else model.counts.modified += 1;
          } else if (heading && decision.action !== 'dismiss') {
            model.pages = put(model.pages, {
              itemId: decision.itemId, kind: 'text', textKind: 'title', style: 'heading', text: heading.text, origin: 'human',
            }, target);
            if (decision.action === 'relocate') model.counts.modified += 1;
          }
          checkStats(model, reply, `decision ${decision.action}`);
        } else if (path.endsWith('/decision') && !seen.eventExisted && body.action === 'accept') {
          const job = await db.knowledgeProcedureBoardAi.findUnique({ where: { id: path.split('/').at(-2)! } });
          const byId = new Map(itemsOf(model.pages).map((item) => [item.itemId, item]));
          model.pages = tidy(model.pages.map((_rows, page) => job.result.pages[page].rows.map((row: any) => (
            { w: row.w, cols: row.cols.map((col: any) => col.itemIds.map((id: string) => byId.get(id)!)) }))));
        }
      }
    };

    const verify = async () => {
      await absorb();
      for (const model of world.models) {
        const board = await db.knowledgeProcedureBoard.findUnique({ where: { procedureId: model.id } });
        if (!board) continue;
        const actual = canon(pagesOf(board.layout));
        if (actual !== canon(model.pages)) {
          throw new Error(`決まりA[盤面の食い違い] 保存=${actual.slice(0, 220)} 模型=${canon(model.pages).slice(0, 220)}`);
        }
      }
      for (const terminal of world.terminals) {
        const state = terminal.session.snapshot();
        if (state.stopped || state.pending > 0 || state.busy || !state.board) continue;
        if (canon(state.draft) !== canon(state.board.layout)) throw new Error('決まりC[表示の食い違い] 送る物が無いのに表示が受け取った盤面と違う');
        // 「最新から再開」は、新しい盤面に当てられない操作を捨てる(下書きは画面に残る)。
        for (const [id, entry] of terminal.intents) if (entry.mayDrop) terminal.intents.delete(id);
        if (terminal.intents.size > 0) {
          throw new Error(`決まりD[保存もれ ${[...terminal.intents.values()][0]!.intent.label}] 受けた操作が保存されないまま消えた`);
        }
      }
    };

    // 不具合として数え、試験は落とさない(COUNT_ONLY)。
    const note = (rule: string, message: string) => {
      const found = known[rule] ?? (known[rule] = { count: 0, message, steps: [...current.executed] });
      found.count += 1;
    };
    const current = { executed: [] as Step[], flagged: new Set<string>() };
    // 端末が止まった時の理由を調べ、画面で触っていないのに止まる形を数える。
    const inspectStops = () => {
      for (const terminal of world.terminals) {
        const state = terminal.session.snapshot();
        const key = `${terminal.index}:${terminal.board}`;
        if (!state.stopped || current.flagged.has(key)) continue;
        current.flagged.add(key);
        const model = world.models[terminal.board]!;
        const mine = observed.filter((seen) => seen.terminal === terminal && seen.path.includes(model.id) && seen.status >= 400);
        for (const seen of mine) {
          const types: string[] = seen.body?.events?.map((event: any) => event.type) ?? [];
          if (seen.status === 409 && types.length && terminal.intents.size === 0) {
            note('E 見ただけの端末が止まる', `表示・操作の記録(${types.join(',')})が古い版で送られ 409`);
          }
          if (seen.status === 400 && String(seen.reply.message).includes('作業時間')) {
            note('F 通信が切れた後に作業時間で止まる', String(seen.reply.message));
          }
          const moved = seen.body?.event?.type === 'item_moved' ? seen.body.event.payload : null;
          if (seen.status === 400 && moved && canon(moved.from) === canon(moved.to)) {
            note('L 横並びの左の物を上へ動かすと保存できず止まる', String(seen.reply.message));
          }
          if (seen.status === 409 && seen.path.endsWith('/decisions') && seen.eventExisted) {
            note('G 返事が届かなかった提案の採否が再送で止まる', String(seen.reply.message));
          }
        }
      }
    };

    class Screens {
      readonly executed: Step[] = [];
      readonly outcomes: string[] = [];
      constructor() { current.executed = this.executed; current.flagged.clear(); }

      async step(step: Step) {
        // 途中で落ちた時も流し直せるように、動かす前に手順へ入れる。
        this.executed.push(step);
        const ran = await this.run(step);
        this.outcomes.push(ran ? 'o' : '-');
        if (!ran) { this.executed.pop(); return; }
        stats.commands[step[0]] = (stats.commands[step[0]] ?? 0) + 1;
        inspectStops();
        // 既知として数えた 400 は照合から外す(断られた操作は保存されないので模型も変えない)。
        observed = observed.filter((seen) => !(seen.status === 400 && this.isKnownRefusal(seen)));
        await verify();
      }

      private isKnownRefusal(seen: (typeof observed)[number]) {
        if (String(seen.reply.message).includes('作業時間')) return true;
        const moved = seen.body?.event?.type === 'item_moved' ? seen.body.event.payload : null;
        return Boolean(moved) && canon(moved.from) === canon(moved.to);
      }

      /** 画面の送信の予約(300ms 後、または再送の待ち)を、その時間を進めてから動かす。 */
      private async send(terminal: Terminal) {
        const timer = [...terminal.timers].find(([, t]) => !t.every);
        if (!timer) return false;
        terminal.timers.delete(timer[0]);
        vi.setSystemTime(Date.now() + timer[1].ms);
        as(terminal, timer[1].fn);
        await settle();
        return true;
      }

      private async run([kind, n]: Step): Promise<boolean> {
        const [a = 0, b = 0, c = 0, d = 0, e = 0] = n;
        const terminal = world.terminals[a % 4 === 1 ? 1 : 0]!; // 主に1台目が編集し、2台目が時々触る
        const session = terminal.session;
        const model = world.models[terminal.board]!;
        const state = session.snapshot();
        const draft = state.draft;
        const disabled = state.forbidden || state.stopped;
        const editing = terminal.editing;
        const ready = Boolean(draft) && !disabled && !editing;
        const pages: Layout = draft ? pagesOf(draft) : [];
        const items = itemsOf(pages);
        const item = items.length ? items[b % items.length]! : undefined;
        // 画面のつかんで置く位置: 行の間、3列未満の行の横、2列以上の行の列の中。
        const dropTarget = (base: Layout, at: number) => {
          const page = at + 1;
          const rows = base[at]!;
          const row = c % (rows.length + 1);
          const cols = rows[row]?.cols;
          if (cols && d % 3 === 1 && cols.length < 3) return { page, row, col: e % (cols.length + 1), index: 0, mode: 'col' };
          if (cols && d % 3 === 2 && cols.length > 1) {
            const col = e % cols.length;
            return { page, row, col, index: e % (cols[col]!.length + 1), mode: 'in' };
          }
          return { page, row, col: 0, index: 0, mode: 'row' };
        };
        const touch = (materialId?: string) => as(terminal, () => session.touch(materialId));
        const send = async (run: () => unknown) => { as(terminal, run); await settle(); };

        switch (kind) {
          case 'open': await open(terminal, b % 2); current.flagged.delete(`${terminal.index}:${b % 2}`); return true;
          case 'offline': terminal.offline = !terminal.offline; return true;
          case 'fault': if (terminal.offline) return false; terminal.fault = b % 2 ? 'lost-reply' : 'lost-request'; return true;
          case 'flush': return this.send(terminal);
          case 'wait': {
            // 時間が経つ画面では、300ms 後の送信は必ず先に起きる。10秒ごとの記録の後の送信も起きる。
            for (const other of world.terminals) await this.send(other);
            vi.setSystemTime(Date.now() + [2_000, 11_000, 45_000][b % 3]!);
            for (const other of world.terminals) {
              for (const timer of [...other.timers.values()].filter((t) => t.every)) as(other, timer.fn);
            }
            for (const other of world.terminals) await this.send(other);
            return true;
          }
          case 'poll': {
            if (terminal.offline || !state.board) return false;
            await as(terminal, async () => {
              terminal.materials = await web.procedureBoardApi.materials(model.id);
              try {
                const suggestions = await web.procedureBoardApi.suggestions(model.id);
                for (const set of [suggestions.current, suggestions.previous]) if (set) terminal.sets.set(set.id, set);
                session.receive(suggestions);
                this.checkDismissed(suggestions, model);
              } catch (error) {
                if (error instanceof Error && error.message.includes('決まり')) throw error;
                session.readError(error);
              }
              // 画面は整える案の結果が出るまで取り直す。
              const format = session.snapshot().format;
              if (format && !['ready', 'stale', 'failed', 'accepted', 'reverted'].includes(format.status)) {
                session.receiveFormat(await web.procedureBoardApi.format(model.id, format.proposalId));
              }
            });
            await settle();
            return true;
          }
          case 'touch': {
            if (!ready) return false;
            const material = terminal.materials.length ? terminal.materials[b % terminal.materials.length] : undefined;
            touch(c % 2 ? material?.materialId : undefined);
            return true;
          }
          case 'place': {
            if (!ready) return false;
            const placed = new Set(items.map((i) => i.materialId));
            const free = terminal.materials.filter((m) => !placed.has(m.materialId));
            if (!free.length) return false;
            const material = free[b % free.length];
            const next: Item = {
              itemId: randomUUID(), kind: 'material', materialId: material.materialId, origin: 'human',
              style: material.images.length || material.pdf ? 'figure' : 'body',
            };
            const target = dropTarget(pages, e % pages.length);
            touch(material.materialId);
            return editLayout(terminal, { label: 'material_placed', apply: (p) => put(p, next, target) },
              (layout) => this.placeReal(layout, next, target),
              (result: any) => ({ type: 'material_placed', payload: { itemId: next.itemId, materialId: material.materialId, to: result.to } }));
          }
          case 'move': {
            if (!ready || !item) return false;
            const base = take(pages, item.itemId);
            const target = dropTarget(base, e % base.length);
            const from = this.position(draft, item.itemId);
            touch(item.materialId);
            const moved = item;
            return editLayout(terminal, { label: 'item_moved', apply: (p) => put(p, moved, target) },
              (layout) => this.placeReal(layout, moved, target),
              (result: any) => ({ type: 'item_moved', payload: { itemId: moved.itemId, from, to: result.to } }));
          }
          case 'remove': {
            if (!ready || !item) return false;
            return editLayout(terminal, { label: 'item_removed', apply: (p) => take(p, item.itemId) },
              (layout) => this.web.removeItem(layout, item.itemId), { type: 'item_removed', payload: { itemId: item.itemId } });
          }
          case 'edit': {
            if (!ready || !item) return false;
            as(terminal, () => session.busy(true));
            terminal.editing = { itemId: item.itemId, kind: item.kind, text: item.text ?? item.override ?? '' };
            return true;
          }
          case 'addText': {
            if (!ready) return false;
            const textKind = ['title', 'subtitle', 'body'][b % 3]!;
            const created: Item = {
              itemId: randomUUID(), kind: 'text', textKind, text: '', origin: 'human',
              style: textKind === 'title' ? 'heading' : textKind === 'subtitle' ? 'subheading' : 'body',
            };
            const page = c % pages.length + 1;
            const position = d % 2 && item ? this.position(draft, item.itemId) : undefined;
            const selected = position?.page === page ? position : undefined;
            const target = { page, row: selected ? selected.row + 1 : textKind === 'title' ? 0 : pages[page - 1]!.length, col: 0, index: 0, mode: 'row' };
            as(terminal, () => session.busy(true));
            terminal.editing = { itemId: created.itemId, kind: 'text', created, target, text: '' };
            return true;
          }
          case 'finish': {
            if (!editing) return false;
            if (disabled && b % 4) return false; // 止まった画面では確定できない。取り消し(Escape)だけ。
            const text = ['手順の文', ' ', '直した文'][c % 3]!;
            if (b % 4 && draft) {
              if (editing.created) {
                if (text.trim()) {
                  const next = { ...editing.created, text };
                  editLayout(terminal, { label: 'text_created', apply: (p) => put(p, next, editing.target) },
                    (layout) => this.placeReal(layout, next, editing.target), { type: 'text_created', payload: { itemId: next.itemId } });
                }
              } else if (text.trim()) {
                const rewrite = (p: Layout): Layout => p.map((rows) => rows.map((row) => ({
                  w: row.w,
                  cols: row.cols.map((col) => col.map((i) => i.itemId !== editing.itemId ? i
                    : i.kind === 'text' ? { ...i, text } : { ...i, override: text })),
                })));
                editLayout(terminal, { label: 'text_edited', apply: rewrite },
                  (layout) => ({
                    ...layout,
                    pages: layout.pages.map((page: any) => ({ ...page, rows: page.rows.map((row: any) => ({
                      ...row,
                      cols: row.cols.map((col: any) => ({ ...col, items: col.items.map((i: any) => i.itemId !== editing.itemId ? i
                        : i.kind === 'text' ? { ...i, text } : { ...i, override: text }) })),
                    })) })),
                  }),
                  { type: 'text_edited', payload: { itemId: editing.itemId } }, `text:${editing.itemId}`);
              }
            }
            terminal.editing = null;
            as(terminal, () => session.busy(false));
            await settle();
            return true;
          }
          case 'duplicate': {
            if (!ready || !item) return false;
            const position = this.position(draft, item.itemId);
            const copy = { ...item, itemId: randomUUID() };
            const target = { page: position.page, row: position.row + 1, col: 0, index: 0, mode: 'row' };
            return editLayout(terminal, { label: 'item_duplicated', apply: (p) => put(p, copy, target) },
              (layout) => this.placeReal(layout, copy, target), { type: 'item_duplicated', payload: { itemId: copy.itemId, sourceItemId: item.itemId } });
          }
          case 'resize': {
            if (!ready) return false;
            const splits = pages.flatMap((rows, page) => rows.flatMap((row, index) => row.cols.length > 1 ? [{ page: page + 1, row: index }] : []));
            if (!splits.length) return false;
            const at = splits[b % splits.length]!;
            const percent = (c % 9 + 1) / 10;
            const resize = (p: Layout): Layout => {
              const next = clone(p);
              const row = next[at.page - 1]?.[at.row];
              if (!row || row.cols.length < 2) return next;
              const pair = row.w[0]! + row.w[1]!;
              const left = Math.min(pair - 0.15, Math.max(0.15, pair * percent));
              row.w[0] = left;
              row.w[1] = pair - left;
              return next;
            };
            return editLayout(terminal, { label: 'columns_resized', apply: resize },
              (layout) => {
                const widths = resize(pagesOf(layout));
                return { ...layout, pages: layout.pages.map((page: any, i: number) => ({
                  ...page, rows: page.rows.map((row: any, j: number) => ({ ...row, w: widths[i]![j]!.w })),
                })) };
              }, { type: 'columns_resized', payload: at }, `width:${at.page}:${at.row}`);
          }
          case 'page': {
            if (!ready) return false;
            const total = pages.length;
            const page = c % total + 1;
            const op = b % 3 === 0 ? (total < this.web.MAX_PAGES ? { type: 'page_added' as const, payload: { page: total + 1 } } : null)
              : b % 3 === 1 ? (total > 1 ? { type: 'page_removed' as const, payload: { page } } : null)
              : (total > 1 ? { type: 'page_moved' as const, payload: { from: page, to: (page + d % (total - 1)) % total + 1 } } : null);
            if (!op) return false;
            return editLayout(terminal, { label: op.type, apply: (p) => applyPage(p, op) },
              (layout) => this.web.applyPageOperation(layout, op), op);
          }
          case 'format': {
            if (disabled || !draft || state.format) return false; // 案がある間は「戻す」「採用」に替わる
            await send(() => session.requestFormat());
            return true;
          }
          case 'formatDecide': {
            const format = session.snapshot().format;
            if (disabled || !draft || !format) return false;
            const preview = format.boardVersion === state.board.version && state.pending === 0 && web.formatPreview(draft, format);
            const action = b % 2 ? 'accept' : 'revert';
            if (action === 'accept' && !preview) return false;
            await send(() => session.decideFormat(action));
            return true;
          }
          case 'decide':
          case 'ghost': {
            const set = state.suggestions?.current ?? state.suggestions?.previous;
            const stale = !set || set.stale || set.boardVersion !== state.board?.version || state.pending > 0 || state.stopped;
            if (!set || !draft) return false;
            const placed = new Set(items.map((i) => i.materialId));
            const ghosts = [...set.placements.filter((p: any) => !placed.has(p.materialId)), ...set.headings];
            if (kind === 'ghost') {
              if (stale || !ghosts.length) return false;
              as(terminal, () => session.show(ghosts[b % ghosts.length].id));
              return true;
            }
            if (stale || disabled || editing) return false;
            const conflicts = set.conflicts ?? [];
            if (conflicts.length && c % 5 === 4) {
              const conflict = conflicts[b % conflicts.length];
              await send(() => session.decide(set.id, { proposalId: conflict.id, action: 'select_conflict', selectedMaterialId: conflict.materialIds[d % 2] }));
              return true;
            }
            if (!ghosts.length) return false;
            const ghost = ghosts[b % ghosts.length];
            const isPlacement = 'materialId' in ghost;
            const target = dropTarget(pages, e % pages.length);
            const proposed = isPlacement ? ghost : { page: ghost.page, row: 0, col: 0, index: 0, mode: 'row' };
            const moved = (['page', 'row', 'col', 'index', 'mode'] as const).some((key) => proposed[key] !== (target as any)[key]);
            const action = c % 3 === 0 ? 'dismiss' : c % 3 === 1 && moved ? 'relocate' : 'accept';
            await send(() => session.decide(set.id, action === 'dismiss' ? { proposalId: ghost.id, action }
              : action === 'accept' ? { proposalId: ghost.id, action, itemId: randomUUID() }
              : { proposalId: ghost.id, action, itemId: randomUUID(), target: target as never }));
            return true;
          }
          case 'refresh': if (!state.stopped || state.latest) return false; await send(() => session.refresh()); return true;
          case 'latest': {
            if (!state.latest || state.forbidden) return false;
            for (const entry of terminal.intents.values()) entry.mayDrop = true;
            current.flagged.delete(`${terminal.index}:${terminal.board}`);
            await send(() => session.latest());
            return true;
          }
          case 'recover': if (!state.recovery || editing) return false; await send(() => session.recover()); return true;
          case 'addMaterial': {
            const target = world.models[b % 2]!;
            if (target.materials >= 6) return false;
            await addMaterial(target);
            dirty.add(target.id);
            return true;
          }
          case 'ai': {
            const ids = world.models.map((m) => m.id);
            let ran = false;
            for (let i = 0; i < 12; i += 1) {
              const left = await db.knowledgeProcedureBoardAi.count({ where: { board: { procedureId: { in: ids } }, state: 'pending' } });
              if (!left) break;
              await worker.tick();
              ran = true;
            }
            return ran;
          }
        }
      }

      private web!: any;
      use(real: any) { this.web = real; return this; }

      private position(layout: any, itemId: string) {
        return this.web.boardItems(layout).find((entry: any) => entry.item.itemId === itemId)!.at;
      }

      private placeReal(layout: any, item: Item, target: any) {
        const next = this.web.placeItem(layout, item, target);
        return { layout: next, to: this.position(next, item.itemId) };
      }

      private checkDismissed(suggestions: any, model: Model) {
        const set = suggestions.current;
        if (!set || set.stale) return;
        const again = set.placements.find((p: any) => model.dismissed.has(p.materialId));
        if (again) throw new Error(`決まりJ[却下した案の再表示] ${again.id}`);
      }
    }

    let layoutFns: any;
    const newScreens = async () => {
      layoutFns ??= await import(ROOT + 'features/procedure-board/procedureBoardLayout.ts');
      return new Screens().use(layoutFns);
    };

    // 手で見つけた順序。known は今の本体で数えられる不具合。
    const FIXED: Array<{ id: string; known: string[]; steps: Step[] }> = [
      { id: 'place-save-and-page-operations', known: [], steps: [
        ['place', [0, 0, 0, 0, 0]], ['flush', [0]], ['place', [0, 0, 1, 1, 0]], ['page', [0, 0]], ['flush', [0]], ['flush', [0]],
        ['addText', [0, 0, 0, 0]], ['finish', [0, 1, 0]], ['flush', [0]],
      ] },
      { id: 'suggestion-accept-and-format', known: [], steps: [
        ['ai', [0]], ['poll', [0]], ['decide', [0, 0, 2]], ['flush', [0]], ['ai', [0]], ['format', [0]], ['flush', [0]],
        ['ai', [0]], ['poll', [0]], ['formatDecide', [0, 1]], ['flush', [0]],
      ] },
      { id: 'viewer-stopped-by-old-version-record', known: ['E 見ただけの端末が止まる'], steps: [
        ['place', [0, 0, 0, 0, 0]], ['flush', [0]], ['touch', [1, 0, 1]], ['wait', [0, 1]],
      ] },
      { id: 'drag-left-column-up', known: ['L 横並びの左の物を上へ動かすと保存できず止まる'], steps: [
        ['place', [0, 0, 0, 0, 0]], ['flush', [0]], ['place', [0, 0, 0, 1, 0]], ['flush', [0]], ['move', [0, 0, 0, 0, 0]], ['flush', [0]],
      ] },
      { id: 'work-records-after-offline', known: ['F 通信が切れた後に作業時間で止まる'], steps: [
        ['offline', [0]], ['touch', [0, 0, 1]], ['wait', [0, 1]], ['wait', [0, 1]], ['offline', [0]], ['flush', [0]],
      ] },
      { id: 'decision-reply-lost', known: ['G 返事が届かなかった提案の採否が再送で止まる'], steps: [
        ['ai', [0]], ['poll', [0]], ['touch', [0, 0, 1]], ['ghost', [0, 0]], ['flush', [0]], ['fault', [0, 1]],
        ['decide', [0, 0, 2]], ['flush', [0]], ['wait', [0, 0]],
      ] },
    ];

    it('replays fixed operation sequences', async () => {
      const wanted = REPLAY ? (JSON.parse(REPLAY) as Array<{ id: string; steps: Step[] }>).map((r) => ({ ...r, known: null })) : FIXED;
      const problems: string[] = [];
      for (const scenario of wanted) {
        for (const key of Object.keys(known)) delete known[key];
        let failure: ReturnType<typeof describeFailure> | undefined;
        let screens: Screens | undefined;
        let thrown: unknown;
        try {
          await setup();
          screens = await newScreens();
          for (const step of scenario.steps) await screens.step(step);
        } catch (error) {
          thrown = error;
          failure = describeFailure(error, screens?.executed ?? []);
        } finally {
          await teardown();
        }
        const outcomes = screens?.outcomes.join('') ?? '';
        const found = Object.keys(known).sort();
        // 点検の道具の流し直しは、他の試験と同じ形(決まりの失敗は rule、準備などの失敗は error)で返す。
        if (REPLAY) {
          emit(!failure ? { type: 'replay', id: scenario.id, ok: true }
            : isDefect(thrown, screens?.executed ?? []) ? { type: 'replay', id: scenario.id, ok: false, rule: failure.rule, message: failure.message }
              : { type: 'replay', id: scenario.id, error: failure.message });
        }
        if (failure) problems.push(`${scenario.id}: ${failure.message}`);
        if (scenario.known && outcomes !== 'o'.repeat(scenario.steps.length)) problems.push(`${scenario.id}: outcomes ${outcomes}`);
        // 直れば数えられなくなる(落とさない)。想定外の不具合が出た時だけ落とす。
        if (scenario.known && found.some((rule) => !scenario.known!.includes(rule))) problems.push(`${scenario.id}: ${found.join()}`);
      }
      expect(problems).toEqual([]);
    }, 120_000);

    const arbs = fc.commands(
      [fc.constantFrom(...KINDS.flatMap((kind) => Array<Kind>(WEIGHT[kind] ?? 1).fill(kind))).chain((kind) =>
        fc.array(fc.nat(239), { minLength: 6, maxLength: 6 }).map((n) => new Command([kind, n])))],
      { maxCommands: MAX_COMMANDS, size: 'max' },
    );

    it.skipIf(Boolean(REPLAY))('agrees with an independent model over random sequences', async () => {
      for (const key of Object.keys(known)) delete known[key];
      Object.assign(stats, { commands: {}, saves: 0, refused: 0 });
      let runs = 0;
      let failure: ReturnType<typeof describeFailure> | null = null;
      let other: string | null = null;
      let active: Promise<void> | undefined;
      const result = await fc.check(
        fc.asyncProperty(arbs, async (commands) => {
          let screens: Screens | undefined;
          active = (async () => {
            try {
              await setup();
              screens = await newScreens();
              await fc.asyncModelRun(() => ({ model: {}, real: screens! }), commands);
              runs += 1;
            } catch (error) {
              if (isDefect(error, screens?.executed ?? [])) failure = describeFailure(error, [...screens!.executed]);
              else other = (error instanceof Error ? error.stack ?? error.message : String(error)).slice(0, 900);
              throw error;
            } finally {
              await teardown();
            }
          })();
          await active;
        }),
        { seed: SEED, numRuns: RUNS, interruptAfterTimeLimit: TIME_LIMIT_MS, markInterruptAsFailure: false, endOnFailure: false },
      );
      await active?.catch(() => undefined);
      const error = other ?? (result.failed && !failure ? String(result.errorInstance ?? 'failed').slice(0, 900) : null);
      emit({ type: 'random', seed: SEED, runs, saves: stats.saves, commands: stats.commands, refused: stats.refused,
        known, interrupted: result.interrupted, failure, error });
      expect({ failure, error }).toEqual({ failure: null, error: null });
    }, 900_000);

    class Command implements AsyncCommand<object, Screens> {
      constructor(private readonly stepValue: Step) {}
      check = () => true;
      run = async (_model: object, screens: Screens) => { await screens.step(this.stepValue); };
      toString = () => JSON.stringify(this.stepValue);
      [fc.cloneMethod] = () => new Command(this.stepValue);
    }
  });
});
