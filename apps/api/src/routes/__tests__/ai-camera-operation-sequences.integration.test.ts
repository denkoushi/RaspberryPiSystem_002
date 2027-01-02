/**
 * AI・監視カメラ（知識の投稿、監視カメラの見本撮影、写真持出の教師写真とレビュー）の操作の組み合わせ点検。
 * 投稿の送信と再送、AI の処理の成功と失敗、やり直し、見本撮影の開始・受信・停止・印・削除、教師写真の登録とレビューを混ぜ、
 * 毎回の手順のあとに DB と保存したファイルが独立した模型と一致することを確かめる。
 *
 * 流さない操作: AI・DGX・カメラへの接続（AI の処理は偽物に差し替え、写真の受信は受け口の中の関数を直接呼ぶ）、PDF の投稿、
 * 投稿の仕分け・手順書の作成と承認、人を見つけて保存する監視写真と保存期間の掃除、似た写真の索引。
 * 結果の行（OPSEQ_RESULT）は operation-sequence-harness.ts が出す。
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import sharp from 'sharp';
import { expect, vi } from 'vitest';

import { countKnown, defineOperationSequences, pick, type Kind, type Op, type Out, type World } from './operation-sequence-harness.js';

const ai = vi.hoisted(() => ({ ok: true }));
vi.mock('../../services/knowledge/inference-knowledge-organizer.js', () => ({
  InferenceKnowledgeOrganizer: class {
    async organize(source: { text: string }) {
      if (!ai.ok) throw new Error('fake inference failure');
      return { title: 'まとめ', summary: source.text.slice(0, 20) || '写真', category: '実技準備', quotes: [], photos: [] };
    }
  },
}));
// 本物の AI への接続口は作らない。
vi.mock('../../services/inference/inference-runtime.js', () => {
  const unused = () => ({ complete: async () => { throw new Error('inference must not be called'); } });
  return {
    getInferenceRuntime: () => ({
      createTextCompletionPort: unused, createVisionCompletionPort: unused, createMultiImageVisionCompletionPort: unused,
      isPhotoLabelInferenceConfigured: () => false, isDocumentSummaryInferenceConfigured: () => false,
    }),
    resetInferenceRuntimeForTests: () => undefined,
  };
});

const GALLERY_DUP = 'AI_CAMERA_SEED_RESEND[教師写真の同じ登録を送り直すと、同じ写真が2件になる]';

type Intake = { content: string; state: 'receiving' | 'pending' | 'failed' | 'ready'; attempts: number; due: boolean; version: number };
type Sample = { camera: number; status: 'running' | 'stopped' | 'completed'; frames: Record<string, string | null>; due: boolean; deleted: boolean };
type Model = {
  /** 受け付けた順。 */
  intakes: Record<string, Intake>;
  samples: Record<string, Sample>;
  seeds: Record<string, string>;
  reviews: Array<{ quality: string | null; name: string | null }>;
};

const CAMERAS = 2;
const LABELS = ['ok', 'ng', 'later', null] as const;
/** 同じ内容の送り直し、本文違い、写真つき、壊れた写真。 */
const CONTENTS = ['text', 'other', 'photo', 'broken'] as const;

async function countFiles(dir: string): Promise<number> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  let total = 0;
  for (const entry of entries) {
    total += entry.isDirectory() ? await countFiles(path.join(dir, entry.name)) : entry.name.endsWith('.jpg') ? 1 : 0;
  }
  return total;
}

async function openWorld() {
  const keys = ['FILE_STORAGE_ROOT', 'PHOTO_STORAGE_DIR', 'HERMES_KNOWLEDGE_ENABLED', 'PHOTO_TOOL_EMBEDDING_ENABLED', 'LOCAL_LLM_RUNTIME_MODE', 'FILE_STORAGE_MIN_FREE_BYTES'];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const root = await mkdtemp(path.join(tmpdir(), 'opseq-ai-'));
  Object.assign(process.env, {
    FILE_STORAGE_ROOT: root, PHOTO_STORAGE_DIR: root, HERMES_KNOWLEDGE_ENABLED: 'true', PHOTO_TOOL_EMBEDDING_ENABLED: 'false',
    LOCAL_LLM_RUNTIME_MODE: 'always_on',
  });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error('network is forbidden in this test'); }) as typeof fetch;

  const { prisma: db } = await import('../../lib/prisma.js');
  const { registerErrorHandler } = await import('../../plugins/error-handler.js');
  const { registerHermesKnowledgeRoutes } = await import('../hermes-knowledge.js');
  const { registerWatchCameraRoutes } = await import('../watch-camera/index.js');
  const { registerPhotoGallerySeedRoute } = await import('../tools/loans/photo-gallery-seed.js');
  const { registerPhotoLabelReviewsRoutes } = await import('../tools/loans/photo-label-reviews.js');
  const { PhotoGallerySeedService } = await import('../../services/tools/photo-tool-label/photo-gallery-seed.service.js');
  const { PhotoToolLabelReviewService } = await import('../../services/tools/photo-tool-label/photo-tool-label-review.service.js');
  const { getKnowledgeRuntime } = await import('../../services/knowledge/knowledge-runtime.js');
  const { receiveSampleFrame } = await import('../../services/watch-camera/watch-camera-sample.service.js');
  const { createTestUser } = await import('./helpers.js');

  const galleryIndex = { notifyAfterReview: () => undefined };
  const app = Fastify();
  registerErrorHandler(app);
  await app.register(rateLimit, { global: false, allowList: () => true });
  await app.register(multipart);
  await app.register(async (api) => {
    registerHermesKnowledgeRoutes(api);
    await registerWatchCameraRoutes(api);
  }, { prefix: '/api' });
  await app.register(async (api) => {
    registerPhotoGallerySeedRoute(api, new PhotoGallerySeedService({ galleryIndex } as never));
    registerPhotoLabelReviewsRoutes(api, new PhotoToolLabelReviewService({ galleryIndex } as never));
  }, { prefix: '/api/tools/loans' });

  const admin = await createTestUser('ADMIN');
  const prefix = `opseq-ai-${randomUUID().slice(0, 8)}`;
  const employee = await db.employee.create({
    data: { employeeCode: prefix, displayName: '点検太郎', nfcTagUid: `${prefix}-tag`, status: 'ACTIVE' },
  });
  const cameras: string[] = [];
  for (let i = 0; i < CAMERAS; i += 1) {
    const camera = await db.clientDevice.create({ data: { name: `zero-edge-cam-${prefix}-${i}`, apiKey: `${prefix}-cam${i}` } });
    cameras.push(camera.id);
  }

  const jpeg = async (red: number) => sharp({ create: { width: 16, height: 16, channels: 3, background: { r: red, g: 0, b: 0 } } }).jpeg().toBuffer();
  const photo = await jpeg(200);
  const frame = await jpeg(90);

  /** 手順の中の呼び名 → 実際の ID。 */
  const ids = new Map<string, string>();
  const reviewLoans: string[] = [];
  let conversationId = randomUUID();
  let counter = 0;

  const send = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object | Buffer, headers: Record<string, string> = {}): Promise<Out> => {
    const out = await app.inject({
      method, url: `/api${url}`, headers: { authorization: `Bearer ${admin.token}`, ...headers }, ...(payload ? { payload } : {}),
    });
    return { status: out.statusCode, body: out.body && out.headers['content-type']?.toString().includes('json') ? out.json() : {}, headers: out.headers };
  };

  const clear = async () => {
    await db.knowledgeTriage.deleteMany();
    await db.knowledgeProcedureMaterial.deleteMany();
    await db.knowledgeIntake.deleteMany();
    await db.knowledgeTopic.deleteMany();
    await db.watchCameraSampleSession.deleteMany({ where: { clientDeviceId: { in: cameras } } });
    await db.loan.deleteMany({ where: { OR: [{ employeeId: employee.id }, { photoToolHumanReviewedByUserId: admin.user.id }] } });
    await rm(path.join(root, 'photos'), { recursive: true, force: true });
    await rm(path.join(root, 'knowledge-assets'), { recursive: true, force: true });
  };

  const world = {
    db, send, ids, root, photo, frame, cameras, reviewLoans, employee, receiveSampleFrame,
    runtime: getKnowledgeRuntime(),
    conversationId: () => conversationId,
    next: (key: string) => `${key}${(counter += 1)}`,
    multipartBody: (label: string, image: Buffer) => {
      const boundary = 'opseqboundary';
      return {
        payload: Buffer.concat([
          Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="canonicalLabel"\r\n\r\n${label}\r\n--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
          image,
          Buffer.from(`\r\n--${boundary}--\r\n`),
        ]),
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      };
    },
    reset: async (): Promise<Model> => {
      await clear();
      ids.clear();
      reviewLoans.length = 0;
      conversationId = randomUUID();
      ai.ok = true;
      for (let i = 0; i < 2; i += 1) {
        const loan = await db.loan.create({ data: { employeeId: employee.id, photoUrl: `/api/storage/photos/2027/01/${prefix}-${i}.jpg`, photoTakenAt: new Date() } });
        reviewLoans.push(loan.id);
      }
      return { intakes: {}, samples: {}, seeds: {}, reviews: [{ quality: null, name: null }, { quality: null, name: null }] };
    },
    read: async (model: Model) => {
      const rows = await db.knowledgeIntake.findMany({ orderBy: { sequence: 'asc' } });
      const materials = await db.knowledgeProcedureMaterial.findMany();
      const intakes = [];
      for (const row of rows) {
        const files = row.files as Array<{ key: string }>;
        let stored = 0;
        for (const file of files) stored += await stat(path.join(root, file.key)).then(() => 1, () => 0);
        intakes.push({
          key: [...ids].find(([, id]) => id === row.id)?.[0] ?? row.id,
          state: row.state, attempts: row.attempts, version: row.version,
          files: files.length, stored: row.state === 'receiving' ? 'any' : stored,
          materials: materials.filter((m) => m.intakeId === row.id).length,
        });
      }
      // 画面が読む一覧にも同じ投稿が出ること。
      const history = await send('GET', `/hermes-knowledge/intakes?conversationId=${conversationId}`);
      const listed = await send('GET', '/watch-camera/admin/samples');
      const samples: Record<string, unknown> = {};
      for (const [key, sample] of Object.entries(model.samples)) {
        const id = ids.get(key);
        const row = listed.body instanceof Array ? listed.body.find((item: any) => item.id === id) : undefined;
        const frames = id ? await db.watchCameraSampleFrame.findMany({ where: { sessionId: id } }) : [];
        let stored = 0;
        for (const item of frames) stored += await stat(path.join(root, item.fileKey)).then(() => 1, () => 0);
        samples[key] = sample.deleted
          ? { exists: !!row }
          : { status: row?.status, count: row?.frameCount, stored, labels: frames.map((f) => f.label ?? 'none').sort() };
      }
      const seeds = await db.loan.findMany({ where: { photoToolGallerySeed: true, photoToolHumanReviewedByUserId: admin.user.id } });
      let seedFiles = 0;
      for (const seed of seeds) seedFiles += await stat(path.join(root, 'photos', seed.photoUrl!.replace('/api/storage/photos/', ''))).then(() => 1, () => 0);
      const reviews = [];
      for (const id of reviewLoans) {
        const loan = await db.loan.findUniqueOrThrow({ where: { id } });
        reviews.push({ quality: loan.photoToolHumanQuality, name: loan.photoToolHumanDisplayName });
      }
      return {
        intakes, history: history.body.intakes.map((row: any) => row.state),
        sampleCount: listed.body.length, samples,
        sampleFiles: await countFiles(path.join(root, 'photos', 'watch-camera-samples')),
        seeds: seeds.map((s) => s.photoToolHumanDisplayName).sort(), seedFiles,
        photoFiles: await countFiles(path.join(root, 'photos')), reviews,
      };
    },
    expected: (model: Model) => {
      const intakes = Object.entries(model.intakes).map(([key, i]) => ({
        key, state: i.state, attempts: i.attempts, version: i.version,
        files: i.content === 'photo' || i.content === 'broken' ? 1 : 0,
        stored: i.state === 'receiving' ? 'any' : i.content === 'photo' || i.content === 'broken' ? 1 : 0,
        materials: i.state === 'ready' ? 1 : 0,
      }));
      const live = Object.values(model.samples).filter((s) => !s.deleted);
      const sampleFiles = live.reduce((sum, s) => sum + Object.keys(s.frames).length, 0);
      return {
        intakes, history: intakes.map((i) => i.state).slice(-20),
        sampleCount: Math.min(20, live.length),
        samples: Object.fromEntries(Object.entries(model.samples).map(([key, s]) => [key, s.deleted
          ? { exists: false }
          : { status: s.status, count: Object.keys(s.frames).length, stored: Object.keys(s.frames).length, labels: Object.values(s.frames).map((l) => l ?? 'none').sort() }])),
        sampleFiles,
        seeds: Object.values(model.seeds).sort(), seedFiles: Object.keys(model.seeds).length,
        photoFiles: sampleFiles + Object.keys(model.seeds).length, reviews: model.reviews,
      };
    },
    close: async () => {
      await clear();
      await db.clientDevice.deleteMany({ where: { id: { in: cameras } } });
      await db.employee.delete({ where: { id: employee.id } });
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

type AiWorld = Awaited<ReturnType<typeof openWorld>> & World<Model>;

const ok: Out = { status: 200, body: {}, headers: {} };
const op = (told: string, send: Op<Model>['send'], apply: Op<Model>['apply'], extra: Partial<Op<Model>> = {}): Op<Model> => ({ told, send, apply, ...extra });

const intakeBody = (world: AiWorld, id: string, content: (typeof CONTENTS)[number]) => ({
  id, conversationId: world.conversationId(), posterTagUid: world.employee.nfcTagUid!,
  text: content === 'other' ? '別の内容のメモ' : '段取りのメモ',
  files: content === 'photo' ? [{ kind: 'image', filename: 'a.jpg', base64: world.photo.toString('base64') }]
    : content === 'broken' ? [{ kind: 'image', filename: 'b.jpg', base64: Buffer.from('not an image').toString('base64') }] : [],
});
const intakeId = (world: AiWorld, key: string) => {
  if (!world.ids.has(key)) world.ids.set(key, randomUUID());
  return world.ids.get(key)!;
};
/** 受け付けた直後の投稿の版。保存に失敗して受付途中の投稿は 1。 */
const NEW_VERSION = 2;
const framed = (m: Model, camera: number) => Object.entries(m.samples).find(([, s]) => s.camera === camera && s.status === 'running' && !s.deleted);
const sampleKey = (model: Model, value: number) => {
  const all = Object.keys(model.samples);
  if (!all.length) return null;
  return value % 2 ? all.at(-1)! : pick(all, value);
};

const kinds: Record<string, Kind<Model, AiWorld>> = {
  post: {
    weight: 5,
    op: (world, _model, _terminal, v) => {
      const key = `n${v[0]! % 4}`;
      const content = pick(CONTENTS, v[1]);
      return op(`投稿${key}を送る(${content})`, () => world.send('POST', '/hermes-knowledge/intakes', intakeBody(world, intakeId(world, key), content)), (m) => {
        const intake = m.intakes[key];
        if (!intake) m.intakes[key] = { content, state: 'pending', attempts: 0, due: true, version: NEW_VERSION };
        else if (intake.content !== content) return 409;
        else if (intake.state === 'receiving') Object.assign(intake, { state: 'pending', version: intake.version + 1 });
        return 200;
      });
    },
  },
  postWhileStorageFails: {
    weight: 1,
    op: (world, model, _terminal, v) => {
      const key = `n${v[0]! % 4}`;
      if (model.intakes[key]) return null;
      return op(`投稿${key}の写真の保存が失敗する`, async () => {
        const save = vi.spyOn(world.runtime.assets, 'save').mockRejectedValueOnce(new Error('disk full'));
        try {
          const out = await world.send('POST', '/hermes-knowledge/intakes', intakeBody(world, intakeId(world, key), 'photo'));
          return { ...ok, body: { status: out.status } };
        } finally { save.mockRestore(); }
      }, () => 200, {
        solo: true, once: true,
        adopt: async (out, m) => {
          expect(out.body.status, '決まりU[保存の失敗が成功として返る]').toBe(500);
          m.intakes[key] = { content: 'photo', state: 'receiving', attempts: 0, due: true, version: 1 };
        },
      });
    },
  },
  work: {
    weight: 6,
    op: (world, _model, _terminal, v) => {
      const succeeds = v[0]! % 2 === 0;
      return op(`AI の処理を1回(${succeeds ? '成功' : '失敗'})`, async () => {
        ai.ok = succeeds;
        await world.runtime.worker.tick();
        return ok;
      }, (m) => {
        const intake = Object.values(m.intakes).find((i) => i.state === 'pending' && i.due);
        if (!intake) return 200;
        intake.attempts += 1;
        // 壊れた写真は AI が動いていても取り込めない。
        if (succeeds && intake.content !== 'broken') Object.assign(intake, { state: 'ready', version: intake.version + 1 });
        else if (intake.attempts >= 4) intake.state = 'failed';
        else intake.due = false;
        return 200;
      }, { solo: true });
    },
  },
  wait: {
    weight: 4,
    op: (world) => op('次の処理の時刻になる', async () => {
      await world.db.knowledgeIntake.updateMany({ data: { retryAt: new Date(Date.now() - 1000) } });
      return ok;
    }, (m) => {
      for (const intake of Object.values(m.intakes)) intake.due = true;
      return 200;
    }, { solo: true }),
  },
  retry: {
    weight: 4,
    op: (world, model, _terminal, v) => {
      const keys = Object.keys(model.intakes);
      if (!keys.length) return null;
      const failed = keys.filter((k) => model.intakes[k]!.state === 'failed');
      const key = failed.length && v[1]! % 4 ? pick(failed, v[0]) : pick(keys, v[0]);
      const version = model.intakes[key]!.version - (v[2]! % 5 === 4 ? 1 : 0);
      if (version < 1) return null;
      return op(`投稿${key}をやり直す(版${version})`, () => world.send('POST', `/hermes-knowledge/intakes/${world.ids.get(key)}/retry`, { version }), (m) => {
        const intake = m.intakes[key]!;
        if (intake.state !== 'failed' || intake.version !== version) return 409;
        Object.assign(intake, { state: 'pending', attempts: 0, due: true, version: version + 1 });
        return 200;
      });
    },
  },
  start: {
    weight: 3,
    op: (world, _model, _terminal, v) => {
      const camera = v[0]! % CAMERAS;
      const key = world.next('S');
      return op(`カメラ${camera}の見本撮影を開始${key}`, async () => {
        const out = await world.send('POST', '/watch-camera/admin/samples', { clientDeviceId: world.cameras[camera], intervalSec: 10, durationSec: 300, maxFrames: 10 });
        if (out.status === 201) world.ids.set(key, out.body.id);
        return out;
      }, (m) => {
        if (framed(m, camera)) return 409;
        m.samples[key] = { camera, status: 'running', frames: {}, due: true, deleted: false };
        return 201;
      }, { once: false });
    },
  },
  frame: {
    weight: 6,
    op: (world, _model, _terminal, v) => {
      const camera = v[0]! % CAMERAS;
      const key = world.next('F');
      return op(`カメラ${camera}の写真を受信`, async () => {
        await world.receiveSampleFrame(world.cameras[camera]!, world.frame);
        return ok;
      }, (m) => {
        const found = framed(m, camera);
        if (!found || !found[1].due) return 200;
        const sample = found[1];
        sample.frames[key] = null;
        sample.due = false;
        if (Object.keys(sample.frames).length >= 10) sample.status = 'completed';
        return 200;
      }, { once: true });
    },
  },
  later: {
    weight: 4,
    op: (world, _model, _terminal, v) => {
      const camera = v[0]! % CAMERAS;
      return op(`カメラ${camera}の撮影間隔が過ぎる`, async () => {
        await world.db.watchCameraSampleSession.updateMany({
          where: { clientDeviceId: world.cameras[camera], status: 'running' }, data: { lastCapturedAt: new Date(Date.now() - 60_000) },
        });
        return ok;
      }, (m) => {
        const found = framed(m, camera);
        if (found) found[1].due = true;
        return 200;
      }, { solo: true });
    },
  },
  stop: {
    weight: 2,
    op: (world, model, _terminal, v) => {
      const key = sampleKey(model, v[0]!);
      if (!key || !world.ids.has(key)) return null;
      return op(`見本${key}を停止`, () => world.send('POST', `/watch-camera/admin/samples/${world.ids.get(key)}/stop`), (m) => {
        const sample = m.samples[key]!;
        if (sample.deleted) return 404;
        if (sample.status === 'running') sample.status = 'stopped';
        return 200;
      });
    },
  },
  expire: {
    weight: 1,
    op: (world, model, _terminal, v) => {
      const key = sampleKey(model, v[0]!);
      if (!key || !world.ids.has(key)) return null;
      return op(`見本${key}の期間が終わる`, async () => {
        await world.db.watchCameraSampleSession.updateMany({ where: { id: world.ids.get(key), status: 'running' }, data: { endsAt: new Date(Date.now() - 1000) } });
        return ok;
      }, (m) => {
        const sample = m.samples[key]!;
        if (sample.status === 'running' && !sample.deleted) sample.status = 'completed';
        return 200;
      }, { solo: true });
    },
  },
  label: {
    weight: 3,
    op: (world, model, _terminal, v) => {
      const with_ = Object.entries(model.samples).filter(([, s]) => Object.keys(s.frames).length);
      if (!with_.length) return null;
      const [key, sample] = pick(with_, v[0]);
      const frameKey = pick(Object.keys(sample.frames), v[1]);
      const label = pick(LABELS, v[2]);
      // 呼び名と DB の写真は撮った順で対応させる。
      const at = Object.keys(sample.frames).indexOf(frameKey);
      let frameId = '';
      return op(`見本${key}の${at}枚目に印 ${label ?? 'なし'}`, async () => {
        if (!frameId) {
          const rows = await world.db.watchCameraSampleFrame.findMany({ where: { sessionId: world.ids.get(key) }, orderBy: { capturedAt: 'asc' } });
          frameId = rows[at]?.id ?? randomUUID();
        }
        return world.send('PATCH', `/watch-camera/admin/sample-frames/${frameId}`, { label });
      }, (m) => {
        const target = m.samples[key]!;
        if (target.deleted) return 404;
        target.frames[frameKey] = label;
        return 204;
      });
    },
  },
  remove: {
    weight: 2,
    op: (world, model, _terminal, v) => {
      const key = sampleKey(model, v[0]!);
      if (!key || !world.ids.has(key)) return null;
      return op(`見本${key}を削除`, () => world.send('DELETE', `/watch-camera/admin/samples/${world.ids.get(key)}`), (m) => {
        const sample = m.samples[key]!;
        if (sample.deleted) return 404;
        Object.assign(sample, { deleted: true, frames: {}, status: 'stopped' });
        return 204;
      });
    },
  },
  seed: {
    weight: 3,
    op: (world, _model, _terminal, v) => {
      const key = world.next('G');
      const label = `工具${v[0]! % 3}`;
      const broken = v[1]! % 6 === 5;
      return op(`教師写真${key}(${label})を登録${broken ? '(壊れた写真)' : ''}`, async () => {
        const { payload, headers } = world.multipartBody(label, broken ? Buffer.from('not an image') : world.photo);
        return world.send('POST', '/tools/loans/photo-gallery-seed', payload, headers);
      }, () => 200, {
        adopt: async (out, m) => {
          expect(out.status, `決まりH[応答が想定と違う]: 教師写真${key}`).toBe(broken ? 400 : 200);
          if (broken) return;
          if (m.seeds[key]) countKnown(GALLERY_DUP);
          m.seeds[m.seeds[key] ? `${key}again-${out.body.loanId}` : key] = label;
        },
      });
    },
  },
  review: {
    weight: 4,
    op: (world, _model, _terminal, v) => {
      const at = v[0]! % 2;
      const quality = pick(['GOOD', 'MARGINAL', 'BAD'] as const, v[1]);
      const name = v[2]! % 3 === 0 ? undefined : v[2]! % 3 === 1 ? null : `名前${v[3]! % 3}`;
      return op(`写真持出${at}をレビュー ${quality} ${name === undefined ? '' : name ?? '名前を消す'}`,
        () => world.send('PATCH', `/tools/loans/${world.reviewLoans[at]}/photo-label-review`, { quality, ...(name === undefined ? {} : { humanDisplayName: name }) }), (m) => {
          m.reviews[at]!.quality = quality;
          if (name !== undefined) m.reviews[at]!.name = name;
          return 200;
        });
    },
  },
};

defineOperationSequences<Model, AiWorld>({
  title: 'AI・監視カメラの操作の組み合わせ',
  env: {
    seed: process.env.AI_CAMERA_SEQUENCE_SEED, runs: process.env.AI_CAMERA_SEQUENCE_RUNS,
    maxCommands: process.env.AI_CAMERA_SEQUENCE_MAX_COMMANDS, timeLimit: process.env.AI_CAMERA_SEQUENCE_TIME_LIMIT_MS,
    replay: process.env.AI_CAMERA_SEQUENCE_REPLAY,
  },
  open: openWorld as unknown as () => Promise<AiWorld>,
  kinds,
  fixed: [
    {
      name: '投稿の再送と内容違い、処理の失敗とやり直し',
      steps: [
        ['post', [0, 0, 2]], ['post', [0, 0, 2]], ['post', [0, 0, 0]], ['work', [0, 1]], ['wait', [0]], ['work', [0, 1]], ['wait', [0]], ['work', [0, 1]],
        ['wait', [0]], ['work', [0, 1]], ['retry', [0, 0, 1, 0]], ['resend', [0]], ['work', [0, 0]], ['post', [0, 1, 3]],
        ['work', [0, 0]], ['wait', [0]], ['postWhileStorageFails', [0, 2]], ['work', [0, 0]], ['post', [0, 2, 2]], ['work', [0, 0]], ['together', [0, 0, 3, 0, 0, 3, 0]],
      ],
    },
    {
      name: '見本撮影の開始、受信、印、停止、削除',
      steps: [
        ['start', [0, 0]], ['start', [0, 0]], ['frame', [0, 0]], ['frame', [0, 0]], ['later', [0, 0]], ['frame', [0, 0]], ['label', [0, 0, 1, 0]],
        ['stop', [0, 1]], ['later', [0, 0]], ['frame', [0, 0]], ['start', [0, 0]], ['frame', [0, 0]], ['expire', [0, 1]], ['remove', [0, 1]], ['resend', [0]],
      ],
    },
    {
      name: '教師写真の登録と送り直し、レビュー',
      steps: [['seed', [0, 0, 0]], ['seed', [0, 1, 5]], ['review', [0, 0, 0, 2, 1]], ['review', [0, 0, 1, 0]], ['review', [0, 1, 2, 1]], ['seed', [0, 2, 0]], ['resend', [0]]],
      known: [GALLERY_DUP],
    },
    { name: '同じ投稿を同時に送る', steps: [['together', [0, 0, 0, 0, 0, 0, 0]]] },
    { name: '同じカメラの撮影を同時に開始する', steps: [['together', [0, 5, 0, 0, 5, 0, 0]]] },
    { name: '同じカメラの写真を同時に受信する', steps: [['start', [0, 0]], ['together', [0, 6, 0, 0, 6, 0, 0]]] },
  ],
});
