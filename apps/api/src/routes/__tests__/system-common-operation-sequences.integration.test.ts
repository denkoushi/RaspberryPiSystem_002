/**
 * システム共通（状態を見る画面、画面操作の記録、保存した画像の配信）の操作の組み合わせ点検。
 * 画像の保存と削除、端末の定期連絡のような変化の間に、状態を見る要求と画像の読み出し（無いもの・変なパスを含む）を挟み、
 * 見る要求で DB とファイルが何も変わらないことと、保存した画像が同じ中身で読め、無い物はエラーになるだけで落ちないことを確かめる。
 *
 * 流さない操作: DGX・ローカル AI・インターネットへの接続、反映（デプロイ）の確認応答と描画の一時停止、
 * 監視の通知の受け口、画像を送り込む各画面の受け口（保存は保存の部品を直接呼ぶ）。
 * 結果の行（OPSEQ_RESULT）は operation-sequence-harness.ts が出す。
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Fastify from 'fastify';
import sharp from 'sharp';
import { expect } from 'vitest';

import { countKnown, defineOperationSequences, pick, type Kind, type Op, type Out, type World } from './operation-sequence-harness.js';

const STORAGE_500 = 'SYSTEM_STORAGE_500[階層つきや .. を含むパス、長すぎる名前で画像を開くと、見つからない(404)や指定の誤り(400)ではなく読み込み失敗(500)になる]';

const STORES = ['photo', 'pdf', 'pdfPage', 'drawing', 'illustration', 'genre', 'procedureImage', 'asset'] as const;
type Store = (typeof STORES)[number];
type Model = { images: Record<string, { store: Store; alive: boolean }>; seen: number };

/** DB とファイルの今の中身をひとまとめにする。 */
async function snapshot(db: { $queryRawUnsafe: <T>(query: string) => Promise<T> }, root: string) {
  const tables = await db.$queryRawUnsafe<Array<{ name: string }>>(
    `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`,
  );
  const rows: Record<string, string> = {};
  const query = tables.map(({ name }) => `SELECT '${name}' AS name, count(*)::text || ':' || COALESCE(md5(string_agg(t::text, ',' ORDER BY t::text)), '') AS value FROM "${name}" t`).join(' UNION ALL ');
  for (const row of await db.$queryRawUnsafe<Array<{ name: string; value: string }>>(query)) rows[row.name] = row.value;
  const files: Record<string, string> = {};
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else files[path.relative(root, full)] = createHash('sha256').update(await readFile(full)).digest('hex');
    }
  };
  await walk(root);
  return { rows, files };
}

/** 画面が状態を見るために呼ぶ要求と、許される応答。 */
const VIEWS: Array<{ told: string; url: string; auth: 'admin' | 'key' | 'none'; statuses: number[]; method?: 'POST'; body?: object }> = [
  { told: '稼働状態', url: '/system/health', auth: 'none', statuses: [200] },
  { told: '温度と負荷', url: '/system/system-info', auth: 'none', statuses: [200] },
  { told: '接続状態', url: '/system/network-mode', auth: 'none', statuses: [200] },
  { told: '監視の数値', url: '/system/metrics', auth: 'none', statuses: [200] },
  { told: '反映の状態', url: '/system/deploy-status', auth: 'key', statuses: [200] },
  { told: '反映の端末名', url: '/system/deploy-status/identity', auth: 'key', statuses: [200] },
  { told: '反映の準備状態', url: '/system/deploy-readiness/internal', auth: 'none', statuses: [200] },
  { told: 'エラーの記録', url: '/system/debug/logs', auth: 'admin', statuses: [200] },
  { told: '要求の記録', url: '/system/debug/requests', auth: 'admin', statuses: [200] },
  { told: '鍵なしで要求の記録', url: '/system/debug/requests', auth: 'none', statuses: [401] },
  { told: 'AI が使えるか', url: '/system/local-llm/availability', auth: 'key', statuses: [200] },
  { told: 'AI の状態', url: '/system/local-llm/status', auth: 'admin', statuses: [503] },
  { told: 'DGX の状況', url: '/system/dgx-resource/overview', auth: 'admin', statuses: [200] },
  { told: 'DGX の履歴', url: '/system/dgx-resource/events', auth: 'admin', statuses: [200] },
  { told: '画面操作の記録', url: '/telemetry/ui-events', auth: 'key', statuses: [202], method: 'POST', body: { events: [{ type: 'page_view', screen: '/admin' }] } },
  { told: '壊れた画面操作の記録', url: '/telemetry/ui-events', auth: 'key', statuses: [400], method: 'POST', body: { events: [] } },
];

/** 無い物や変なパス。{prefix} は保存先ごとの URL の頭。 */
const PLAIN_PATHS = ['nothing.jpg', `${randomUUID()}.jpg`, `${randomUUID()}.png`];
const BAD_PATHS = [
  ...PLAIN_PATHS, '2027/01/none.jpg', '', '..%2F..%2Fetc%2Fpasswd', '%2e%2e/%2e%2e/etc/passwd',
  '%E0%A4%A', 'a.txt', 'dir', `${'a'.repeat(300)}.jpg`,
];
const PREFIXES = [
  '/storage/photos/', '/storage/thumbnails/', '/storage/pdfs/', '/storage/pdf-pages/none/', '/storage/part-measurement-drawings/',
  '/storage/pallet-machine-illustrations/', '/storage/measuring-instrument-genres/', '/storage/assembly-procedure-images/', '/storage/assembly-procedure-assets/',
];

async function openWorld() {
  const keys = ['FILE_STORAGE_ROOT', 'PHOTO_STORAGE_DIR', 'DEPLOY_STATUS_FILE_PATH', 'NETWORK_STATUS_OVERRIDE'];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const root = await mkdtemp(path.join(tmpdir(), 'opseq-system-'));
  Object.assign(process.env, {
    FILE_STORAGE_ROOT: root, PHOTO_STORAGE_DIR: root, DEPLOY_STATUS_FILE_PATH: path.join(root, 'deploy-status.json'),
    NETWORK_STATUS_OVERRIDE: 'local_network_only',
  });
  await writeFile(process.env.DEPLOY_STATUS_FILE_PATH!, JSON.stringify({ version: 2, kioskByClient: {} }));
  await mkdir(path.join(root, 'photos', 'dir'), { recursive: true });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error('network is forbidden in this test'); }) as typeof fetch;

  const { prisma: db } = await import('../../lib/prisma.js');
  const { registerErrorHandler } = await import('../../plugins/error-handler.js');
  const { registerSystemRoutes } = await import('../system/index.js');
  const { registerStorageRoutes } = await import('../storage/index.js');
  const { registerUiEventsRoutes } = await import('../telemetry/ui-events.js');
  const { PhotoStorage } = await import('../../lib/photo-storage.js');
  const { PdfStorage, PDF_PAGES_DIR } = await import('../../lib/pdf-storage.js');
  const { PartMeasurementDrawingStorage } = await import('../../lib/part-measurement-drawing-storage.js');
  const { PalletMachineIllustrationStorage } = await import('../../lib/pallet-machine-illustration-storage.js');
  const { MeasuringInstrumentGenreImageStorage } = await import('../../lib/measuring-instrument-genre-image-storage.js');
  const { AssemblyProcedureImageStorage } = await import('../../lib/assembly-procedure-image-storage.js');
  const { getAssemblyProcedureAssetStorage } = await import('../../services/assembly-procedure-assets/local-assembly-procedure-asset-storage.adapter.js');
  const { createTestUser } = await import('./helpers.js');

  const app = Fastify();
  registerErrorHandler(app);
  // 本体が起動時に足す部品は、止まっている状態の代わりを置く。
  app.decorate('signageRenderScheduler', { getTelemetrySnapshot: () => ({ isRunning: false, isRendering: false, skipCount: 0, workerPid: null, runner: 'in-process', lastRenderDurationMs: null }) } as never);
  app.decorate('schedulerRuntimeState', { snapshot: () => ({ enabled: false, role: 'stopped', databaseConnection: 'not-used' }) } as never);
  app.decorate('planningBoardWarmup', { status: 'ready' } as never);
  app.decorate('deployReadinessObservability', { snapshot: () => ({ windowSeconds: 60, sampleCount: 0, serverErrorCount: 0, errorRate: 0 }), recordResponse: () => undefined } as never);
  app.decorate('localLlmGateway', { getStatus: async () => ({ configured: false, health: { ok: false } }) } as never);
  await app.register(async (api) => {
    await registerSystemRoutes(api);
    registerStorageRoutes(api);
    registerUiEventsRoutes(api);
  }, { prefix: '/api' });

  const admin = await createTestUser('ADMIN');
  const prefix = `opseq-sys-${randomUUID().slice(0, 8)}`;
  const device = await db.clientDevice.create({ data: { name: prefix, apiKey: `${prefix}-key`, statusClientId: prefix } });

  const picture = async (format: 'jpeg' | 'png', red: number) =>
    sharp({ create: { width: 8, height: 8, channels: 3, background: { r: red, g: 10, b: 10 } } })[format]().toBuffer();

  /** 呼び名 → 配信の URL、中身、削除のしかた。 */
  const files = new Map<string, Array<{ url: string; data: Buffer; remove: () => Promise<unknown> }>>();

  const save = async (store: Store, shade: number) => {
    const jpg = await picture('jpeg', shade);
    if (store === 'photo') {
      const thumb = await picture('jpeg', 255 - shade);
      const info = await PhotoStorage.savePhoto(randomUUID(), jpg, thumb);
      const remove = () => PhotoStorage.deletePhoto(info.relativePath);
      return [
        { url: info.relativePath, data: jpg, remove },
        { url: `/api/storage/thumbnails/${info.year}/${info.month}/${info.thumbnailFilename}`, data: thumb, remove },
      ];
    }
    if (store === 'pdf') {
      const data = Buffer.from(`%PDF-1.4 ${shade} ${randomUUID()}`);
      const info = await PdfStorage.savePdf('a.pdf', data);
      return [{ url: info.relativePath, data, remove: () => PdfStorage.deletePdf(info.relativePath) }];
    }
    if (store === 'pdfPage') {
      const id = randomUUID();
      await mkdir(path.join(PDF_PAGES_DIR, id), { recursive: true });
      await writeFile(path.join(PDF_PAGES_DIR, id, 'page-1.jpg'), jpg);
      return [{ url: `/api/storage/pdf-pages/${id}/page-1.jpg`, data: jpg, remove: () => PdfStorage.deletePdfPages(id) }];
    }
    if (store === 'drawing') {
      const { relativeUrl } = await PartMeasurementDrawingStorage.saveDrawing(jpg, 'image/jpeg');
      return [{ url: relativeUrl, data: jpg, remove: () => PartMeasurementDrawingStorage.deleteDrawing(relativeUrl) }];
    }
    if (store === 'illustration') {
      const { relativeUrl } = await PalletMachineIllustrationStorage.saveIllustration(jpg, 'image/jpeg');
      return [{ url: relativeUrl, data: jpg, remove: () => PalletMachineIllustrationStorage.deleteIllustrationFile(relativeUrl) }];
    }
    if (store === 'genre') {
      const { relativeUrl } = await MeasuringInstrumentGenreImageStorage.save(jpg, 'image/jpeg');
      // この保存先には削除の入口が無い。
      return [{ url: relativeUrl, data: jpg, remove: async () => rm(path.join(root, 'measuring-instrument-genres', path.basename(relativeUrl))) }];
    }
    if (store === 'procedureImage') {
      const { relativeUrl } = await AssemblyProcedureImageStorage.saveImage(jpg, 'image/jpeg');
      return [{ url: relativeUrl, data: jpg, remove: () => AssemblyProcedureImageStorage.deleteImage(relativeUrl) }];
    }
    const storage = getAssemblyProcedureAssetStorage();
    const asset = await storage.save({ data: jpg, contentType: 'image/jpeg' });
    return [{ url: `/api/storage/${asset.storageKey}`, data: jpg, remove: () => storage.delete({ storageKey: asset.storageKey }) }];
  };

  const headers = (auth: 'admin' | 'key' | 'none'): Record<string, string> =>
    auth === 'admin' ? { authorization: `Bearer ${admin.token}` } : auth === 'key' ? { 'x-client-key': device.apiKey } : {};
  const request = (url: string, auth: 'admin' | 'key' | 'none', method: 'GET' | 'POST' = 'GET', body?: object) =>
    app.inject({ method, url: url.startsWith('/api') ? url : `/api${url}`, headers: headers(auth), ...(body ? { payload: body } : {}) });

  const world = {
    db, root, files, save, request,
    snapshot: () => snapshot(db, root),
    heartbeat: () => db.clientDevice.update({ where: { id: device.id }, data: { lastSeenAt: new Date() } }),
    reset: async (): Promise<Model> => {
      for (const list of files.values()) await list[0]!.remove().catch(() => undefined);
      files.clear();
      return { images: {}, seen: 0 };
    },
    read: async (model: Model) => {
      const images: Record<string, string[]> = {};
      for (const key of Object.keys(model.images)) {
        images[key] = [];
        for (const file of files.get(key)!) {
          const out = await request(file.url, 'admin');
          images[key]!.push(out.statusCode === 200 ? (out.rawPayload.equals(file.data) ? '同じ中身' : '違う中身') : String(out.statusCode));
        }
      }
      return images;
    },
    expected: (model: Model) =>
      Object.fromEntries(Object.entries(model.images).map(([key, image]) => [key, Array(image.store === 'photo' ? 2 : 1).fill(image.alive ? '同じ中身' : '404')])),
    close: async () => {
      await db.clientDevice.delete({ where: { id: device.id } });
      await db.authSession.deleteMany({ where: { userId: admin.user.id } });
      await db.user.delete({ where: { id: admin.user.id } });
      await app.close();
      await db.$disconnect();
      await rm(root, { recursive: true, force: true });
      globalThis.fetch = realFetch;
      for (const key of keys) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    },
  };
  return world;
}

type SystemWorld = Awaited<ReturnType<typeof openWorld>> & World<Model>;

const ok: Out = { status: 200, body: {}, headers: {} };
const op = (told: string, send: Op<Model>['send'], apply: Op<Model>['apply'], extra: Partial<Op<Model>> = {}): Op<Model> => ({ told, send, apply, ...extra });

/** 呼んだ前後で DB とファイルが同じことを確かめる。 */
const unchanged = async (world: SystemWorld, told: string, call: () => Promise<{ statusCode: number }>, statuses: number[]): Promise<Out> => {
  const before = await world.snapshot();
  const out = await call();
  const after = await world.snapshot();
  expect(after, `決まりR[状態を見るだけで保存内容が変わる]: ${told}`).toEqual(before);
  expect(statuses, `決まりH[応答が想定と違う]: ${told} ${out.statusCode}`).toContain(out.statusCode);
  return ok;
};

const pickImage = (model: Model, value: number) => {
  const all = Object.keys(model.images);
  return all.length ? pick(all, value) : null;
};

/** 無い画像や変なパスを1回開き、応答の確かめを返す。 */
const openBad = async (world: SystemWorld, url: string, name: string, auth: 'admin' | 'key' | 'none') => {
  const out = await world.request(url, auth);
  const told = `無い画像を開く ${url.slice(0, 80)}(${auth})`;
  return () => {
    // 既知の 500 は、階層つき・`..` を含むパス・長すぎる名前だけ。
    const known = name.includes('/') || /\.\.|%2e%2e/i.test(name) || name.length > 255;
    if (out.statusCode === 500 && known) countKnown(STORAGE_500);
    else expect([400, 401, 403, 404, 414], `決まりN[無い物がエラーにならない]: ${told} ${out.statusCode}`).toContain(out.statusCode);
    expect(out.body, `決まりS[応答に保存先の場所が出る]: ${told}`).not.toContain(world.root);
  };
};

const kinds: Record<string, Kind<Model, SystemWorld>> = {
  save: {
    weight: 4,
    op: (world, model, _terminal, v) => {
      const store = pick(STORES, v[0]);
      const key = `${store}-${Object.keys(model.images).length}`;
      return op(`画像を保存 ${key}`, async () => {
        world.files.set(key, await world.save(store, v[1]!));
        return ok;
      }, (m) => {
        m.images[key] = { store, alive: true };
        return 200;
      }, { once: true, solo: true });
    },
  },
  remove: {
    weight: 2,
    op: (world, model, _terminal, v) => {
      const key = pickImage(model, v[0]!);
      if (!key || !model.images[key]!.alive) return null;
      return op(`画像を削除 ${key}`, async () => {
        await world.files.get(key)![0]!.remove();
        return ok;
      }, (m) => {
        m.images[key]!.alive = false;
        return 200;
      }, { once: true, solo: true });
    },
  },
  view: {
    weight: 6,
    op: (world, _model, _terminal, v) => {
      const view = pick(VIEWS, v[0]! + v[1]!);
      return op(`見る: ${view.told}`, () => unchanged(world, view.told, () => world.request(view.url, view.auth, view.method, view.body), view.statuses), () => 200, { solo: true });
    },
  },
  open: {
    weight: 4,
    op: (world, model, _terminal, v) => {
      const key = pickImage(model, v[0]!);
      if (!key) return null;
      const auth = pick(['admin', 'key', 'none'] as const, v[1]);
      const file = v[2]!;
      const image = model.images[key]!;
      // 鍵を確かめない保存先と、管理画面の鍵だけでは読めない保存先は無い。
      const open = image.store === 'pdfPage' || image.store === 'illustration';
      const statuses = auth === 'none' && !open ? [401] : image.alive ? [200] : [404];
      const told = `画像を開く ${key}(${auth})`;
      return op(told, () => unchanged(world, told, () => {
        const list = world.files.get(key)!;
        return world.request(list[file % list.length]!.url, auth);
      }, statuses), () => 200, { solo: true });
    },
  },
  bad: {
    weight: 4,
    op: (world, _model, _terminal, v) => {
      const name = pick(BAD_PATHS, v[1]);
      const url = `${pick(PREFIXES, v[0])}${name}`;
      const auth = pick(['admin', 'key', 'none'] as const, v[2]);
      const told = `無い画像を開く ${url.slice(0, 80)}(${auth})`;
      return op(told, async () => {
        const before = await world.snapshot();
        const check = await openBad(world, url, name, auth);
        expect(await world.snapshot(), `決まりR[状態を見るだけで保存内容が変わる]: ${told}`).toEqual(before);
        check();
        return ok;
      }, () => 200, { solo: true });
    },
  },
  // 決まった手順用。保存先1つ分の要求を続けて送り、全表の比較は前後の1回ずつにする。
  badSweep: {
    weight: 0,
    op: (world, _model, _terminal, v) => {
      const prefix = pick(PREFIXES, v[0]);
      const told = `無い画像をまとめて開く ${prefix}`;
      return op(told, async () => {
        const before = await world.snapshot();
        const checks = [];
        for (const name of BAD_PATHS) checks.push(await openBad(world, `${prefix}${name}`, name, 'admin'));
        expect(await world.snapshot(), `決まりR[状態を見るだけで保存内容が変わる]: ${told}`).toEqual(before);
        checks.forEach((check) => check());
        return ok;
      }, () => 200, { solo: true });
    },
  },
  heartbeat: {
    weight: 1,
    op: (world) => op('端末の定期連絡', async () => {
      await world.heartbeat();
      return ok;
    }, () => 200, { solo: true }),
  },
  viewTogether: {
    weight: 1,
    op: (world, model, _terminal, v) => {
      const key = pickImage(model, v[0]!);
      if (!key) return null;
      const image = model.images[key]!;
      return op(`同時に開く ${key}`, async () => {
        const out = await world.request(world.files.get(key)![0]!.url, 'admin');
        return { status: out.statusCode, body: {}, headers: {} };
      }, () => (image.alive ? 200 : 404));
    },
  },
};

const everyView = VIEWS.map((_, i): [string, number[]] => ['view', [0, i, 0]]);

defineOperationSequences<Model, SystemWorld>({
  title: 'システム共通の操作の組み合わせ',
  env: {
    seed: process.env.SYSTEM_COMMON_SEQUENCE_SEED, runs: process.env.SYSTEM_COMMON_SEQUENCE_RUNS,
    maxCommands: process.env.SYSTEM_COMMON_SEQUENCE_MAX_COMMANDS, timeLimit: process.env.SYSTEM_COMMON_SEQUENCE_TIME_LIMIT_MS,
    replay: process.env.SYSTEM_COMMON_SEQUENCE_REPLAY,
  },
  open: openWorld as unknown as () => Promise<SystemWorld>,
  kinds,
  // CI では決まった手順1件に80秒を超えるものがある。
  fixedTimeout: 240_000,
  fixed: [
    { name: '状態を見る要求を一通り', steps: [['heartbeat', [0]], ...everyView] },
    {
      name: '保存先ごとに保存、読み出し、削除',
      steps: STORES.flatMap((_, i): Array<[string, number[]]> => [
        ['save', [0, i, 100]], ['open', [0, i, 0, 0]], ['open', [0, i, 2, 0]], ['remove', [0, i]], ['open', [0, i, 1, 0]],
      ]),
    },
    {
      name: '無い画像と変なパス',
      steps: PREFIXES.map((_, i): [string, number[]] => ['badSweep', [0, i]]),
      known: [STORAGE_500],
    },
    { name: '同じ画像を同時に開く', steps: [['save', [0, 0, 1]], ['together', [0, 6, 0, 0, 6, 0, 0]]] },
  ],
});
