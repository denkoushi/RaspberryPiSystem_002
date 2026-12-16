import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { GmailApiClient } from '../../backup/gmail-api-client.js';

const { resolvePacketMock, savePhotoMock } = vi.hoisted(() => ({
  resolvePacketMock: vi.fn(),
  savePhotoMock: vi.fn(),
}));

vi.mock('../item-inventory-gmail-packet-resolver.js', () => ({
  resolveItemInventoryGmailPacket: resolvePacketMock,
  ItemInventoryManifestError: class ItemInventoryManifestError extends Error {},
}));
vi.mock('../../../lib/photo-storage.js', () => ({ PhotoStorage: { savePhoto: savePhotoMock } }));

import { ITEM_INVENTORY_INGEST_RUNNING, ItemInventoryGmailIngestionService } from '../item-inventory-gmail-ingestion.service.js';

const validPacket = {
  manifest: {
    schema_version: 1,
    source: { system: 'sharepoint', list: 'ItemlistRaspi', item_id: 2, modified: '2026-09-16T06:54:14Z' },
    id: 2,
    category: '治具',
    location: '30007_KSJP-55',
    note: 'ppp',
    photos: [{ index: 1, image: '2_photo_1.jpeg' }],
  },
  manifestFilename: '2_manifest.json',
  contentHash: 'a'.repeat(64),
  photos: [{ index: 1, filename: '2_photo_1.jpeg', buffer: Buffer.from('jpeg'), sha256: 'b'.repeat(64) }],
  warnings: [],
};

function createFakeDb(records: Map<string, { dismissedAt?: Date | null; outcome: string; nextRetryAt: Date | null; updatedAt: Date; gmailMessageId?: string; payloadId?: string | null; errorMessage?: string | null; mailCleanupPending?: boolean; mailCleanupCompleted?: boolean }>) {
  const messageStore = new Map(records);
  const payloadCreate = vi.fn().mockResolvedValue({ id: 'payload-1' });
  const db = {
    inventoryImportMessage: {
      findUnique: vi.fn(async ({ where }: { where: { gmailMessageId?: string; id?: string } }) => {
        const key = where.gmailMessageId ?? where.id;
        return key ? messageStore.get(key) ?? null : null;
      }),
      upsert: vi.fn(async ({ where, create, update }: { where: { gmailMessageId: string }; create: any; update: any }) => {
        const value = { ...(messageStore.get(where.gmailMessageId) ?? create), ...update };
        messageStore.set(where.gmailMessageId, value);
        return value;
      }),
      update: vi.fn(async ({ where, data }: { where: { gmailMessageId?: string; id?: string }; data: any }) => {
        const key = where.gmailMessageId ?? where.id!;
        const value = { ...(messageStore.get(key) ?? {}), ...data };
        messageStore.set(key, value);
        return value;
      }),
      findMany: vi.fn().mockResolvedValue([]),
    },
    inventoryImportPayload: {
      findUnique: vi.fn().mockResolvedValue(null),
      create: payloadCreate,
    },
  };
  return { db, payloadCreate, messageStore };
}

function config() {
  return { itemInventoryGmailIngest: { enabled: true, subjectTokens: ['[ItemlistRaspi-photo]'] } } as any;
}

describe('ItemInventoryGmailIngestionService', () => {
  it.each(['RETRYABLE', 'PROCESSING', 'PENDING'])('excludes dismissed %s records even when force retry is requested', async outcome => {
    const { db, messageStore } = createFakeDb(new Map([['dismissed', {
      gmailMessageId: 'dismissed', outcome, dismissedAt: new Date(), nextRetryAt: null, updatedAt: new Date(0),
    }]]));
    const gmail = { searchMessagesAll: vi.fn().mockResolvedValue(['dismissed']), getMessage: vi.fn(), trashMessage: vi.fn() };
    const service = new ItemInventoryGmailIngestionService(vi.fn().mockResolvedValue(gmail), db as never);
    await service.runOnce({ config: config(), allowWait: true });
    expect(gmail.getMessage).not.toHaveBeenCalled();
    expect(db.inventoryImportMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ dismissedAt: null }) }));
    await service.runOnce({ config: config(), allowWait: true, manual: true, messageId: 'dismissed', forceRetry: true });
    await expect(service.retryRecord('dismissed', { config: config(), allowWait: true })).rejects.toMatchObject({ statusCode: 409 });
    expect(db.inventoryImportMessage.upsert).not.toHaveBeenCalled();
    expect(messageStore.get('dismissed')?.dismissedAt).toBeInstanceOf(Date);
    messageStore.get('dismissed')!.dismissedAt = null;
    gmail.getMessage.mockRejectedValue(new Error('restored retry reached Gmail'));
    await service.runOnce({ config: config(), allowWait: true });
    if (outcome !== 'PENDING') expect(gmail.getMessage).toHaveBeenCalledWith('dismissed');
  });

  it('selects older new messages after settled entries instead of starving the batch', async () => {
    const ids = Array.from({ length: 20 }, (_, index) => `settled-${index}`).concat('valid-message');
    const records = new Map(ids.slice(0, 20).map((id) => [id, { outcome: 'DUPLICATE', nextRetryAt: null, updatedAt: new Date() }]));
    const { db, payloadCreate } = createFakeDb(records);
    const jpeg = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'white' } }).jpeg().toBuffer();
    resolvePacketMock.mockResolvedValue({ ...validPacket, photos: [{ ...validPacket.photos[0], buffer: jpeg }] });
    savePhotoMock.mockResolvedValue({ relativePath: '/api/storage/photos/2026/09/photo.jpg' });
    const gmail = {
      searchMessagesAll: vi.fn().mockResolvedValue(ids),
      getMessage: vi.fn().mockResolvedValue({ payload: { headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' }, { name: 'Subject', value: '[ItemlistRaspi-photo] 2' }] } }),
      getAttachment: vi.fn(),
      markAsRead: vi.fn().mockResolvedValue(undefined),
      trashMessage: vi.fn().mockResolvedValue(undefined),
    };
    const service = new ItemInventoryGmailIngestionService(vi.fn().mockResolvedValue(gmail), db as never);

    await expect(service.runOnce({ config: config(), allowWait: true })).resolves.toMatchObject({ scanned: 21, pending: 1 });
    // Verify the new message and all 19 selected cleanup-only messages before acknowledging.
    expect(gmail.getMessage).toHaveBeenCalledTimes(20);
    expect(gmail.getMessage).toHaveBeenCalledWith('valid-message');
    for (const id of ids.slice(0, 19)) expect(gmail.getMessage).toHaveBeenCalledWith(id);
    expect(payloadCreate).toHaveBeenCalledTimes(1);
    expect(gmail.markAsRead).toHaveBeenCalledWith('valid-message');
    expect(gmail.trashMessage).toHaveBeenCalledWith('valid-message');
  });

  it('allows an explicit retry to recover a PROCESSING record', async () => {
    const records = new Map([['processing-message', { gmailMessageId: 'processing-message', outcome: 'PROCESSING', nextRetryAt: null, updatedAt: new Date() }]]);
    const { db, payloadCreate } = createFakeDb(records);
    const jpeg = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'white' } }).jpeg().toBuffer();
    resolvePacketMock.mockResolvedValue({ ...validPacket, photos: [{ ...validPacket.photos[0], buffer: jpeg }] });
    savePhotoMock.mockResolvedValue({ relativePath: '/api/storage/photos/2026/09/photo.jpg' });
    const gmail = {
      searchMessagesAll: vi.fn(),
      getMessage: vi.fn().mockResolvedValue({ payload: { headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' }, { name: 'Subject', value: '[ItemlistRaspi-photo] 2' }] } }),
      getAttachment: vi.fn(),
      markAsRead: vi.fn().mockResolvedValue(undefined),
      trashMessage: vi.fn().mockResolvedValue(undefined),
    };
    const service = new ItemInventoryGmailIngestionService(vi.fn().mockResolvedValue(gmail), db as never);

    await expect(service.retryRecord('processing-message', { config: config(), allowWait: true })).resolves.toMatchObject({ pending: 1 });
    expect(payloadCreate).toHaveBeenCalledTimes(1);
    expect(gmail.trashMessage).toHaveBeenCalledWith('processing-message');
  });

  it.each([
    ['[ItemlistRaspi-photo] 2', 'mishima'],
    ['[ItemlistRaspi-photo-sendai] 2', 'sendai'],
  ])('stores the plant and normalized area but keeps the raw manifest for %s', async (subject, plant) => {
    const records = new Map([['full-width-message', { gmailMessageId: 'full-width-message', outcome: 'PROCESSING', nextRetryAt: null, updatedAt: new Date() }]]);
    const { db, payloadCreate } = createFakeDb(records);
    const jpeg = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'white' } }).jpeg().toBuffer();
    const manifest = { ...validPacket.manifest, location: ' 30041R_2ＭＦ-Ｐ ' };
    resolvePacketMock.mockResolvedValue({ ...validPacket, manifest, photos: [{ ...validPacket.photos[0], buffer: jpeg }] });
    savePhotoMock.mockResolvedValue({ relativePath: '/api/storage/photos/2026/09/photo.jpg' });
    const gmail = {
      searchMessagesAll: vi.fn(),
      getMessage: vi.fn().mockResolvedValue({ payload: { headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' }, { name: 'Subject', value: subject }] } }),
      getAttachment: vi.fn(),
      markAsRead: vi.fn().mockResolvedValue(undefined),
      trashMessage: vi.fn().mockResolvedValue(undefined),
    };
    const service = new ItemInventoryGmailIngestionService(vi.fn().mockResolvedValue(gmail), db as never);

    await service.retryRecord('full-width-message', { config: config(), allowWait: true });

    expect(payloadCreate.mock.calls[0][0].data.plant).toBe(plant);
    expect(db.inventoryImportPayload.findUnique).toHaveBeenCalledWith({ where: { plant_contentHash: { plant, contentHash: validPacket.contentHash } } });
    expect(payloadCreate.mock.calls[0][0].data.area).toBe('30041R_2MF-P');
    expect(payloadCreate.mock.calls[0][0].data.manifest.location).toBe(' 30041R_2ＭＦ-Ｐ ');
  });

  it('retains Sendai on errors before a payload exists', async () => {
    const { db, messageStore } = createFakeDb(new Map());
    const gmail = {
      searchMessagesAll: vi.fn().mockResolvedValue(['sendai']),
      getMessage: vi.fn().mockResolvedValue({ payload: { headers: [
        { name: 'From', value: 'sender@thkintechs.co.jp' },
        { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass' },
        { name: 'Subject', value: '[ItemlistRaspi-photo-sendai]' },
      ] } }),
    };
    resolvePacketMock.mockRejectedValueOnce(new Error('missing'));
    const service = new ItemInventoryGmailIngestionService(vi.fn().mockResolvedValue(gmail), db as never);
    await service.runOnce({ config: config(), allowWait: true });
    expect(messageStore.get('sendai')).toMatchObject({ outcome: 'RETRYABLE', errorMessage: '[仙台] missing' });
  });

  it('keeps a dismissed payload dismissed on same-message and same-content resends', async () => {
    const payload = { id: 'dismissed-payload', status: 'DISMISSED' };
    const { db, payloadCreate } = createFakeDb(new Map([['original', {
      gmailMessageId: 'original', outcome: 'PENDING', payloadId: payload.id, nextRetryAt: null, updatedAt: new Date(), mailCleanupCompleted: true,
    }]]));
    db.inventoryImportPayload.findUnique.mockResolvedValue(payload as never);
    resolvePacketMock.mockResolvedValue(validPacket);
    const gmail = {
      searchMessagesAll: vi.fn().mockResolvedValue(['original', 'resent']),
      getMessage: vi.fn().mockResolvedValue({ payload: { headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' }, { name: 'Subject', value: '[ItemlistRaspi-photo] 2' }] } }),
      getAttachment: vi.fn(),
      markAsRead: vi.fn().mockResolvedValue(undefined),
      trashMessage: vi.fn().mockResolvedValue(undefined),
    };
    const service = new ItemInventoryGmailIngestionService(vi.fn().mockResolvedValue(gmail), db as never);
    await expect(service.runOnce({ config: config(), allowWait: true })).resolves.toMatchObject({ duplicate: 1, pending: 0 });
    expect(gmail.getMessage).toHaveBeenCalledExactlyOnceWith('resent');
    expect(db.inventoryImportPayload.findUnique).toHaveBeenCalledWith({ where: { plant_contentHash: { plant: 'mishima', contentHash: validPacket.contentHash } } });
    expect(payloadCreate).not.toHaveBeenCalled();
    expect(payload.status).toBe('DISMISSED');
    expect(gmail.trashMessage).toHaveBeenCalledWith('resent');
  });

  it('does not trash a message whose manifest cannot be ingested', async () => {
    const { db } = createFakeDb(new Map());
    resolvePacketMock.mockRejectedValueOnce(new Error('manifest is invalid'));
    const gmail = {
      searchMessagesAll: vi.fn().mockResolvedValue(['invalid-message']),
      getMessage: vi.fn().mockResolvedValue({ payload: { headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' }, { name: 'Subject', value: '[ItemlistRaspi-photo] 2' }] } }),
      getAttachment: vi.fn(),
      markAsRead: vi.fn().mockResolvedValue(undefined),
      trashMessage: vi.fn().mockResolvedValue(undefined),
    };
    const service = new ItemInventoryGmailIngestionService(vi.fn().mockResolvedValue(gmail), db as never);

    await expect(service.runOnce({ config: config(), allowWait: true })).resolves.toMatchObject({ retryable: 1 });
    expect(gmail.markAsRead).not.toHaveBeenCalled();
    expect(gmail.trashMessage).not.toHaveBeenCalled();
  });

  it('cleans up an existing successful record without re-importing its payload', async () => {
    const existing = { gmailMessageId: 'old-success', outcome: 'PENDING', payloadId: 'payload-1', errorMessage: null, nextRetryAt: null, updatedAt: new Date() };
    const { db, messageStore } = createFakeDb(new Map([['old-success', existing]]));
    db.inventoryImportMessage.findMany.mockImplementation(async () => {
      const record = messageStore.get('old-success');
      return record?.mailCleanupCompleted ? [] : [record];
    });
    const gmail = {
      searchMessagesAll: vi.fn().mockResolvedValue([]),
      getMessage: vi.fn().mockResolvedValue({ payload: { headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass' }] } }),
      getAttachment: vi.fn(),
      markAsRead: vi.fn().mockResolvedValue(undefined),
      trashMessage: vi.fn().mockResolvedValue(undefined),
    };
    const service = new ItemInventoryGmailIngestionService(vi.fn().mockResolvedValue(gmail), db as never);

    await expect(service.runOnce({ config: config(), allowWait: true })).resolves.toMatchObject({ pending: 1 });
    await expect(service.runOnce({ config: config(), allowWait: true })).resolves.toMatchObject({ scanned: 0, processed: 0, pending: 0, duplicate: 0, skipped: 0 });
    expect(gmail.getMessage).toHaveBeenCalledExactlyOnceWith('old-success');
    expect(gmail.getAttachment).not.toHaveBeenCalled();
    expect(gmail.trashMessage).toHaveBeenCalledTimes(1);
    expect(messageStore.get('old-success')).toMatchObject({ mailCleanupCompleted: true, mailCleanupPending: false });
  });
  it.each([true, false])('completes cleanup when sender verification finds a deleted message (markAsRead: %s)', async (hasMarkAsRead) => {
    const existing = { gmailMessageId: 'gone', outcome: 'PENDING', payloadId: 'payload-1', errorMessage: null, nextRetryAt: null, updatedAt: new Date() };
    const { db, messageStore, payloadCreate } = createFakeDb(new Map([['gone', existing]]));
    db.inventoryImportMessage.findMany.mockImplementation(async () => {
      const record = messageStore.get('gone');
      return record?.mailCleanupCompleted ? [] : [record];
    });
    const client = new GmailApiClient({ setCredentials: vi.fn() } as never, {
      gate: { execute: vi.fn().mockRejectedValue(Object.assign(new Error('Not Found'), { response: { status: 404 } })) } as never,
    });
    const gmail = {
      searchMessagesAll: vi.fn().mockResolvedValue([]),
      getMessage: vi.fn((id: string) => client.getMessage(id)),
      markAsRead: hasMarkAsRead ? vi.fn() : undefined,
      trashMessage: vi.fn(),
    };
    const service = new ItemInventoryGmailIngestionService(vi.fn().mockResolvedValue(gmail), db as never);

    await expect(service.runOnce({ config: config(), allowWait: true })).resolves.toMatchObject({ pending: 1 });
    expect(messageStore.get('gone')).toMatchObject({ mailCleanupCompleted: true, mailCleanupPending: false, nextRetryAt: null, errorMessage: null });
    await expect(service.runOnce({ config: config(), allowWait: true })).resolves.toMatchObject({ scanned: 0, pending: 0 });
    // The batch filter and acknowledgement each check the missing message; the next run does neither.
    expect(gmail.getMessage).toHaveBeenCalledTimes(2);
    expect(gmail.getMessage).toHaveBeenNthCalledWith(1, 'gone');
    expect(gmail.getMessage).toHaveBeenNthCalledWith(2, 'gone');
    expect(gmail.trashMessage).not.toHaveBeenCalled();
    if (gmail.markAsRead) expect(gmail.markAsRead).not.toHaveBeenCalled();
    expect(payloadCreate).not.toHaveBeenCalled();
  });

  it('answers a retry pressed during the scheduled run with a 409 business error and leaves the record untouched', async () => {
    const record = { id: 'record-1', gmailMessageId: 'retry-message', outcome: 'RETRYABLE', errorMessage: 'Referenced image is missing', nextRetryAt: new Date('2026-10-19T03:00:00Z'), updatedAt: new Date() };
    const { db, messageStore } = createFakeDb(new Map([['record-1', record]]));
    let releaseScheduled!: () => void;
    const gmail = {
      searchMessagesAll: vi.fn().mockImplementationOnce(() => new Promise<string[]>((resolve) => { releaseScheduled = () => resolve([]); })).mockResolvedValue([]),
      getMessage: vi.fn().mockResolvedValue({ payload: { headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass' }] } }),
      getAttachment: vi.fn(),
      trashMessage: vi.fn(),
    };
    const service = new ItemInventoryGmailIngestionService(vi.fn().mockResolvedValue(gmail), db as never);

    const scheduled = service.runOnce({ config: config(), allowWait: false });
    await vi.waitFor(() => expect(gmail.searchMessagesAll).toHaveBeenCalled());
    const busy = { statusCode: 409, code: ITEM_INVENTORY_INGEST_RUNNING, message: 'いま取込中です。少し待ってからもう一度押してください' };
    await expect(service.retryRecord('record-1', { config: config(), allowWait: true })).rejects.toMatchObject(busy);
    await expect(service.runOnce({ config: config(), allowWait: true, manual: true })).rejects.toMatchObject(busy);
    expect(db.inventoryImportMessage.update).not.toHaveBeenCalled();
    expect(messageStore.get('record-1')?.nextRetryAt).toEqual(record.nextRetryAt);

    releaseScheduled();
    await expect(scheduled).resolves.toMatchObject({ scanned: 0 });
    await expect(service.runOnce({ config: config(), allowWait: false })).resolves.toBeDefined();
  });

  it('answers a retry for a missing record with 404', async () => {
    const { db } = createFakeDb(new Map());
    const service = new ItemInventoryGmailIngestionService(vi.fn(), db as never);
    await expect(service.retryRecord('missing', { config: config(), allowWait: true })).rejects.toMatchObject({ statusCode: 404 });
  });
});
