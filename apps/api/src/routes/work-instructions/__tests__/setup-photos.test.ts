import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Fastify from 'fastify';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import { registerErrorHandler } from '../../../plugins/error-handler.js';
import { FileStorageIntegrityCatalog } from '../../../services/file-storage/file-storage-integrity-catalog.js';
import { LocalDurableFileStore } from '../../../services/file-storage/local-durable-file-store.js';
import { PrismaWorkInstructionRepository } from '../../../services/work-instructions/repositories/prisma-work-instruction.repository.js';
import { WorkInstructionFileStoreAdapter } from '../../../services/work-instructions/work-instruction-file-store.adapter.js';
import { WorkInstructionReadService } from '../../../services/work-instructions/work-instruction-read.service.js';
import { registerWorkInstructionRoutes } from '../index.js';

const id = randomUUID();
const storageKey = 'work-instruction-assets/' + id;
const assetPath = '/work-instructions/assets/' + id;
const search = '/work-instructions/setup-photos';
const manifest = search + '/manifest';
const headers = { 'x-client-key': 'test-terminal' };
const metadata = {
  id: 'row', partNumber: null, partsName: 'ベース_1', machine: 'M1', target: '研削',
  shootingTarget: null, process: '仕上', section: '機械課2係', date: '2026/12/08'
};
const publication = {
  row: { id: metadata.id, sourceItemId: 1n, partNumber: '未公開' },
  latestVersionId: 'pending', publishedVersionId: 'public',
  publishedVersion: {
    id: 'public', partNumber: null, shootingTarget: null,
    steps: [{ step: 1n, text: '基準面', imageAsset: { id, status: 'ACTIVE', mimeType: 'image/jpeg' } }]
  },
  publishedRevision: null
};

function build(store?: LocalDurableFileStore) {
  const query = vi.fn().mockResolvedValue([]);
  const publications = vi.fn().mockResolvedValue([publication]);
  const legacy = vi.fn().mockResolvedValue([]);
  const tx = {
    $queryRaw: query,
    workInstructionSourcePublication: { findMany: publications },
    workInstructionRow: { findMany: legacy }
  };
  const asset = vi.fn().mockResolvedValue({ id, storageKey, status: 'ACTIVE', mimeType: 'image/jpeg' });
  const device = vi.spyOn(prisma.clientDevice, 'findUnique').mockResolvedValue({ id: 'registered' } as never);
  const repository = new PrismaWorkInstructionRepository({
    db: {
      $transaction: (read: (client: typeof tx) => unknown) => read(tx),
      workInstructionAsset: { findFirst: asset }
    } as never
  });
  const read = new WorkInstructionReadService(repository, new WorkInstructionFileStoreAdapter(store));
  const app = Fastify();
  registerErrorHandler(app);
  registerWorkInstructionRoutes(app, { services: { read, ingestion: { startJob: vi.fn(), getJob: vi.fn() } } });
  return { app, query, publications, legacy, asset, device, get: (url: string) => app.inject({ method: 'GET', url, headers }) };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('setup photo routes', () => {
  it('returns ordered full rows for a changed manifest without a page limit', async () => {
    const { app, get, query, legacy } = build();
    const old = { ...metadata, id: 'old' };
    query.mockResolvedValueOnce([{ version: 'new' }]).mockResolvedValueOnce([metadata, old]);
    legacy.mockResolvedValue([{ id: 'old', sourceItemId: 2n, steps: [] }]);
    try {
      const response = await get(manifest + '?version=previous');
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        version: 'new',
        rows: [
          { ...metadata, photos: [{ assetId: id, memo: '基準面', overlays: [], overlayAssets: {} }] },
          { ...old, photos: [] }
        ]
      });
      const sql = query.mock.calls[1][0].sql;
      expect(sql).toContain('ORDER BY date DESC, "sourceModified" DESC, id DESC');
      expect(sql).not.toMatch(/LIMIT|OFFSET/);
    } finally { await app.close(); }
  });

  it('checks only publication, image and legacy stamps for an unchanged snapshot', async () => {
    const { app, get, query, publications, legacy } = build();
    query.mockResolvedValueOnce([{ version: 'same' }]);
    try {
      const response = await get(manifest + '?version=same');
      expect(response.statusCode).toBe(304);
      expect(response.body).toBe('');
      expect(query).toHaveBeenCalledOnce();
      const sql = query.mock.calls[0][0].sql;
      expect(sql).toContain('"publishedVersionId"');
      expect(sql).toContain('"publishedRevisionId"');
      expect(sql).toContain('"imageAssetId"');
      expect(sql).toContain('"WorkInstructionEditAsset"');
      expect(sql).toContain('"WorkInstructionStep"');
      expect(sql).not.toMatch(/rawManifest|latestVersionId|regexp_match/);
      expect(publications).not.toHaveBeenCalled();
      expect(legacy).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('publishes an empty snapshot after the last row disappears', async () => {
    const { app, get, query } = build();
    query.mockResolvedValueOnce([{ version: 'empty' }]);
    try {
      expect((await get(manifest)).json()).toEqual({ version: 'empty', rows: [] });
    } finally { await app.close(); }
  });

  it('pages by row in descending date order and searches part, name and machine without requiring a part number', async () => {
    const { app, get, query, publications, legacy } = build();
    const row = { ...metadata, photos: [{ assetId: id, memo: '基準面', overlays: [], overlayAssets: {} }] };
    query.mockResolvedValue([metadata, { ...metadata, id: 'next' }]);
    try {
      const response = await get(search + '?' + new URLSearchParams({ q: 'ベース_1', target: '研削', limit: '1', offset: '5' }));
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ rows: [row], limit: 1, offset: 5, hasMore: true });
      const { sql, values } = query.mock.calls[0][0];
      expect(sql).toContain('"partNumber" ILIKE');
      expect(sql).toContain('normalize("partsName", NFKC) ILIKE');
      expect(sql).toContain('normalize(machine, NFKC) ILIKE');
      expect(sql).not.toContain('"partNumber" IS NOT NULL');
      expect(sql).toContain('ORDER BY date DESC, "sourceModified" DESC, id DESC');
      expect(sql).toContain('v."partNumber", v."shootingTarget", v."sourceModified", v."rawManifest"');
      expect(sql).toContain('JOIN "WorkInstructionSourceVersion" v ON v.id = p."publishedVersionId"');
      expect(sql).not.toContain('latestVersionId');
      expect(sql).toContain('WHERE NOT EXISTS (SELECT 1 FROM "WorkInstructionSourcePublication" p WHERE p."rowId" = r.id)');
      expect(publications).toHaveBeenCalledWith(expect.objectContaining({ where: { rowId: { in: ['row'] } } }));
      expect(publications.mock.calls[0][0].include).toMatchObject({
        publishedVersion: { include: { steps: { orderBy: { step: 'asc' }, include: { imageAsset: true } } } },
        publishedRevision: { include: { overlays: { include: { editAsset: true } }, memoOverrides: expect.anything() } }
      });
      expect(legacy).not.toHaveBeenCalled();
      expect(values).toEqual(['研削', ...Array(3).fill('%ベース\\_1%'), 2, 5]);
    } finally { await app.close(); }
  });

  it('prioritizes shooting target, falls back to 機械課1係 / 機械課2係 and leaves other sections unclassified', async () => {
    const { app, get, query } = build();
    try {
      await get(search);
      await get(search + '?target=切削');
      const [all, filtered] = query.mock.calls.map(([statement]) => statement.sql.replace(/\s+/g, ' '));
      expect(all).toContain('trim("rawManifest"->>\'section\') AS section');
      expect(all).toContain(`COALESCE(substring("shootingTarget" FROM '(研削|切削)'), CASE section WHEN '機械課1係' THEN '切削' WHEN '機械課2係' THEN '研削' END) AS target`);
      expect(all).toContain('FROM classified WHERE TRUE ORDER BY');
      expect(filtered).toContain('FROM classified WHERE TRUE AND target = ?');
    } finally { await app.close(); }
  });

  it('combines public revisions and legacy photos in page order, preserving empty memo overrides', async () => {
    const { app, get, query, publications, legacy } = build();
    const legacyRow = { ...metadata, id: 'old', section: '組立課', shootingTarget: 'BEARING', target: null };
    query.mockResolvedValue([legacyRow, metadata]);
    legacy.mockResolvedValue([{ id: 'old', sourceItemId: 2n, steps: [
      { step: 1n, text: '旧行', asset: { id: 'old-image', status: 'ACTIVE', mimeType: 'image/jpeg' } }
    ] }]);
    const migrated = { sourceStep: 1n, migratedFromStep: 1n, migrationState: 'MIGRATED' };
    const image = { ...migrated, id: 'mark', kind: 'IMAGE', editAssetId: 'stamp',
      editAsset: { id: 'stamp', status: 'ACTIVE', storageKey: 'private', mimeType: 'image/png', sizeBytes: 10, sha256: 'hash' },
      xRatio: 0, yRatio: 0, widthRatio: 0.5, heightRatio: 0.5, zIndex: 1, opacity: 1 };
    publications.mockResolvedValue([{
      ...publication,
      publishedVersion: { ...publication.publishedVersion, steps: [
        ...publication.publishedVersion.steps,
        { step: 2n, text: '削除したメモ', imageAsset: { id: 'second', status: 'ACTIVE' } },
        { step: 3n, text: '元メモ', imageAsset: { id: 'third', status: 'ACTIVE' } },
        { step: 4n, text: '削除待ち', imageAsset: { id: 'deleted', status: 'DELETE_PENDING' } }
      ] },
      publishedRevision: {
        overlays: [image, { ...image, id: 'skip', migrationState: 'SKIPPED' }],
        memoOverrides: [
          { ...migrated, text: '修正済み' }, { ...migrated, sourceStep: 2n, text: '' },
          { ...migrated, sourceStep: 3n, text: '要確認', migrationState: 'NEEDS_REVIEW' }
        ]
      }
    }]);
    try {
      const { rows } = (await get(search)).json();
      expect(legacy).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: { in: ['old'] }, publication: { is: null } }
      }));
      expect(rows[0]).toEqual({ ...legacyRow, photos: [{ assetId: 'old-image', memo: '旧行', overlays: [], overlayAssets: {} }] });
      expect(rows[1]).toMatchObject({ ...metadata, photos: [
        { assetId: id, memo: '修正済み', overlays: [{ id: 'mark', kind: 'IMAGE', assetId: 'stamp' }] },
        { assetId: 'second', memo: '', overlays: [] },
        { assetId: 'third', memo: '元メモ', overlays: [] }
      ] });
      expect(rows[1].photos[0].overlayAssets.stamp).toEqual({
        assetId: 'stamp', url: '/api/work-instructions/edit-assets/stamp', mimeType: 'image/png', sizeBytes: 10, sha256: 'hash'
      });
    } finally { await app.close(); }
  });

  it('looks up sibling rows by exact normalized part number across targets', async () => {
    const { app, get, query } = build();
    try {
      const response = await get(search + '?partNumber=kt9');
      expect(response.json()).toEqual({ rows: [], limit: 50, offset: 0, hasMore: false });
      expect(query.mock.calls[0][0].sql).toContain('"partNumber" = ?');
      expect(query.mock.calls[0][0].values).toEqual(['KT9', 51, 0]);
    } finally { await app.close(); }
  });

  it('uses canRead for all endpoints and rejects an unregistered device before reading', async () => {
    const { app, device, get, query, asset } = build();
    device.mockResolvedValue(null);
    try {
      expect((await get(search)).statusCode).toBe(401);
      expect((await get(manifest)).statusCode).toBe(401);
      expect((await get(assetPath + '/thumbnail?width=320')).statusCode).toBe(401);
      expect(query).not.toHaveBeenCalled();
      expect(asset).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('rejects invalid filters, page sizes and thumbnail widths', async () => {
    const { app, get, query, asset } = build();
    try {
      for (const url of [manifest + '?version=' + 'v'.repeat(129), search + '?target=other', search + '?limit=101', search + '?offset=-1', assetPath + '/thumbnail?width=8192']) {
        expect((await get(url)).statusCode).toBe(400);
      }
      expect(query).not.toHaveBeenCalled();
      expect(asset).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('stores the two rotated sizes once on disk, preserves originals and checks ACTIVE before cache hits', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'setup-photos-'));
    const store = new LocalDurableFileStore(root, new FileStorageIntegrityCatalog(root), {
      minimumFreeBytes: 1, capacityReader: async () => ({ availableBytes: 10_000_000, totalBytes: 10_000_000 })
    });
    const { app, get, asset, query } = build(store);
    try {
      const bytes = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: 'blue' } })
        .withMetadata({ orientation: 6 }).jpeg().toBuffer();
      await store.write({ key: storageKey, data: bytes, mode: 'create', integrity: true });
      const writes = vi.spyOn(store, 'write');
      query.mockResolvedValue([metadata]);
      const photo = (await get(search)).json().rows[0].photos[0];
      const url = '/work-instructions/assets/' + photo.assetId + '/thumbnail?width=';
      const [small, same] = await Promise.all([get(url + 320), get(url + 320)]);
      expect(asset).toHaveBeenCalledWith({ where: { id, status: 'ACTIVE' } });
      expect(small.statusCode).toBe(200);
      expect(small.headers['content-type']).toBe('image/jpeg');
      expect(small.headers['cache-control']).toBe('private, max-age=3600');
      expect(await sharp(small.rawPayload).metadata()).toMatchObject({ width: 320, height: 427 });
      expect(same.rawPayload.equals(small.rawPayload)).toBe(true);
      const large = await get(url + 1080);
      expect(await sharp(large.rawPayload).metadata()).toMatchObject({ width: 1080, height: 1440 });
      expect((await get(assetPath)).rawPayload.equals(bytes)).toBe(true);
      expect((await fs.readFile(path.join(root, 'work-instruction-thumbnails', id, '320.jpg'))).equals(small.rawPayload)).toBe(true);
      const reads = vi.spyOn(store, 'read');
      expect((await get(url + 320)).rawPayload.equals(small.rawPayload)).toBe(true);
      expect(reads).toHaveBeenCalledTimes(1);
      expect(writes).toHaveBeenCalledTimes(2);
      asset.mockResolvedValue(null);
      expect((await get(url + 320)).statusCode).toBe(404);
      expect(reads).toHaveBeenCalledTimes(1);
      await new WorkInstructionFileStoreAdapter(store).delete({ storageKey });
      await expect(fs.stat(path.join(root, 'work-instruction-thumbnails', id))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await app.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
