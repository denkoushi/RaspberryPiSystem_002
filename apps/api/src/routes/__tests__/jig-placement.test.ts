import { randomUUID } from 'node:crypto';

import { Prisma } from '@prisma/client';
import Fastify from 'fastify';
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

import { ApiError } from '../../lib/errors.js';
import { frameCorners, grabFrame } from '../../services/jig-placement/jig-placement.service.js';
import * as markers from '../../services/jig-placement/markers.js';
import { registerJigPlacementRoutes } from '../jig-placement.js';

const fakes = vi.hoisted(() => ({
  db: {
    $transaction: vi.fn(),
    authSession: { findUnique: vi.fn() },
    jigType: { create: vi.fn(), update: vi.fn(), count: vi.fn(), findMany: vi.fn() },
    jigSetupCamera: { findUnique: vi.fn(), upsert: vi.fn(), findFirst: vi.fn() },
    palletTrackingCamera: { findUnique: vi.fn() },
    csvDashboardRow: { findUnique: vi.fn() },
    jigPlacement: { findFirst: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
    jigPlacementDraft: { findUnique: vi.fn(), findFirst: vi.fn(), upsert: vi.fn(), delete: vi.fn() },
  },
  store: { writeBatch: vi.fn(), delete: vi.fn() },
  warn: vi.fn(), device: vi.fn(), snapshot: vi.fn(), resolve: vi.fn(), machine: vi.fn(), count: vi.fn(),
}));
vi.mock('../../config/env/load-dotenv.js', () => ({}));
vi.mock('../../config/env.js', () => ({ env: { JWT_ACCESS_SECRET: 'jig-unit-test', ADMIN_MFA_REQUIRED: false } }));
vi.mock('../../lib/logger.js', () => ({ logger: { warn: fakes.warn, info: vi.fn(), error: vi.fn() } }));
vi.mock('../../lib/prisma.js', () => ({ prisma: fakes.db }));
vi.mock('../kiosk/shared.js', () => ({ requireClientDevice: fakes.device }));
vi.mock('../../services/pallet-tracking/pallet-tracking-camera.service.js', () => ({ takeSnapshot: fakes.snapshot }));
vi.mock('../../services/file-storage/file-storage-runtime.js', () => ({ getFileStorageRuntime: () => ({ store: fakes.store }) }));
vi.mock('../../services/pallet-visualization/pallet-visualization-schedule-resolver.js', () => ({
  resolveScheduleSnapshotForPalletItem: fakes.resolve,
}));
vi.mock('../../services/pallet-visualization/pallet-visualization-resource.service.js', () => ({
  assertMachineCdRegistered: fakes.machine, getPalletCountForResource: fakes.count,
}));

const { db, store } = fakes;
let cameraId: string;
const photoId = 'eb65b402-482a-40d4-99f5-d80671777bff';
const jigTypeId = 'c429be5c-4cda-4c7f-8430-ebe6a6b63e35';
const key = { resourceCd: '3105', fhincd: 'HB-21470-03', palletNo: 1 };
const prismaError = (code: string) => new Prisma.PrismaClientKnownRequestError('conflict', { code, clientVersion: '7' });
const serializationFailure = () => prismaError('P2034');
const slot = { jigTypeId, angle: 90, x: 0, y: 0.5, width: 1, height: 0.5 };
const payload = { ...key, photoId, expectedUpdatedAt: null, slots: [slot] };
const kiosk = '/kiosk/jig-placement';
const admin = '/jig-placement/admin';
const url = kiosk + '/placement';
const jpeg = Buffer.from([255, 216, 255, 217]);
const user = { id: 'u', username: 'user', role: 'ADMIN', status: 'ACTIVE' };
const session = { id: 's', userId: user.id, expiresAt: new Date(Date.now() + 86400000), user };
const headers = { authorization: 'Bearer ' + jwt.sign({
  tokenType: 'access', sessionId: 's', sub: 'u', username: user.username, role: user.role,
}, 'jig-unit-test') };

let app: ReturnType<typeof Fastify>;
beforeEach(async () => {
  vi.resetAllMocks();
  cameraId = randomUUID();
  app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    reply.code(error instanceof ZodError ? 400 : (error as ApiError).statusCode ?? 500).send({ message: error.message });
  });
  await registerJigPlacementRoutes(app);
  db.authSession.findUnique.mockResolvedValue(session);
  db.$transaction.mockImplementation(async run => run(db));
  fakes.device.mockResolvedValue({ clientDevice: { id: 'terminal' } });
  fakes.count.mockResolvedValue(2);
  fakes.resolve.mockResolvedValue({ csvDashboardRowId: 'r', fhincd: key.fhincd, fhinmei: '台', fseiban: 'S1' });
  db.jigSetupCamera.findUnique.mockResolvedValue({ cameraId, camera: { enabled: true } });
  fakes.snapshot.mockResolvedValue({ bytes: jpeg });
  db.jigPlacementDraft.findFirst.mockResolvedValue({ cameraId, fileKey: 'new.jpg' });
  db.jigSetupCamera.findFirst.mockResolvedValue({ cameraId });
  db.jigType.count.mockResolvedValue(1);
});
afterEach(async () => { vi.restoreAllMocks(); await app.close(); });

describe('治具配置の権限と台帳', () => {
  it.each([
    ['GET', 'types'], ['GET', 'frame'], ['POST', 'scan'], ['GET', 'placement'], ['POST', 'capture'], ['PUT', 'placement'],
  ] as const)('端末を入力検証より先に確認する %s %s', async (method, path) => {
    fakes.device.mockRejectedValue(new ApiError(401, '端末未登録'));
    const response = await app.inject({ method, url: kiosk + '/' + path, headers: { 'x-client-key': 'device-key' } });
    expect(response.statusCode).toBe(401);
    expect(fakes.device).toHaveBeenCalledWith('device-key');
    expect(fakes.snapshot).not.toHaveBeenCalled();
  });
  it('端末鍵だけで管理画面の一覧を取得できない', async () => {
    expect((await app.inject({ url: admin + '/types', headers: { 'x-client-key': 'key' } })).statusCode).toBe(401);
  });
  it('管理者以外はカメラを指定できない', async () => {
    db.authSession.findUnique.mockResolvedValue({ ...session, user: { ...user, role: 'MANAGER' } });
    expect((await app.inject({ method: 'PUT', url: admin + '/cameras', headers })).statusCode).toBe(403);
  });
  it('編集時に治具コードの空白を取り大文字にする', async () => {
    const data = { name: 'バイス', code: 'V', enabled: false };
    db.jigType.update.mockResolvedValue(data);
    const response = await app.inject({ method: 'PUT', url: admin + '/types/' + jigTypeId, headers,
      payload: { ...data, code: ' v ' } });
    expect(response.statusCode).toBe(200);
    expect(db.jigType.update).toHaveBeenCalledWith({ where: { id: jigTypeId }, data });
  });
  it('重複コードを409にする', async () => {
    db.jigType.create.mockRejectedValue(prismaError('P2002'));
    const response = await app.inject({ method: 'POST', url: admin + '/types', headers,
      payload: { name: 'バイス', code: 'V', enabled: true } });
    expect(response.statusCode).toBe(409);
  });
  it('端末では有効な治具だけを取得する', async () => {
    db.jigType.findMany.mockResolvedValue([]);
    await app.inject({ url: kiosk + '/types' });
    expect(db.jigType.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { enabled: true } }));
  });
  it('資源CDごとに有効なカメラを1台結ぶ', async () => {
    const data = { resourceCd: '3105', cameraId };
    db.palletTrackingCamera.findUnique.mockResolvedValue({ enabled: true });
    db.jigSetupCamera.upsert.mockResolvedValue(data);
    const response = await app.inject({ method: 'PUT', url: admin + '/cameras', headers, payload: data });
    expect(response.json()).toEqual(data);
    expect(fakes.machine).toHaveBeenCalledWith('3105');
    expect(db.jigSetupCamera.upsert).toHaveBeenCalledWith({ where: { resourceCd: '3105' }, create: data, update: { cameraId } });
  });
});

describe('スキャン・撮影・保存', () => {
  it('資源と移動票から解決した同じ行の工順を返す', async () => {
    db.csvDashboardRow.findUnique.mockResolvedValue({ rowData: { FKOJUN: 20 } });
    const response = await app.inject({ method: 'POST', url: kiosk + '/scan', payload: { resourceCd: '3105', barcode: 'X' } });
    expect(fakes.resolve).toHaveBeenCalledWith('3105', 'X');
    expect(db.csvDashboardRow.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'r' } }));
    expect(response.json()).toEqual({ fhincd: key.fhincd, fhinmei: '台', fseiban: 'S1', processOrder: '20' });
  });
  it('同じカメラは撮影中と成功から1秒未満の要求をまとめる', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let finish!: (frame: { bytes: Buffer }) => void;
      fakes.snapshot.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      const first = grabFrame('3105');
      const second = grabFrame('3105');
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(fakes.snapshot).toHaveBeenCalledTimes(1);
      finish({ bytes: jpeg });
      const frames = await Promise.all([first, second]);
      expect(frames[1].bytes).toBe(frames[0].bytes);
      vi.advanceTimersByTime(999);
      expect((await grabFrame('3105')).bytes).toBe(jpeg);
      expect(fakes.snapshot).toHaveBeenCalledTimes(1);
      db.jigSetupCamera.findUnique.mockResolvedValueOnce({ cameraId: randomUUID(), camera: { enabled: true } });
      await grabFrame('3106');
      expect(fakes.snapshot).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(1);
      await grabFrame('3105');
      expect(fakes.snapshot).toHaveBeenCalledTimes(3);
      vi.advanceTimersByTime(1000);
    } finally {
      vi.useRealTimers();
    }
  });
  it('割当カメラのJPEGだけを端末にキャッシュさせず返す', async () => {
    const response = await app.inject({ url: kiosk + '/frame?resourceCd=3105' });
    expect(fakes.snapshot).toHaveBeenCalledWith(cameraId);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['content-type']).toContain('image/jpeg');
    expect(response.headers['x-camera-id']).toBe(cameraId);
    expect(response.rawPayload).toEqual(jpeg);
  });
  it('無効カメラを撮らない', async () => {
    db.jigSetupCamera.findUnique.mockResolvedValue({ cameraId, camera: { enabled: false } });
    expect((await app.inject({ url: kiosk + '/frame?resourceCd=3105' })).statusCode).toBe(404);
    expect(fakes.snapshot).not.toHaveBeenCalled();
  });
  it('撮影失敗時に内部情報を渡さない', async () => {
    fakes.snapshot.mockResolvedValue({ error: 'address_unreadable' });
    const response = await app.inject({ url: kiosk + '/frame?resourceCd=3105' });
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain('address');
  });
  it('撮影したJPEGと端末に結びつく写真IDを返し、旧下書きだけを回収する', async () => {
    db.jigPlacementDraft.findUnique.mockResolvedValue({ fileKey: 'old.jpg' });
    const response = await app.inject({ method: 'POST', url: kiosk + '/capture', payload: { ...key, barcode: 'X' } });
    expect(response.rawPayload).toEqual(jpeg);
    const id = response.headers['x-photo-id'];
    const fileKey = store.writeBatch.mock.calls[0][0][0].key;
    expect(fileKey).toMatch(/^jig-placement\/\d{4}\/\d{2}\/\d{2}\//);
    expect(fileKey).toContain('/' + id + '.jpg');
    expect(db.jigPlacementDraft.upsert.mock.calls[0][0].create).toEqual({
      clientDeviceId: 'terminal', photoId: id, cameraId, fileKey, markers: Prisma.DbNull, ...key,
    });
    expect(store.delete).toHaveBeenCalledWith('old.jpg', { integrity: true });
    expect(db.jigPlacement.upsert).not.toHaveBeenCalled();
  });
  it('撮影の競合時は写真を残してDBだけ再試行する', async () => {
    db.$transaction.mockRejectedValueOnce(serializationFailure());
    const response = await app.inject({ method: 'POST', url: kiosk + '/capture', payload: { ...key, barcode: 'X' } });
    expect(response.rawPayload).toEqual(jpeg);
    expect(db.$transaction).toHaveBeenCalledTimes(2);
    expect(store.writeBatch).toHaveBeenCalledTimes(1);
    expect(store.delete).not.toHaveBeenCalled();
  });
  it('撮影の再試行を使い切ったら新しい写真を一度だけ回収する', async () => {
    db.$transaction.mockRejectedValue(serializationFailure());
    const response = await app.inject({ method: 'POST', url: kiosk + '/capture', payload: { ...key, barcode: 'X' } });
    expect(response.statusCode).toBe(409);
    expect(db.$transaction).toHaveBeenCalledTimes(6);
    expect(store.writeBatch).toHaveBeenCalledTimes(1);
    expect(store.delete).toHaveBeenCalledTimes(1);
    expect(store.delete).toHaveBeenCalledWith(store.writeBatch.mock.calls[0][0][0].key, { integrity: true });
  });
  it('品番と資源CDとパレット番号を使って検索する', async () => {
    db.jigPlacement.findUnique.mockResolvedValue(null);
    const response = await app.inject({ url, query: { ...key, palletNo: '1' } });
    expect(response.json()).toEqual({ plan: null });
    expect(db.jigPlacement.findUnique.mock.calls[0][0].where).toEqual({ fhincd_resourceCd_palletNo: key });
  });
  it.each([{ x: -0.1 }, { y: 0.6 }, { width: 0 }, { height: 1.1 }, { angle: 45 }, { jigTypeId: '' }])(
    '不正な枠を拒否 %j', async patch => {
      const res = await app.inject({ method: 'PUT', url, payload: { ...payload, slots: [{ ...slot, ...patch }] } });
      expect(res.statusCode).toBe(400);
      expect(db.$transaction).not.toHaveBeenCalled();
    });
  it('機械の台数を超えたパレットへは保存しない', async () => {
    expect((await app.inject({ method: 'PUT', url, payload: { ...payload, palletNo: 3 } })).statusCode).toBe(400);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('無効な治具を保存しない', async () => {
    db.jigType.count.mockResolvedValue(0);
    expect((await app.inject({ method: 'PUT', url, payload })).statusCode).toBe(400);
    expect(db.jigPlacement.upsert).not.toHaveBeenCalled();
  });
  it('撮影した端末とキーを確認する', async () => {
    db.jigPlacementDraft.findFirst.mockResolvedValue(null);
    expect((await app.inject({ method: 'PUT', url, payload })).statusCode).toBe(409);
    expect(db.jigPlacementDraft.findFirst).toHaveBeenCalledWith({ where: { clientDeviceId: 'terminal', photoId, ...key } });
  });
  it('撮影後にカメラが変更されたら保存しない', async () => {
    db.jigSetupCamera.findFirst.mockResolvedValue(null);
    expect((await app.inject({ method: 'PUT', url, payload })).statusCode).toBe(409);
    expect(db.jigPlacement.upsert).not.toHaveBeenCalled();
  });
  it.each([null, '2026-12-16T00:00:00.000Z'])('別端末が先に保存したら上書きしない（読込版 %s）', async expectedUpdatedAt => {
    db.jigPlacement.findUnique.mockResolvedValue({ updatedAt: new Date('2026-12-17T00:00:00Z') });
    const res = await app.inject({ method: 'PUT', url, payload: { ...payload, expectedUpdatedAt } });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe('ほかの端末で配置が変わりました');
    expect(db.jigPlacement.upsert).not.toHaveBeenCalled();
    expect(db.jigPlacementDraft.delete).not.toHaveBeenCalled();
  });
  it('読み込んだ版が一致すれば更新できる', async () => {
    store.delete.mockRejectedValueOnce(new Error('delete failed'));
    const updatedAt = new Date();
    db.jigPlacement.findUnique.mockResolvedValue({ updatedAt, fileKey: 'old.jpg' });
    const res = await app.inject({ method: 'PUT', url, payload: { ...payload, expectedUpdatedAt: updatedAt.toISOString() } });
    expect(res.statusCode).toBe(204);
    expect(fakes.warn).toHaveBeenCalledWith(expect.objectContaining({ fileKey: 'old.jpg' }), expect.any(String));
    expect(store.delete).toHaveBeenCalledWith('old.jpg', { integrity: true });
  });
  it.each(['P2034', 'P2002'])('DB競合 %s を409にする', async code => {
    db.$transaction.mockRejectedValue(code === 'P2034' ? serializationFailure() : prismaError(code));
    const res = await app.inject({ method: 'PUT', url, payload });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe('ほかの端末で配置が変わりました');
    expect(db.$transaction).toHaveBeenCalledTimes(code === 'P2034' ? 6 : 1);
  });
  it('同じ種類を複数配置し、描画順と比率と向きを保存する', async () => {
    const second = { ...slot, y: 0, angle: 270 };
    const res = await app.inject({ method: 'PUT', url, payload: { ...payload, slots: [slot, second] } });
    expect(res.statusCode).toBe(204);
    const write = db.jigPlacement.upsert.mock.calls[0][0];
    expect(write.create).toEqual({ ...key, fileKey: 'new.jpg', cameraId, markers: Prisma.DbNull,
      slots: { create: [{ ...slot, position: 0 }, { ...second, position: 1 }] } });
    expect(write.update.slots.deleteMany).toEqual({});
    expect(db.jigPlacementDraft.delete).toHaveBeenCalledWith({ where: { photoId } });
  });
});

describe('基準マーク', () => {
  const centers: [number, number][] = [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]];
  const saved = { fileKey: 'new.jpg', centers };
  const plan = { id: photoId, fileKey: saved.fileKey, markers: saved, slots: [slot] };
  const updatedAt = '2026-12-17T01:00:00.000Z';
  const query = { resourceCd: key.resourceCd, alignmentId: photoId, updatedAt };

  it.each([3, 4])('撮影時に%d個の位置を返し、4種類だけ写真キーと保存する', async count => {
    const points = centers.slice(0, count);
    vi.spyOn(markers, 'detectMarkers').mockResolvedValue(points);
    fakes.snapshot.mockResolvedValue({ bytes: Buffer.from(jpeg) });
    const res = await app.inject({ method: 'POST', url: kiosk + '/capture', payload: { ...key, barcode: 'X' } });
    expect(res.headers['x-jig-markers']).toBe(JSON.stringify(points));
    const draft = db.jigPlacementDraft.upsert.mock.calls[0][0].create;
    expect(draft.markers).toEqual(count === 4 ? { fileKey: draft.fileKey, centers } : Prisma.DbNull);
    db.jigPlacementDraft.findFirst.mockResolvedValue({ ...draft, markers: count === 4 ? draft.markers : null });
    expect((await app.inject({ method: 'PUT', url, payload })).statusCode).toBe(204);
    expect(db.jigPlacement.upsert.mock.calls[0][0].create.markers).toEqual(draft.markers);
  });

  it('写真キーが異なる場合は読込・補正・再保存で古いマークを使わない', async () => {
    const stale = { ...plan, cameraId, fileKey: 'retaken.jpg' };
    db.jigPlacement.findUnique.mockResolvedValueOnce(stale);
    db.jigPlacement.findFirst.mockResolvedValue(stale);
    db.jigPlacementDraft.findFirst.mockResolvedValue(stale);
    const res = await app.inject({ url, query: { ...key, palletNo: '1' } });
    expect(res.json().plan.alignmentId).toBeUndefined();
    expect(await frameCorners({ bytes: jpeg, cameraId }, key.resourceCd, photoId, updatedAt)).toBeNull();
    expect((await app.inject({ method: 'PUT', url, payload })).statusCode).toBe(204);
    expect(db.jigPlacement.upsert.mock.calls[0][0].create.markers).toEqual(Prisma.DbNull);
  });

  it('X-Jig-Corners に枠ごとの四隅を1万倍して丸めた順で詰める', async () => {
    vi.spyOn(markers, 'detectMarkers').mockResolvedValue(centers);
    fakes.snapshot.mockResolvedValue({ bytes: Buffer.from(jpeg) });
    db.jigPlacement.findFirst.mockResolvedValue({ ...plan, slots: [slot, { ...slot, x: 0.12346, width: 0.2 }] });
    const res = await app.inject({ url: kiosk + '/frame', query });
    expect(res.headers['x-jig-corners']).toBe(
      '[[0,5000,10000,5000,10000,10000,0,10000],[1235,5000,3235,5000,3235,10000,1235,10000]]');
  });

  it('遮蔽時は同じ配置・版・カメラに限り最後の成功から3分だけ保持する', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    db.jigPlacement.findFirst.mockResolvedValue(plan);
    const detect = vi.spyOn(markers, 'detectMarkers').mockResolvedValue(centers.slice(0, 3));
    const frame = (id = photoId, version = updatedAt, camera = cameraId) =>
      frameCorners({ bytes: Buffer.from(jpeg), cameraId: camera }, key.resourceCd, id, version);
    expect(await frame()).toBeNull();
    detect.mockResolvedValueOnce(centers);
    const first = await frame();
    expect(first).toHaveLength(1);
    expect(await frame(randomUUID())).toBeNull();
    expect(await frame(photoId, '2026-12-17T02:00:00.000Z')).toBeNull();
    expect(await frame(photoId, updatedAt, randomUUID())).toBeNull();
    clock.mockReturnValue(180999);
    expect(await frame()).toEqual(first);
    clock.mockReturnValue(181000);
    expect(await frame()).toBeNull();
  });
});
