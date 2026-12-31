import { randomUUID } from 'node:crypto';

import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import sharp from 'sharp';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Prisma, StocktakeTarget, StocktakeTargetPhoto } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import { registerErrorHandler } from '../../plugins/error-handler.js';
import { registerStocktakeRoutes } from '../stocktake/index.js';

const mock = vi.hoisted(() => ({
  target: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  photo: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn() },
  setting: { findUnique: vi.fn(), upsert: vi.fn() },
  shelf: { findUnique: vi.fn(), findMany: vi.fn() },
  branchPlacements: vi.fn(),
  currentPlacements: vi.fn(),
  transaction: vi.fn(),
  executeRaw: vi.fn(),
  targetRowLock: vi.fn(),
  resolveOrder: vi.fn(),
  scheduleQuery: vi.fn(),
  resolveMachine: vi.fn(),
  seibanProgress: vi.fn(),
  machineNames: vi.fn(),
  purchaseLookup: vi.fn(),
  convert: vi.fn(),
  assertAvailable: vi.fn(),
  send: vi.fn()
}));

vi.mock('../../lib/prisma.js', () => ({
  prisma: { stocktakeTarget: mock.target, stocktakeTargetPhoto: mock.photo, stocktakeSetting: mock.setting, mobilePlacementShelf: mock.shelf,
    orderPlacementBranchState: { findMany: mock.branchPlacements }, haizenCurrentPlacement: { findMany: mock.currentPlacements },
    $transaction: mock.transaction, $queryRaw: mock.scheduleQuery }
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
vi.mock('../../services/production-schedule/production-schedule-lookup.service.js', () => ({
  resolveMachineNameForSeiban: mock.resolveMachine
}));
vi.mock('../../services/production-schedule/seiban-progress.service.js', () => ({ fetchSeibanProgressRows: mock.seibanProgress }));
vi.mock('../../services/production-schedule/seiban-machine-display-names.service.js', () => ({ resolveSeibanMachineDisplayNamesBatched: mock.machineNames }));
vi.mock('../../services/purchase-order-lookup/purchase-order-lookup-query.service.js', () => ({ findPurchaseOrderLookupRows: mock.purchaseLookup }));
vi.mock('../../services/kiosk-documents/adapters/playwright-html-to-pdf.adapter.js', () => ({
  PlaywrightHtmlToPdfAdapter: class { convert = mock.convert; }
}));
vi.mock('../../services/assembly/procedure-manual-gmail-send.js', () => ({
  procedureManualGmailSender: { assertAvailable: mock.assertAvailable, send: mock.send }
}));

const targetPath = '/mobile-placement/stocktake/targets';
const partsPath = '/mobile-placement/stocktake/parts';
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
    countedQuantity: null, listed: true, sortOrder: 0, shelfCodeRaw: null, shelfLinkedAt: null, transferOrderBarcodeRaw: null, actualSlipRaw: null,
    transferSlipMatch: null, actualSlipMatch: null, slipLinkedAt: null, updatedByClientDeviceId: null, updatedAt: now, createdAt: now, ...fields
  };
}

type PartCodeFilter = { in?: string[]; equals?: string; mode?: 'insensitive' };
type TargetWhere = Partial<Pick<StocktakeTarget, 'shelfCodeRaw' | 'countedQuantity' | 'transferOrderBarcodeRaw' | 'actualSlipRaw' | 'listed'>> & {
  id?: string | { in: string[] };
  fseiban?: string | null | PartCodeFilter;
  fhincd?: string | null | PartCodeFilter;
  photos?: { none: object };
};
type TargetQuery = { where?: TargetWhere; data: Partial<StocktakeTarget> };

function matchesCode(value: string | null, filter: string | null | PartCodeFilter | undefined) {
  if (typeof filter !== 'object' || filter === null) return filter === undefined || filter === value;
  const comparable = filter.mode === 'insensitive' ? value?.toUpperCase() : value;
  return comparable != null && (filter.in?.includes(comparable) ?? filter.equals === comparable);
}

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
    const matches = (target: StocktakeTarget, where: TargetWhere = {}) => {
      const { id, fseiban, fhincd, photos: photoFilter, ...fields } = where;
      return matchesCode(target.fseiban, fseiban) && matchesCode(target.fhincd, fhincd)
        && matchesCode(target.id, id)
        && (!photoFilter || photos.every(photo => photo.targetId !== target.id))
        && Object.entries(fields).every(([key, value]) => target[key as keyof StocktakeTarget] === value);
    };
    const lookup = ({ where }: TargetQuery) => targets.find(target => matches(target, where));
    mock.target.findUnique.mockImplementation(lookup);
    mock.target.findFirst.mockImplementation(({ where, select, include }: TargetQuery & { select?: Record<string, true>; include?: { photos: object } }) => {
      const target = targets.filter(target => matches(target, where)).sort((a, b) => Number(b.listed) - Number(a.listed))[0];
      if (!target) return target;
      if (select) return Object.fromEntries(Object.keys(select).map(key => [key, target[key as keyof StocktakeTarget]]));
      return include?.photos ? attachPhotoMetadata(target) : target;
    });
    mock.target.findUniqueOrThrow.mockImplementation((query: TargetQuery) => {
      const target = lookup(query);
      if (!target) throw new ApiError(404, '部品が見つかりません');
      return attachPhotoMetadata(target);
    });
    mock.target.findMany.mockImplementation(({ where, select }: TargetQuery & { select?: Record<string, true> }) => targets
      .filter(target => matches(target, where))
      .sort((a, b) => Number(b.listed) - Number(a.listed) || a.sortOrder - b.sortOrder || a.createdAt.getTime() - b.createdAt.getTime())
      .map(target => select ? Object.fromEntries(Object.keys(select).map(key => [key, target[key as keyof StocktakeTarget]])) : attachPhotoMetadata(target)));
    mock.target.create.mockImplementation(({ data }: TargetQuery) => {
      const added = newTarget(randomUUID(), { machineName: null, partName: null, quantity: null, listed: false, ...data });
      targets.push(added);
      return attachPhotoMetadata(added);
    });
    mock.target.update.mockImplementation((query: TargetQuery) => {
      const target = lookup(query);
      if (!target) throw new ApiError(404, '部品が見つかりません');
      return attachPhotoMetadata(Object.assign(target, query.data));
    });
    mock.target.updateMany.mockImplementation(({ where, data }: TargetQuery) => {
      const matched = targets.filter(target => matches(target, where));
      matched.forEach(target => Object.assign(target, data));
      return { count: matched.length };
    });
    mock.target.deleteMany.mockImplementation(({ where }: TargetQuery) => {
      const before = targets.length;
      targets = targets.filter(target => !matches(target, where));
      photos = photos.filter(photo => targets.some(target => target.id === photo.targetId));
      return { count: before - targets.length };
    });
    mock.transaction.mockImplementation(async transaction => transaction({
      stocktakeTarget: mock.target, stocktakeTargetPhoto: mock.photo, $executeRaw: mock.executeRaw, $queryRaw: mock.targetRowLock
    }));
    mock.shelf.findMany.mockResolvedValue([shelf]);
    mock.shelf.findUnique.mockImplementation(({ where }) => where.shelfCodeRaw === shelf.shelfCodeRaw ? shelf : null);
    mock.resolveOrder.mockImplementation(async raw => raw.trim() === 'MO-20261105-0412'
      ? { fseiban: 'A123456', fhincd: 'SG-0412' } : null);
    mock.scheduleQuery.mockResolvedValue([]);
    mock.branchPlacements.mockResolvedValue([]);
    mock.currentPlacements.mockResolvedValue([]);
    mock.resolveMachine.mockResolvedValue('RS-200');
    mock.seibanProgress.mockResolvedValue([]);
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
    ['GET', targetPath + '/keys'],
    ['GET', targetPath + '/by-slip?raw=code'],
    ['POST', targetPath],
    ['DELETE', targetPath + '/' + targetId],
    ['GET', partsPath + '/by-slip?raw=code'],
    ['GET', partsPath + '/search?q=code'],
    ['PUT', targetPath + '/' + targetId + '/part'],
    ['PUT', targetPath + '/' + targetId + '/count'],
    ['PUT', targetPath + '/' + targetId + '/shelf'],
    ['PUT', targetPath + '/' + targetId + '/slip'],
    ['PUT', photoPath + '1'],
    ['GET', photoPath + '1'],
    ['POST', mailPath],
    ['PUT', '/mobile-placement/stocktake/enabled']
  ] as const)('requires a device key for %s %s', async (method, url) => {
    expect((await app.inject({ method, url })).statusCode).toBe(401);
  });

  it('lists only the target keys in the same order as the full list', async () => {
    targets.unshift(newTarget(secondId, { listed: false, fseiban: null, fhincd: null, shelfCodeRaw: 'B-2' }));
    const full = await app.inject({ url: targetPath, headers: device });
    const { orderBy } = mock.target.findMany.mock.lastCall![0];
    mock.setting.findUnique.mockResolvedValueOnce({ key: 'default', enabled: false, updatedAt: now });
    const keys = await app.inject({ url: targetPath + '/keys', headers: device });
    expect(keys.statusCode).toBe(200);
    expect(keys.json()).toEqual({
      enabled: false,
      targets: full.json().targets.map(({ id, fseiban, fhincd, shelfCodeRaw }: StocktakeTarget) => ({ id, fseiban, fhincd, shelfCodeRaw }))
    });
    expect(mock.target.findMany).toHaveBeenLastCalledWith({ orderBy, select: { id: true, fseiban: true, fhincd: true, shelfCodeRaw: true } });
  });

  it('reports the stocktake as enabled without a setting row and disabled when the row says so', async () => {
    mock.setting.findUnique.mockResolvedValueOnce(null);
    expect((await app.inject({ url: targetPath, headers: device })).json().enabled).toBe(true);
    mock.setting.findUnique.mockResolvedValueOnce({ key: 'default', enabled: false, updatedAt: now });
    expect((await app.inject({ url: targetPath, headers: device })).json().enabled).toBe(false);
  });

  it('saves the enabled switch and rejects a body that is not a boolean', async () => {
    mock.setting.upsert.mockResolvedValueOnce({ key: 'default', enabled: false, updatedAt: now });
    const put = (payload: object) => app.inject({ method: 'PUT', url: '/mobile-placement/stocktake/enabled', headers: device, payload });
    const saved = await put({ enabled: false });
    expect(saved.json()).toEqual({ enabled: false });
    expect(mock.setting.upsert).toHaveBeenCalledExactlyOnceWith({ where: { key: 'default' }, create: { key: 'default', enabled: false }, update: { enabled: false } });
    expect((await put({ enabled: 'no' })).statusCode).toBe(400);
  });

  it('requires ADMIN and preserves records with any field evidence when clearing the list', async () => {
    const request = csvRequest('機種名,製番,品名,個数,品番');
    expect((await app.inject({ ...request, headers: { ...request.headers, ...device, 'x-test-role': 'MANAGER' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: adminPath + '/targets', headers: device })).statusCode).toBe(403);
    expect(mock.transaction).not.toHaveBeenCalled();
    expect(mock.target.deleteMany).not.toHaveBeenCalled();
    const preserved = [
      newTarget(randomUUID(), { shelfCodeRaw: 'A-1' }),
      newTarget(randomUUID(), { countedQuantity: 0 }),
      newTarget(randomUUID(), { actualSlipRaw: 'actual' }),
      newTarget(randomUUID(), { transferOrderBarcodeRaw: 'transfer' }),
      newTarget(randomUUID()),
      newTarget(randomUUID(), { countedQuantity: 2, listed: false })
    ];
    targets.push(...preserved);
    photos.push({ targetId: preserved[4].id, slot: 2, contentType: 'image/jpeg', bytes: jpeg, byteSize: jpeg.length, updatedAt: now });
    mock.targetRowLock.mockResolvedValueOnce([{ acquired: true }]);
    expect((await app.inject({ method: 'DELETE', url: adminPath + '/targets', headers: admin })).json()).toEqual({ deleted: 1, unlisted: 5 });
    expect(targets.map(target => target.id)).toEqual(preserved.map(target => target.id));
    expect(targets.every(target => !target.listed)).toBe(true);
    expect(photos).toHaveLength(1);
  });

  it('updates list fields on all matching shelf records while keeping their counts, shelves, photos and slips', async () => {
    Object.assign(targets[0], { shelfCodeRaw: 'A-1', shelfLinkedAt: now, countedQuantity: 0, actualSlipRaw: 'A123456-SG-0412',
      slipLinkedAt: now, actualSlipMatch: true, updatedByClientDeviceId: 'device-id' });
    targets.push(newTarget(secondId, { fseiban: 'a123456', fhincd: 'sg-0412', shelfCodeRaw: 'B-2', countedQuantity: 12, listed: false }));
    photos.push({ targetId, slot: 2, contentType: 'image/jpeg', bytes: jpeg, byteSize: jpeg.length, updatedAt: now });
    const request = csvRequest('\uFEFF品番,機種名,品名,個数,製番\r\n" n-05 ",,新しい部品,," a123456 "\r\n' +
      'sg,RS-300,ガイド,5,a123456\r\n\r\nERR,RS-200,不正,1.5,A123456\r\nBAD-2,RS-200,欠落\r\n' +
      'SG-0412,RS-999,重複,9,A123456\r\n');
    const result = await app.inject(request);

    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({ added: 1, updated: 1, errors: [
      { line: 5, reason: '個数は整数で入力してください' }, { line: 6, reason: '列数が見出しと一致しません' },
      { line: 7, reason: '同じ製番・品番の行がすでにあります' }
    ] });
    const list = (await app.inject({ url: targetPath, headers: device })).json();
    expect(list.targets).toMatchObject([
      { fhincd: 'N-05', sortOrder: 0, quantity: null, machineName: null },
      { id: targetId, partName: 'ガイド', quantity: 5, countedQuantity: 0, listed: true, sortOrder: 1, shelfName: '研削A-1', shelfCodeRaw: 'A-1',
        photos: [{ slot: 2, updatedAt: now.toISOString() }], actualSlipRaw: 'A123456-SG-0412', slipMatch: true },
      { id: secondId, fseiban: 'a123456', fhincd: 'sg-0412', shelfCodeRaw: 'B-2', partName: 'ガイド', quantity: 5, countedQuantity: 12, listed: true }
    ]);
    expect(list.targets[1].photos[0]).not.toHaveProperty('bytes');
    expect(mock.target.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      include: { photos: { select: { slot: true, updatedAt: true }, orderBy: { slot: 'asc' } } }
    }));
    expect(targets[0].updatedByClientDeviceId).toBe('device-id');
    expect((await app.inject(csvRequest('品番,機種名,品名,個数,製番\r\nN-05,,新しい部品,,A123456\r\n'))).json())
      .toEqual({ added: 0, updated: 1, errors: [] });
  });

  const scheduleGuide = { fseiban: 'a123456', fhincd: 'sg-0412', partName: '日程のガイド' };
  const guide = { fseiban: 'A123456', fhincd: 'SG-0412', partName: '日程のガイド', machineName: 'RS-200' };
  const pair = { fseiban: ' a123456 ', fhincd: 'sg-0412' };
  const postTarget = (payload: object) => app.inject({ method: 'POST', url: targetPath, headers: device, payload });
  const postShelfTarget = (shelfCodeRaw = shelf.shelfCodeRaw) => postTarget({ ...pair, shelfCodeRaw });
  const removeIfBlank = () => app.inject({ method: 'DELETE', url: targetPath + '/' + targetId + '?ifBlank=true', headers: device });

  it.each([false, true])('creates a record for a scheduled part with a slip and inherits listed fields (exact=%s)', async exact => {
    if (!exact) targets[0].fhincd = 'SG';
    else targets.unshift(newTarget(secondId, { fhincd: 'SG', quantity: 99, sortOrder: -1 }));
    const create = (payload: object) => app.inject({ method: 'POST', url: targetPath, headers: device, payload });
    const blank = await create({});
    expect(blank.statusCode).toBe(201);
    expect(blank.json()).toMatchObject({ fseiban: null, fhincd: null, partName: null, countedQuantity: null, listed: false, sortOrder: 1_000_000 });
    const slip = { kind: 'actual', raw: 'a123456-sg-0412' };
    expect((await create({ slip })).json()).toMatchObject({ fseiban: null, actualSlipRaw: slip.raw, actualSlipMatch: null });
    mock.scheduleQuery.mockResolvedValueOnce([scheduleGuide]);
    const linked = await create({ ...pair, slip });
    expect(linked.statusCode).toBe(201);
    // 取り込み済みの同じ部品の一覧の値と並び順を引き継ぐ
    expect(linked.json()).toMatchObject({ ...guide, partName: 'スライドガイド', actualSlipRaw: slip.raw, actualSlipMatch: true,
      quantity: 4, listed: true, sortOrder: 0 });
    expect(linked.json().id).not.toBe(targetId);
    expect((await create({ fseiban: pair.fseiban })).statusCode).toBe(400);
    const missing = await create({ fseiban: 'Z999999', fhincd: 'NONE-1' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().message).toBe('生産日程に見つかりません');
    const list = (await app.inject({ url: targetPath, headers: device })).json();
    expect(list.targets.map((record: StocktakeTarget) => record.id)).toContain(targetId);
  });

  it('creates a field record with the part and shelf in one write', async () => {
    targets[0].shelfCodeRaw = 'B-2';
    const reply = await postShelfTarget();
    expect(reply.statusCode).toBe(201);
    expect(reply.json()).toMatchObject({ fseiban: 'A123456', fhincd: 'SG-0412', listed: false,
      shelfCodeRaw: 'A-1', shelfName: '研削A-1', shelfLinkedAt: expect.any(String) });
    expect(mock.target.create).toHaveBeenCalledTimes(1);
    expect(mock.target.update).not.toHaveBeenCalled();
    expect(targets[1].updatedByClientDeviceId).toBe('device-id');
  });

  it.each([true, false])('returns the existing part on the same shelf with listed=%s', async listed => {
    Object.assign(targets[0], { fseiban: 'a123456', fhincd: 'sg-0412', listed, shelfCodeRaw: 'A-1', countedQuantity: 0 });
    mock.shelf.findUnique.mockResolvedValueOnce({ displayLabel: '' });
    const reply = await postShelfTarget();
    expect(reply.statusCode).toBe(200);
    expect(reply.json()).toMatchObject({ id: targetId, listed, countedQuantity: 0, shelfName: 'A-1' });
    expect(mock.target.create).not.toHaveBeenCalled();
  });

  it('prefers an exact match on the same shelf over a listed numeric alias and keeps letter suffixes distinct', async () => {
    Object.assign(targets[0], { fhincd: 'MD005044132', shelfCodeRaw: 'A-1' });
    targets.push(newTarget(secondId, { fhincd: 'MD005044132-002', listed: false, shelfCodeRaw: 'A-1' }));
    const postPart = (fhincd: string) => postTarget({ ...pair, fhincd, shelfCodeRaw: 'A-1' });
    expect((await postPart('MD005044132-002')).json().id).toBe(secondId);
    expect((await postPart('MD005044132-003')).json().id).toBe(targetId);
    mock.scheduleQuery.mockResolvedValue([{ ...scheduleGuide, fhincd: 'MD005044132-SA' }]);
    const distinct = await postPart('MD005044132-SA');
    expect(distinct.statusCode).toBe(201);
    expect(distinct.json().fhincd).toBe('MD005044132-SA');
  });

  it('rechecks for a record created while waiting for the part lock', async () => {
    targets[0].fhincd = 'SG';
    mock.executeRaw.mockResolvedValueOnce(1).mockImplementationOnce(() => { targets[0].shelfCodeRaw = shelf.shelfCodeRaw; });
    const reply = await postShelfTarget();
    expect(reply.statusCode).toBe(200);
    expect(reply.json().id).toBe(targetId);
    expect(mock.executeRaw.mock.calls[0][0].join('')).toContain('pg_advisory_xact_lock_shared');
    const [sql, , keys] = mock.executeRaw.mock.calls[1];
    expect(sql.join('')).toContain('pg_advisory_xact_lock(');
    expect(keys).toEqual([JSON.stringify('A123456\0SG')]);
    expect(mock.target.create).not.toHaveBeenCalled();
  });

  it.each(['zero2w', 'purchase_order'])('creates a shelf target for a placed %s part missing from the schedule', async source => {
    const placements = source === 'zero2w' ? mock.currentPlacements : mock.branchPlacements;
    placements.mockResolvedValue([{
      id: 'placed', manufacturingOrderBarcodeRaw: '4501238876', shelfCodeRaw: shelf.shelfCodeRaw,
      updatedAt: now, ...(source === 'purchase_order' ? { slipKind: source } : {}),
      scheduleSnapshot: { FSEIBAN: ' Z999999 ', FHINCD: 'none-1', FHINMEI: '配膳済の部品', machineName: 'RS-300', quantity: 6 }
    }]);
    const reply = await postTarget({ fseiban: 'Z999999', fhincd: 'NONE-1', shelfCodeRaw: shelf.shelfCodeRaw });
    expect(reply.statusCode).toBe(201);
    expect(reply.json()).toMatchObject({ partName: '配膳済の部品', machineName: 'RS-300', quantity: 6, shelfCodeRaw: shelf.shelfCodeRaw });
    expect(placements).toHaveBeenCalledWith(expect.objectContaining({ where: { shelfCodeRaw: shelf.shelfCodeRaw } }));
  });

  it('links the imported shelf-less numeric alias under the lock without creating a row', async () => {
    targets[0].fhincd = 'SG';
    targets.unshift(newTarget(secondId, { fhincd: 'SG-SA' }));
    const reply = await postShelfTarget();
    expect(reply.statusCode).toBe(200);
    expect(reply.json()).toMatchObject({ id: targetId, fhincd: 'SG', listed: true, quantity: 4,
      shelfCodeRaw: shelf.shelfCodeRaw, shelfLinkedAt: expect.any(String) });
    expect(targets).toHaveLength(2);
    expect(targets[0].shelfCodeRaw).toBeNull();
    expect(mock.target.create).not.toHaveBeenCalled();
    expect(mock.executeRaw.mock.invocationCallOrder[0]).toBeLessThan(mock.target.updateMany.mock.invocationCallOrder[0]);
  });

  it('rejects an unregistered shelf', async () => {
    const reply = await postShelfTarget('missing');
    expect(reply.statusCode).toBe(404);
    expect(reply.json().message).toBe('棚が見つかりません');
  });

  it('rejects an unknown part for a registered shelf', async () => {
    const reply = await postTarget({ fseiban: 'Z999999', fhincd: 'NONE-1', shelfCodeRaw: shelf.shelfCodeRaw });
    expect(reply.statusCode).toBe(404);
    expect(reply.json().message).toBe('生産日程に見つかりません');
  });

  it('rejects a shelf without a part pair', async () => {
    const reply = await postTarget({ shelfCodeRaw: shelf.shelfCodeRaw });
    expect(reply.statusCode).toBe(400);
    expect(mock.shelf.findUnique).not.toHaveBeenCalled();
  });

  it('returns all existing shelf IDs for a matching part before checking the schedule', async () => {
    targets.push(newTarget(secondId, { fseiban: 'a123456', fhincd: 'sg-0412', countedQuantity: 2 }));
    const raw = encodeURIComponent('a123456-sg-0412');
    const reply = await app.inject({ url: partsPath + '/by-slip?raw=' + raw + '&kind=actual', headers: device });
    expect(reply.json()).toEqual({
      part: { ...guide, partName: 'スライドガイド' }, kind: 'actual', targetIds: [targetId, secondId]
    });
    expect(mock.scheduleQuery).not.toHaveBeenCalled();
    expect((await app.inject({ url: targetPath + '/by-slip?raw=' + raw, headers: device })).json()).toEqual({ targetId, kind: 'actual' });
  });

  it('finds both branchless and branch-coded records from a purchase slip', async () => {
    targets[0].fhincd = 'MD005044132';
    targets.push(newTarget(secondId, { fhincd: 'MD005044132-003' }));
    mock.purchaseLookup.mockResolvedValueOnce([{ seiban: 'A123456', purchasePartCodeRaw: 'MD005044132-002' }]);
    const reply = await app.inject({ url: partsPath + '/by-slip?raw=1234567890&kind=actual', headers: device });
    expect(reply.statusCode).toBe(200);
    expect(reply.json()).toMatchObject({ part: { fhincd: 'MD005044132' }, kind: 'actual', targetIds: [targetId, secondId] });
    expect(mock.scheduleQuery).not.toHaveBeenCalled();
  });

  it('only accepts a unique scheduled candidate and rejects unscheduled purchase codes', async () => {
    targets = [];
    const find = (raw: string) => app.inject({ url: partsPath + '/by-slip?raw=' + raw, headers: device });
    mock.scheduleQuery.mockResolvedValueOnce([scheduleGuide]);
    expect((await find('a123456-sg-0412')).json()).toEqual({ part: guide, kind: 'actual', targetIds: [] });
    const wantedPairs = (call: unknown[]) => (call[1] as Prisma.Sql).values.slice(0, 2);
    expect(wantedPairs(mock.scheduleQuery.mock.calls[0])).toEqual([['A123456', 'A123456-SG'], ['SG-0412', '0412']]);
    mock.scheduleQuery.mockResolvedValueOnce([scheduleGuide, { fseiban: 'A123456-SG', fhincd: '0412', partName: '別部品' }]);
    const ambiguous = await find('a123456-sg-0412');
    expect(ambiguous.statusCode).toBe(409);
    expect(ambiguous.json().message).toBe('部品を1つに絞れません');
    mock.purchaseLookup.mockResolvedValueOnce([{ seiban: 'X000001', purchasePartCodeRaw: 'PX-1' }]);
    const missing = await find('1234567890');
    expect(missing.statusCode).toBe(404);
    expect(missing.json().message).toBe('生産日程に見つかりません');
    expect(wantedPairs(mock.scheduleQuery.mock.calls[2])).toEqual([['X000001'], ['PX-1']]);
  });

  it('searches all three schedule fields and returns normalized part codes and machine names', async () => {
    mock.scheduleQuery.mockResolvedValueOnce([scheduleGuide]);
    mock.seibanProgress.mockResolvedValueOnce([{ fseiban: scheduleGuide.fseiban, machineName: 'RS-200' }]);
    const reply = await app.inject({ url: partsPath + '/search?q=' + encodeURIComponent('  _a%  '), headers: device });
    expect(reply.json()).toEqual([guide]);
    const args = mock.scheduleQuery.mock.calls[0];
    const condition = args.at(-4) as Prisma.Sql;
    for (const field of ['FSEIBAN', 'FHINCD', 'FHINMEI']) expect(condition.sql).toContain(field);
    expect(condition.values).toEqual(Array.from({ length: 3 }, () => String.raw`%\_a\%%`));
    expect(args.at(-1)).toBe(30);
  });

  it('lists every schedule part and imported part with machine names and no limit', async () => {
    mock.scheduleQuery.mockResolvedValueOnce([scheduleGuide]);
    mock.machineNames.mockResolvedValueOnce({ machineNames: { [scheduleGuide.fseiban]: 'RS-200' } });
    mock.target.findMany.mockResolvedValueOnce([{ fseiban: 'a123456', fhincd: 'sg-0412', partName: 'スライドガイド', machineName: 'RS-200' },
      { fseiban: 'B1', fhincd: 'ONLY-IMPORTED', partName: null, machineName: null }]);
    const reply = await app.inject({ url: partsPath, headers: device });
    expect(reply.json()).toEqual([guide, { fseiban: 'B1', fhincd: 'ONLY-IMPORTED', partName: null, machineName: null }]);
    expect(mock.scheduleQuery.mock.calls[0].at(-1)).toBeNull();
    expect(mock.seibanProgress).not.toHaveBeenCalled();
  });

  it('stores a slip on a blank record and recalculates both results when linking a part', async () => {
    Object.assign(targets[0], {
      fseiban: null, fhincd: null, partName: null, countedQuantity: 0, transferOrderBarcodeRaw: 'MO-20261105-0412'
    });
    const url = targetPath + '/' + targetId;
    const saved = await app.inject({ method: 'PUT', url: url + '/slip', headers: device,
      payload: { kind: 'actual', raw: 'A123456-OTHER' } });
    expect(saved.json()).toMatchObject({ actualSlipRaw: 'A123456-OTHER', actualSlipMatch: null, slipMatch: null });
    mock.scheduleQuery.mockResolvedValueOnce([scheduleGuide]);
    const linked = await app.inject({ method: 'PUT', url: url + '/part', headers: device, payload: pair });
    expect(linked.json()).toMatchObject({ ...guide, listed: false, countedQuantity: 0, transferSlipMatch: true, actualSlipMatch: false, slipMatch: false });
    const again = await app.inject({ method: 'PUT', url: url + '/part', headers: device, payload: pair });
    expect(again.statusCode).toBe(409);
    expect(again.json().message).toBe('部品か票が更新されました。もう一度お試しください');
  });

  it('accepts an imported part missing from the schedule for create, link and search', async () => {
    const create = await app.inject({ method: 'POST', url: targetPath, headers: device, payload: pair });
    expect(create.statusCode).toBe(201);
    expect(create.json()).toMatchObject({ fseiban: 'A123456', fhincd: 'SG-0412', partName: 'スライドガイド', machineName: 'RS-200' });
    Object.assign(targets[1], { fseiban: null, fhincd: null, partName: null });
    const link = await app.inject({ method: 'PUT', url: targetPath + '/' + targets[1].id + '/part', headers: device, payload: pair });
    expect(link.statusCode).toBe(200);
    expect(link.json()).toMatchObject({ fseiban: 'A123456', fhincd: 'SG-0412', partName: 'スライドガイド' });
    mock.scheduleQuery.mockResolvedValueOnce([scheduleGuide]);
    mock.seibanProgress.mockResolvedValueOnce([{ fseiban: scheduleGuide.fseiban, machineName: 'RS-200' }]);
    mock.target.findMany.mockResolvedValueOnce([{ fseiban: 'a123456', fhincd: 'sg-0412', partName: 'スライドガイド', machineName: 'RS-200' },
      { fseiban: 'B1', fhincd: 'ONLY-IMPORTED', partName: null, machineName: null }]);
    const search = await app.inject({ url: partsPath + '/search?q=a', headers: device });
    expect(search.json()).toEqual([guide, { fseiban: 'B1', fhincd: 'ONLY-IMPORTED', partName: null, machineName: null }]);
    const missing = await app.inject({ method: 'POST', url: targetPath, headers: device, payload: { fseiban: 'Z999999', fhincd: 'NONE-1' } });
    expect(missing.statusCode).toBe(404);
  });

  it('stores zero, a maximum count, and a cleared count separately from the list quantity', async () => {
    const count = (countedQuantity: unknown) => app.inject({
      method: 'PUT', url: targetPath + '/' + targetId + '/count', headers: device, payload: { countedQuantity }
    });
    for (const value of [0, 99999, null]) expect((await count(value)).json()).toMatchObject({ countedQuantity: value, quantity: 4 });
    for (const value of [-1, 100000, 0.5, '1']) expect((await count(value)).statusCode).toBe(400);
  });

  it('links registered shelves and clears a link with null', async () => {
    const url = targetPath + '/' + targetId + '/shelf';
    const set = (shelfCodeRaw: string | null) => app.inject({ method: 'PUT', url, headers: device, payload: { shelfCodeRaw } });
    expect((await set('missing')).statusCode).toBe(404);
    expect((await set(shelf.shelfCodeRaw)).json()).toMatchObject({ shelfCodeRaw: 'A-1', shelfName: '研削A-1', shelfLinkedAt: expect.any(String) });
    expect((await set(null)).json()).toMatchObject({ shelfCodeRaw: null, shelfName: null, shelfLinkedAt: null });
    expect(targets[0].updatedByClientDeviceId).toBe('device-id');
  });

  describe('same part on the same shelf', () => {
    const unassigned = () => newTarget(secondId, {
      fseiban: null, fhincd: null, partName: null, quantity: null, machineName: null, listed: false, shelfCodeRaw: shelf.shelfCodeRaw
    });
    const linkPart = () => app.inject({ method: 'PUT', url: targetPath + '/' + secondId + '/part', headers: device, payload: pair });

    it('merges a blank record of the same shelf when deciding the part', async () => {
      Object.assign(targets[0], { fhincd: 'SG', shelfCodeRaw: shelf.shelfCodeRaw, sortOrder: 7 });
      targets.push(unassigned());
      mock.scheduleQuery.mockResolvedValueOnce([scheduleGuide]);
      const res = await linkPart();
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ id: secondId, fseiban: 'A123456', fhincd: 'SG-0412', partName: 'スライドガイド', listed: true, quantity: 4, shelfCodeRaw: 'A-1' });
      expect(targets.map(target => target.id)).toEqual([secondId]);
      expect(targets[0].sortOrder).toBe(7);
      expect(mock.executeRaw.mock.invocationCallOrder[0]).toBeLessThan(mock.target.deleteMany.mock.invocationCallOrder[0]);
    });

    it('rejects deciding the part when the same shelf already has an entered record', async () => {
      Object.assign(targets[0], { fhincd: 'SG', shelfCodeRaw: shelf.shelfCodeRaw, countedQuantity: 3 });
      targets.push(unassigned());
      mock.scheduleQuery.mockResolvedValueOnce([scheduleGuide]);
      const res = await linkPart();
      expect(res.statusCode).toBe(409);
      expect(res.json().message).toBe('同じ棚にこの部品の記録があります。どちらかを消してください');
      expect(targets).toHaveLength(2);
      expect(targets[1].fseiban).toBeNull();
      expect(mock.target.updateMany).not.toHaveBeenCalled();
    });

    it('merges a blank shelf-less imported record into a record on a shelf', async () => {
      Object.assign(targets[0], { fhincd: 'SG', shelfCodeRaw: null, sortOrder: 7 });
      targets.push(unassigned());
      mock.scheduleQuery.mockResolvedValueOnce([scheduleGuide]);
      const res = await linkPart();
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ id: secondId, listed: true, quantity: 4, shelfCodeRaw: 'A-1' });
      expect(targets.map(target => target.id)).toEqual([secondId]);
      expect(mock.targetRowLock.mock.calls[0][0].join('')).toContain('FOR UPDATE');
    });

    it('rejects deciding the part when the record on the same shelf only has a photo', async () => {
      Object.assign(targets[0], { shelfCodeRaw: shelf.shelfCodeRaw });
      photos.push({ targetId: targets[0].id, slot: 1, contentType: 'image/jpeg', bytes: Buffer.from('x'), byteSize: 1, updatedAt: new Date() });
      targets.push(unassigned());
      mock.scheduleQuery.mockResolvedValueOnce([scheduleGuide]);
      expect((await linkPart()).statusCode).toBe(409);
      expect(targets).toHaveLength(2);
    });

    it('rejects moving a record to a shelf with an entered record of the same part, and merges a blank one', async () => {
      const url = targetPath + '/' + secondId + '/shelf';
      const move = () => app.inject({ method: 'PUT', url, headers: device, payload: { shelfCodeRaw: shelf.shelfCodeRaw } });
      Object.assign(targets[0], { shelfCodeRaw: shelf.shelfCodeRaw, countedQuantity: 3 });
      targets.push(newTarget(secondId, { listed: false, quantity: null, partName: null, machineName: null, shelfCodeRaw: 'B-2' }));
      const rejected = await move();
      expect(rejected.statusCode).toBe(409);
      expect(rejected.json().message).toBe('同じ棚にこの部品の記録があります。どちらかを消してください');
      expect(targets).toHaveLength(2);
      expect(targets[1].shelfCodeRaw).toBe('B-2');

      targets[0].countedQuantity = null;
      const merged = await move();
      expect(merged.statusCode).toBe(200);
      expect(merged.json()).toMatchObject({ id: secondId, shelfCodeRaw: 'A-1', listed: true, quantity: 4, partName: 'スライドガイド' });
      expect(targets.map(target => target.id)).toEqual([secondId]);
    });
  });

  it.each([
    ['transfer', ' MO-20261105-0412 ', true],
    ['transfer', 'MO-unknown', null],
    ['actual', 'a123456-sg-0412', true],
    ['actual', 'A123456-SG-0999', false],
    ['actual', '1234567890', true],
    ['actual', '1234567891', false],
    ['actual', '1234567892', null],
    ['actual', '1234567893', false],
  ] as const)('stores %s raw %s and reports slipMatch=%s', async (kind, raw, slipMatch) => {
    if (raw === '1234567890' || raw === '1234567893') targets[0].fhincd = 'MD005044132';
    if (raw === '1234567893') mock.resolveOrder.mockResolvedValueOnce({ fseiban: 'A123456', fhincd: 'MD005044132-002' });
    if (raw === '1234567890' || raw === '1234567891') {
      mock.purchaseLookup.mockResolvedValueOnce([{ seiban: 'A123456', purchasePartCodeRaw: raw === '1234567891' ? 'SG-SA' : 'MD005044132-002(A)' }]);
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

  it('deletes a blank field record with ifBlank and returns 404 for a missing one', async () => {
    Object.assign(targets[0], { listed: false, shelfCodeRaw: 'A-1' });
    expect((await removeIfBlank()).statusCode).toBe(204);
    expect(targets).toHaveLength(0);
    const reply = await removeIfBlank();
    expect(reply.statusCode).toBe(404);
    expect(reply.json().message).toBe('記録が見つかりません');
  });

  it('keeps a blank imported record and only unlinks its shelf with ifBlank', async () => {
    Object.assign(targets[0], { listed: true, shelfCodeRaw: 'A-1', shelfLinkedAt: now });
    expect((await removeIfBlank()).statusCode).toBe(204);
    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({ id: targetId, listed: true, shelfCodeRaw: null, shelfLinkedAt: null });
  });

  it.each([
    ['an imported record with a count', { listed: true, countedQuantity: 2 }],
    ['a zero count', { countedQuantity: 0 }],
    ['a transfer slip', { transferOrderBarcodeRaw: 'MO-20261105-0412' }],
    ['an actual slip', { actualSlipRaw: 'A123456-SG-0412' }]
  ] as const)('refuses to remove %s with ifBlank', async (_label, fields) => {
    Object.assign(targets[0], { listed: false }, fields);
    const reply = await removeIfBlank();
    expect(reply.statusCode).toBe(409);
    expect(reply.json().message).toBe('入力済みの記録は外せません');
    expect(targets[0].id).toBe(targetId);
  });

  it('refuses to remove a record when a photo is saved before the delete acquires the row lock', async () => {
    targets[0].listed = false;
    mock.targetRowLock.mockImplementationOnce(() => {
      photos.push({ targetId, slot: 1, contentType: 'image/jpeg', bytes: jpeg, byteSize: jpeg.length, updatedAt: now });
    });
    const reply = await removeIfBlank();
    expect(reply.statusCode).toBe(409);
    expect(reply.json().message).toBe('入力済みの記録は外せません');
    expect(mock.targetRowLock.mock.calls[0][0].join('')).toContain('FOR UPDATE');
    expect(targets[0].id).toBe(targetId);
    expect(photos).toHaveLength(1);
  });

  it('deletes an imported record with its photos without ifBlank and returns 404 for a missing one', async () => {
    photos.push({ targetId, slot: 1, contentType: 'image/jpeg', bytes: jpeg, byteSize: jpeg.length, updatedAt: now });
    expect((await app.inject({ method: 'DELETE', url: targetPath + '/' + targetId, headers: device })).statusCode).toBe(204);
    expect((await app.inject({ url: targetPath, headers: device })).json().targets).toEqual([]);
    expect(photos).toHaveLength(0);
    expect((await app.inject({ method: 'DELETE', url: targetPath + '/' + targetId, headers: device })).statusCode).toBe(404);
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

  it('requires a part, shelf, count, all slots and no slip mismatch for completion', async () => {
    const list = async () => (await app.inject({ url: targetPath, headers: device })).json().completed;
    expect(await list()).toBe(0);
    Object.assign(targets[0], { shelfCodeRaw: 'A-1', actualSlipRaw: 'unresolved' });
    for (const slot of [1, 3]) photos.push({ targetId, slot, contentType: 'image/jpeg', bytes: jpeg, byteSize: jpeg.length, updatedAt: now });
    expect(await list()).toBe(0);
    photos.push({ ...photos[0], slot: 2 });
    expect(await list()).toBe(0);
    targets[0].countedQuantity = 0;
    expect(await list()).toBe(1);
    targets[0].fhincd = null;
    expect(await list()).toBe(0);
    targets[0].fhincd = 'SG-0412';
    targets[0].actualSlipMatch = false;
    expect(await list()).toBe(0);
    targets[0].actualSlipRaw = null;
    expect(await list()).toBe(1);
    targets[0].transferOrderBarcodeRaw = 'MO-20261105-0412';
    targets[0].transferSlipMatch = false;
    expect(await list()).toBe(0);
    targets[0].shelfCodeRaw = null;
    expect(await list()).toBe(0);
  });

  it.each(['all', 'todo'] as const)('sends only the %s PDF scope to the configured domain', async scope => {
    targets[0] = newTarget(targetId, { partName: '完了部品 & <確認>', countedQuantity: 0, shelfCodeRaw: 'A-1', transferOrderBarcodeRaw: 'MO-20261105-0412',
      actualSlipRaw: '現品票《確認》', transferSlipMatch: true, actualSlipMatch: true });
    targets.push(newTarget(secondId, { partName: null, fseiban: null, fhincd: null, countedQuantity: 7 }));
    photos = [1, 2, 3].map(slot => ({ targetId, slot, contentType: 'image/jpeg', bytes: jpeg, byteSize: jpeg.length, updatedAt: now }));
    mock.photo.findMany.mockImplementation(({ where }) => photos.filter(photo => where.targetId.in.includes(photo.targetId)));

    vi.setSystemTime(now);
    const result = await app.inject({ method: 'POST', url: mailPath, headers: device, payload: { localPart: 'tanaka.test', scope } });
    expect(result.json()).toEqual({ messageId: 'gmail-message-id' });
    const count = scope === 'all' ? 2 : 1;
    expect(mock.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: 'tanaka.test@example.com',
      subject: '棚卸 部品 ' + count + '件', filename: expect.stringMatching(/^棚卸-.*\.pdf$/), pdf: Buffer.from('%PDF-stocktake') }),
      expect.any(Function));
    const html: string = mock.convert.mock.lastCall?.[0];
    expect(html).toContain('部品 ' + count + '件');
    expect(html).toContain('2026-12-05 10:45 JST');
    expect(html).toContain('<div class="name">部品未定</div>');
    expect(html).toContain('<span>—</span><span>—</span><span>RS-200</span>');
    expect(html).toContain('<small>個数</small>7</div>');
    if (scope === 'all') {
      expect(html).toContain('完了部品 &amp; &lt;確認&gt;');
      expect(html).toContain('MO-20261105-0412 / 現品票《確認》');
      const embeds = [...html.matchAll(/data:image\/jpeg;base64,([^"]+)/g)];
      expect(embeds).toHaveLength(3);
      expect((await sharp(Buffer.from(embeds[0][1], 'base64')).metadata()).width).toBeLessThanOrEqual(640);
    } else {
      expect(html).not.toContain('完了部品 &amp;');
      expect(html).not.toContain('data:image/');
    }
  });

  it('splits more than 60 targets into numbered mails', async () => {
    targets.length = 0;
    for (let index = 0; index < 61; index++) targets.push(newTarget(randomUUID(), { countedQuantity: index }));
    mock.photo.findMany.mockResolvedValue([]);
    vi.setSystemTime(now);
    const result = await app.inject({ method: 'POST', url: mailPath, headers: device, payload: { localPart: 'tanaka.test', scope: 'all' } });
    expect(result.statusCode).toBe(200);
    expect(mock.send.mock.calls.map(call => [call[0].subject, call[0].filename])).toEqual([
      ['棚卸 部品 61件 (1/2)', '棚卸-2026-12-05-1.pdf'], ['棚卸 部品 61件 (2/2)', '棚卸-2026-12-05-2.pdf']]);
    expect(mock.convert.mock.calls[0][0]).toContain('棚卸 部品 61件 (1/2)\u3000');
    expect(mock.convert.mock.calls[0][0].match(/class="item"/g)).toHaveLength(60);
    expect(mock.convert.mock.calls[1][0].match(/class="item"/g)).toHaveLength(1);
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
