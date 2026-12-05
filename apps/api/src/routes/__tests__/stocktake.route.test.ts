import { randomUUID } from 'node:crypto';

import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import sharp from 'sharp';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StocktakeTarget, StocktakeTargetPhoto } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import { registerErrorHandler } from '../../plugins/error-handler.js';
import { registerStocktakeRoutes } from '../stocktake/index.js';

const mock = vi.hoisted(() => ({
  target: { findMany: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), upsert: vi.fn(), update: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  photo: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn() },
  shelf: { findUnique: vi.fn(), findMany: vi.fn() },
  transaction: vi.fn(),
  resolveOrder: vi.fn(),
  purchaseLookup: vi.fn(),
  convert: vi.fn(),
  assertAvailable: vi.fn(),
  send: vi.fn()
}));

vi.mock('../../lib/prisma.js', () => ({
  prisma: { stocktakeTarget: mock.target, stocktakeTargetPhoto: mock.photo, mobilePlacementShelf: mock.shelf, $transaction: mock.transaction }
}));
vi.mock('../../lib/auth.js', () => ({
  authorizeRoles: (...roles: string[]) => async (request: { headers: Record<string, string> }) => {
    if (!roles.includes(request.headers['x-test-role'])) throw new ApiError(403, '操作権限がありません');
  }
}));
vi.mock('../kiosk/shared.js', () => ({
  requireClientDevice: async (key: unknown) => {
    if (key !== 'test-key') throw new ApiError(401, '端末キーが必要です');
    return { clientDevice: { id: 'device-id', apiKey: key, statusClientId: null } };
  }
}));
vi.mock('../../config/env.js', async importOriginal => {
  const { env } = await importOriginal<typeof import('../../config/env.js')>();
  return { env: { ...env, ASSEMBLY_PROCEDURE_MAIL_DOMAIN: 'example.com' } };
});
vi.mock('../../services/mobile-placement/mobile-placement-order-lookup.js', () => ({ resolveScheduleRowByProductNo: mock.resolveOrder }));
vi.mock('../../services/purchase-order-lookup/purchase-order-lookup-query.service.js', () => ({ findPurchaseOrderLookupRows: mock.purchaseLookup }));
vi.mock('../../services/kiosk-documents/adapters/playwright-html-to-pdf.adapter.js', () => ({
  PlaywrightHtmlToPdfAdapter: class { convert = mock.convert; }
}));
vi.mock('../../services/assembly/procedure-manual-gmail-send.js', () => ({
  procedureManualGmailSender: { assertAvailable: mock.assertAvailable, send: mock.send }
}));

const targetPath = '/mobile-placement/stocktake/targets';
const mailPath = '/mobile-placement/stocktake/pdf-mail';
const adminPath = '/admin/stocktake';
const device = { 'x-client-key': 'test-key' };
const admin = { 'x-test-role': 'ADMIN' };
const now = new Date('2026-12-05T01:45:00Z');
const shelf = { shelfCodeRaw: 'A-1', displayLabel: '研削A-1' };
const targetId = randomUUID();
const secondId = randomUUID();
const photoPath = targetPath + '/' + targetId + '/photos/';
let jpeg: Buffer;

function newTarget(id = targetId, fields: Partial<StocktakeTarget> = {}): StocktakeTarget {
  return {
    id, fseiban: 'A123456', fhincd: 'SG-0412', partName: 'スライドガイド', quantity: 4, machineName: 'RS-200',
    sortOrder: 0, shelfCodeRaw: null, shelfLinkedAt: null, transferOrderBarcodeRaw: null, actualSlipRaw: null,
    transferSlipMatch: null, actualSlipMatch: null, slipLinkedAt: null, updatedByClientDeviceId: null, updatedAt: now, createdAt: now, ...fields
  };
}

type TargetQuery = {
  where?: {
    id?: string;
    fseiban_fhincd?: { fseiban: string; fhincd: string };
    fseiban?: { in: string[] };
    transferOrderBarcodeRaw?: null;
    actualSlipRaw?: null;
  };
};

function csvRequest(csv: string) {
  const boundary = 'vitest-stocktake-csv';
  return {
    method: 'POST' as const,
    url: adminPath + '/import',
    headers: { ...admin, 'content-type': 'multipart/form-data; boundary=' + boundary },
    payload: [
      '--' + boundary, 'Content-Disposition: form-data; name="file"; filename="parts.csv"', 'Content-Type: text/csv', '',
      csv, '--' + boundary + '--', ''
    ].join('\r\n')
  };
}

describe('stocktake routes', () => {
  let app: ReturnType<typeof Fastify>;
  let targets: StocktakeTarget[];
  let photos: StocktakeTargetPhoto[];

  beforeAll(async () => {
    jpeg = await sharp({ create: { width: 480, height: 640, channels: 3, background: '#709b90' } }).jpeg().toBuffer();
  });

  beforeEach(async () => {
    vi.resetAllMocks();
    targets = [newTarget()];
    photos = [];
    const attachPhotoMetadata = (target: StocktakeTarget) => ({
      ...target, photos: photos.filter(photo => photo.targetId === target.id).map(({ slot, updatedAt }) => ({ slot, updatedAt }))
    });
    const lookup = ({ where }: TargetQuery) => targets.find(target => {
      if (where?.fseiban_fhincd) return where.fseiban_fhincd.fseiban === target.fseiban && where.fseiban_fhincd.fhincd === target.fhincd;
      return target.id === where?.id;
    });
    mock.target.findUnique.mockImplementation(lookup);
    mock.target.findUniqueOrThrow.mockImplementation((query: TargetQuery) => attachPhotoMetadata(lookup(query)!));
    mock.target.findMany.mockImplementation(({ where }: TargetQuery) => targets
      .filter(target => !where?.fseiban || where.fseiban.in.includes(target.fseiban.toUpperCase()))
      .sort((a, b) => a.sortOrder - b.sortOrder).map(attachPhotoMetadata));
    mock.target.upsert.mockImplementation((query: TargetQuery & { create: Partial<StocktakeTarget>; update: Partial<StocktakeTarget> }) => {
      const existing = lookup(query);
      if (existing) return Object.assign(existing, query.update);
      const added = newTarget(randomUUID(), query.create);
      targets.push(added);
      return added;
    });
    mock.target.update.mockImplementation((query: TargetQuery & { data: Partial<StocktakeTarget> }) => {
      const target = lookup(query);
      if (!target) throw new ApiError(404, '部品が見つかりません');
      return attachPhotoMetadata(Object.assign(target, query.data));
    });
    mock.target.updateMany.mockImplementation((query: TargetQuery & { data: Partial<StocktakeTarget> }) => {
      const target = lookup(query);
      if (!target || (query.where?.actualSlipRaw === null && target.actualSlipRaw !== null)
        || (query.where?.transferOrderBarcodeRaw === null && target.transferOrderBarcodeRaw !== null)) return { count: 0 };
      Object.assign(target, query.data);
      return { count: 1 };
    });
    mock.transaction.mockImplementation(async transaction => transaction({ stocktakeTarget: mock.target, stocktakeTargetPhoto: mock.photo }));
    mock.shelf.findMany.mockResolvedValue([shelf]);
    mock.shelf.findUnique.mockImplementation(({ where }) => where.shelfCodeRaw === shelf.shelfCodeRaw ? shelf : null);
    mock.resolveOrder.mockImplementation(async raw => raw.trim() === 'MO-20261105-0412'
      ? { fseiban: 'A123456', fhincd: 'SG-0412' } : null);
    mock.purchaseLookup.mockResolvedValue([]);
    mock.convert.mockResolvedValue(Buffer.from('%PDF-stocktake'));
    mock.send.mockResolvedValue({ id: 'gmail-message-id' });
    app = Fastify();
    registerErrorHandler(app);
    await app.register(multipart);
    registerStocktakeRoutes(app);
  });

  afterEach(async () => { vi.useRealTimers(); await app.close(); });

  it.each([
    ['GET', targetPath],
    ['GET', targetPath + '/by-slip?raw=code'],
    ['PUT', targetPath + '/' + targetId + '/shelf'],
    ['PUT', targetPath + '/' + targetId + '/slip'],
    ['PUT', photoPath + '1'],
    ['GET', photoPath + '1'],
    ['POST', mailPath]
  ] as const)('requires a device key for %s %s', async (method, url) => {
    expect((await app.inject({ method, url })).statusCode).toBe(401);
  });

  it('requires ADMIN for import and delete, and deletes through the stocktake target model', async () => {
    const request = csvRequest('機種名,製番,品名,個数,品番');
    expect((await app.inject({ ...request, headers: { ...request.headers, ...device, 'x-test-role': 'MANAGER' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: adminPath + '/targets', headers: device })).statusCode).toBe(403);
    expect(mock.transaction).not.toHaveBeenCalled();
    expect(mock.target.deleteMany).not.toHaveBeenCalled();
    mock.target.deleteMany.mockResolvedValueOnce({ count: 3 });
    expect((await app.inject({ method: 'DELETE', url: adminPath + '/targets', headers: admin })).json()).toEqual({ deleted: 3 });
    expect(mock.target.deleteMany).toHaveBeenCalledExactlyOnceWith();
  });

  it('upserts by both keys in import order, preserving shelf, photos, slip, and device, and reports invalid lines', async () => {
    Object.assign(targets[0], { shelfCodeRaw: 'A-1', shelfLinkedAt: now, actualSlipRaw: 'A123456-SG-0412',
      slipLinkedAt: now, actualSlipMatch: true, updatedByClientDeviceId: 'device-id' });
    photos.push({ targetId, slot: 2, contentType: 'image/jpeg', bytes: jpeg, byteSize: jpeg.length, updatedAt: now });
    const request = csvRequest('\uFEFF品番,機種名,品名,個数,製番\r\n" n-05 ",,新しい部品,," a123456 "\r\n' +
      'sg-0412,RS-300,ガイド,5,a123456\r\n\r\nERR,RS-200,不正,1.5,A123456\r\nERR-2,RS-200,欠落\r\n' +
      'SG-0412,RS-999,重複,9,A123456\r\n');
    const result = await app.inject(request);

    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({ added: 1, updated: 1, errors: [
      { line: 5, reason: '個数は整数で入力してください' }, { line: 6, reason: '列数が見出しと一致しません' },
      { line: 7, reason: '同じ製番・品番の行がすでにあります' }
    ] });
    expect(mock.target.upsert).toHaveBeenLastCalledWith({
      where: { fseiban_fhincd: { fseiban: 'A123456', fhincd: 'SG-0412' } },
      create: { fseiban: 'A123456', fhincd: 'SG-0412', machineName: 'RS-300', partName: 'ガイド', quantity: 5, sortOrder: 1 },
      update: { machineName: 'RS-300', partName: 'ガイド', quantity: 5, sortOrder: 1 },
      select: { id: true }
    });
    const list = (await app.inject({ url: targetPath, headers: device })).json();
    expect(list.targets).toMatchObject([
      { fhincd: 'N-05', sortOrder: 0, quantity: null, machineName: null },
      { id: targetId, partName: 'ガイド', quantity: 5, sortOrder: 1, shelfName: '研削A-1', shelfCodeRaw: 'A-1',
        photos: [{ slot: 2, updatedAt: now.toISOString() }], actualSlipRaw: 'A123456-SG-0412', slipMatch: true }
    ]);
    expect(list.targets[1].photos[0]).not.toHaveProperty('bytes');
    expect(mock.target.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      include: { photos: { select: { slot: true, updatedAt: true }, orderBy: { slot: 'asc' } } }
    }));
    expect(targets[0].updatedByClientDeviceId).toBe('device-id');
    expect((await app.inject(csvRequest('品番,機種名,品名,個数,製番\r\nN-05,,新しい部品,,A123456\r\n'))).json())
      .toEqual({ added: 0, updated: 1, errors: [] });
  });

  it('links registered shelves and clears a link with null', async () => {
    const url = targetPath + '/' + targetId + '/shelf';
    const set = (shelfCodeRaw: string | null) => app.inject({ method: 'PUT', url, headers: device, payload: { shelfCodeRaw } });
    expect((await set('missing')).statusCode).toBe(404);
    expect((await set(shelf.shelfCodeRaw)).json()).toMatchObject({ shelfCodeRaw: 'A-1', shelfName: '研削A-1', shelfLinkedAt: expect.any(String) });
    expect((await set(null)).json()).toMatchObject({ shelfCodeRaw: null, shelfName: null, shelfLinkedAt: null });
    expect(targets[0].updatedByClientDeviceId).toBe('device-id');
  });

  it.each([
    ['transfer', ' MO-20261105-0412 ', true],
    ['transfer', 'MO-unknown', null],
    ['actual', 'a123456-sg-0412', true],
    ['actual', 'A123456-SG-0999', false],
    ['actual', '1234567890', true],
    ['actual', '1234567891', false],
    ['actual', '1234567892', null],
  ] as const)('stores %s raw %s and reports slipMatch=%s', async (kind, raw, slipMatch) => {
    if (raw === '1234567890') targets[0].fhincd = 'SG-0412(B)';
    if (raw === '1234567890' || raw === '1234567891') {
      mock.purchaseLookup.mockResolvedValueOnce([{ seiban: 'A123456', purchasePartCodeRaw: raw === '1234567891' ? 'SG-0999' : 'SG-0412(A)' }]);
    }
    const result = await app.inject({ method: 'PUT', url: targetPath + '/' + targetId + '/slip', headers: device, payload: { kind, raw } });
    const field = kind === 'actual' ? 'actualSlipRaw' : 'transferOrderBarcodeRaw';
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ [field]: raw, slipMatch, slipLinkedAt: expect.any(String) });
    expect(targets[0].updatedByClientDeviceId).toBe('device-id');
  });

  it('keeps the result for each slip when the other slip is scanned', async () => {
    const save = async (kind: 'transfer' | 'actual', raw: string) => (await app.inject({
      method: 'PUT', url: targetPath + '/' + targetId + '/slip', headers: device, payload: { kind, raw }
    })).json();
    mock.resolveOrder.mockResolvedValueOnce({ fseiban: 'A123456', fhincd: 'SG-0999' });
    expect(await save('transfer', 'MO-wrong')).toMatchObject({ transferSlipMatch: false, actualSlipMatch: null, slipMatch: false });
    expect(await save('actual', 'A123456-SG-0412')).toMatchObject({
      transferOrderBarcodeRaw: 'MO-wrong', transferSlipMatch: false, actualSlipMatch: true, slipMatch: false
    });
    expect(await save('transfer', 'MO-unknown')).toMatchObject({ transferSlipMatch: null, actualSlipMatch: true, slipMatch: null });
    expect(await save('transfer', 'MO-20261105-0412')).toMatchObject({ transferSlipMatch: true, actualSlipMatch: true, slipMatch: true });
  });

  it('locates a target by both identifiers and leaves an existing slip intact when opened by scanning', async () => {
    targets.push(newTarget(secondId, { fhincd: 'BP-1203-A' }));
    const find = (raw: string) => app.inject({ url: targetPath + '/by-slip?raw=' + encodeURIComponent(raw), headers: device });
    expect((await find('MO-20261105-0412')).json()).toEqual({ targetId, kind: 'transfer' });
    expect((await find('A123456-BP-1203-A')).json()).toEqual({ targetId: secondId, kind: 'actual' });
    mock.resolveOrder.mockResolvedValue({ fseiban: 'A123456', fhincd: 'SG-0412' });
    expect((await find('1234567890')).json()).toEqual({ targetId, kind: null });
    expect(mock.target.updateMany).not.toHaveBeenCalled();
    mock.resolveOrder.mockResolvedValue(null);
    expect((await find('A123456')).statusCode).toBe(404);
    targets[0].actualSlipRaw = 'earlier-read';
    const res = await app.inject({ method: 'PUT', url: targetPath + '/' + targetId + '/slip', headers: device,
      payload: { kind: 'actual', raw: 'A123456-SG-0412', onlyIfEmpty: true } });
    expect(res.json()).toMatchObject({ actualSlipRaw: 'earlier-read' });
  });

  it.each(['0', '4', '2.5'])('rejects slot %s for both photo operations', async slot => {
    expect((await app.inject({ url: photoPath + slot, headers: device })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: photoPath + slot, headers: device,
      payload: { contentType: 'image/jpeg', dataBase64: jpeg.toString('base64') } })).statusCode).toBe(400);
    expect(mock.transaction).not.toHaveBeenCalled();
    expect(mock.photo.findUnique).not.toHaveBeenCalled();
  });

  it('writes a binary photo and returns it from the protected GET', async () => {
    mock.photo.upsert.mockResolvedValueOnce({ updatedAt: now });
    const res = await app.inject({ method: 'PUT', url: photoPath + '3', headers: device,
      payload: { contentType: 'image/jpeg', dataBase64: jpeg.toString('base64') } });
    expect(res.json()).toMatchObject({ photo: { slot: 3, updatedAt: now.toISOString() } });
    const data = { contentType: 'image/jpeg', bytes: jpeg, byteSize: jpeg.length };
    expect(mock.photo.upsert).toHaveBeenCalledExactlyOnceWith({ where: { targetId_slot: { targetId, slot: 3 } },
      create: { targetId, slot: 3, ...data }, update: data, select: { updatedAt: true } });
    mock.photo.findUnique.mockResolvedValueOnce(data);
    const get = await app.inject({ url: photoPath + '3', headers: device });
    expect(get.headers['content-type']).toBe('image/jpeg');
    expect(get.rawPayload).toEqual(jpeg);
  });

  it('rejects an oversized request and does not save an invalid photo', async () => {
    const upload = (dataBase64: string) => app.inject({ method: 'PUT', url: photoPath + '1', headers: device,
      payload: { contentType: 'image/jpeg', dataBase64 } });
    expect((await upload('A'.repeat(1_500_000))).statusCode).toBe(413);
    expect((await upload('AA==')).statusCode).toBe(400);
    expect(mock.photo.upsert).not.toHaveBeenCalled();
  });

  it('requires a shelf, all slots and a slip with no mismatch for completion', async () => {
    const list = async () => (await app.inject({ url: targetPath, headers: device })).json().completed;
    expect(await list()).toBe(0);
    Object.assign(targets[0], { shelfCodeRaw: 'A-1', actualSlipRaw: 'unresolved' });
    for (const slot of [1, 3]) photos.push({ targetId, slot, contentType: 'image/jpeg', bytes: jpeg, byteSize: jpeg.length, updatedAt: now });
    expect(await list()).toBe(0);
    photos.push({ ...photos[0], slot: 2 });
    expect(await list()).toBe(1);
    targets[0].actualSlipMatch = false;
    expect(await list()).toBe(0);
    targets[0].actualSlipRaw = null;
    expect(await list()).toBe(0);
    targets[0].transferOrderBarcodeRaw = 'MO-20261105-0412';
    expect(await list()).toBe(1);
    targets[0].shelfCodeRaw = null;
    expect(await list()).toBe(0);
  });

  it.each(['all', 'todo'] as const)('sends only the %s PDF scope to the configured domain', async scope => {
    targets[0] = newTarget(targetId, { partName: '完了部品 & <確認>', shelfCodeRaw: 'A-1', transferOrderBarcodeRaw: 'MO-20261105-0412',
      actualSlipRaw: '現品票《確認》', transferSlipMatch: true, actualSlipMatch: true });
    targets.push(newTarget(secondId, { partName: '未完了部品', fhincd: 'OTHER' }));
    photos = [1, 2, 3].map(slot => ({ targetId, slot, contentType: 'image/jpeg', bytes: jpeg, byteSize: jpeg.length, updatedAt: now }));
    mock.photo.findMany.mockImplementation(({ where }) => photos.filter(photo => where.targetId.in.includes(photo.targetId)));

    vi.setSystemTime(now);
    const result = await app.inject({ method: 'POST', url: mailPath, headers: device, payload: { localPart: 'tanaka.test', scope } });
    expect(result.json()).toEqual({ messageId: 'gmail-message-id' });
    const count = scope === 'all' ? 2 : 1;
    expect(mock.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: 'tanaka.test@example.com',
      subject: '棚卸し 対象部品 ' + count + '件', filename: expect.stringMatching(/^棚卸し-.*\.pdf$/), pdf: Buffer.from('%PDF-stocktake') }),
      expect.any(Function));
    const html: string = mock.convert.mock.lastCall?.[0];
    expect(html).toContain('対象部品 ' + count + '件');
    expect(html).toContain('2026-12-05 10:45 JST');
    expect(html).toContain('未完了部品');
    if (scope === 'all') {
      expect(html).toContain('完了部品 &amp; &lt;確認&gt;');
      expect(html).toContain('MO-20261105-0412 / 現品票《確認》');
      const embeds = [...html.matchAll(/data:image\/jpeg;base64,([^"]+)/g)];
      expect(embeds).toHaveLength(3);
      expect(await sharp(Buffer.from(embeds[0][1], 'base64')).metadata()).toMatchObject({ width: 180, height: 240 });
    } else {
      expect(html).not.toContain('完了部品 &amp;');
      expect(html).not.toContain('data:image/');
    }
  });

  it('rejects an address with its own domain or consecutive dots', async () => {
    for (const localPart of ['tanaka@elsewhere.example', 'tanaka..test']) {
      const res = await app.inject({ method: 'POST', url: mailPath, headers: device, payload: { localPart, scope: 'all' } });
      expect(res.statusCode).toBe(400);
    }
    expect(mock.convert).not.toHaveBeenCalled();
    expect(mock.send).not.toHaveBeenCalled();
  });
});
