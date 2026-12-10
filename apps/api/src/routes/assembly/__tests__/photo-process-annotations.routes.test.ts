import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { registerErrorHandler } from '../../../plugins/error-handler.js';
import { registerPhotoProcessAnnotationRoutes } from '../photo-process-annotations.js';

const base = '/assembly/photo-process-annotations';
const assetId = '11111111-1111-4111-8111-111111111111';
const photo = {
  partNumber: 'TEST-1', shootingTarget: '研削', rowId: assetId, publishedVersionId: assetId, step: 1, assetId, sha256: 'a'.repeat(64),
};
const payload = {
  photo, badgeId: 'b3', values: [{ fieldId: 'b3-f2', definitionVersion: 1, value: '0.3', source: 'DRAWING' }],
  text: '研削する。', elapsedSeconds: 7,
};

describe('photo process annotation routes', () => {
  let app: ReturnType<typeof Fastify>;
  const findDevice = () => vi.spyOn(prisma.clientDevice, 'findUnique')
    .mockResolvedValue({ id: 'registered-terminal' } as never);

  const annotations = {
    listParts: vi.fn().mockResolvedValue({
      parts: [{ partNumber: photo.partNumber, partName: '試験部品', machineNames: ['試験機'] }],
    }),
    readDraft: vi.fn().mockResolvedValue({ partNumber: photo.partNumber, photos: [photo] }),
    readImage: vi.fn().mockResolvedValue({ mimeType: 'image/png', bytes: Buffer.from('png bytes') }),
    confirm: vi.fn().mockResolvedValue({ id: 41 }),
  };
  const badges = {
    list: vi.fn().mockResolvedValue([{ id: 'b3', fields: [] }]),
    add: vi.fn().mockResolvedValue({ id: assetId }),
    change: vi.fn().mockResolvedValue([]),
  };
  const suggestions = { generateForPart: vi.fn().mockResolvedValue(undefined) };
  const procedures = { createDraftDocument: vi.fn().mockResolvedValue({ documentId: assetId }) };

  beforeEach(() => {
    vi.clearAllMocks();
    app = Fastify();
    registerErrorHandler(app);
    registerPhotoProcessAnnotationRoutes(app, {
      annotations, badges, suggestions, procedures,
      allowView: async (request) => {
        if (!request.headers['x-client-key']) throw new ApiError(401, 'クライアントキーが必要です');
      },
      allowWriteKiosk: async (request) => {
        if (!request.headers['x-client-key']) throw new ApiError(401, 'クライアントキーが必要です');
      },
    });
  });

  it('creates a procedure draft with kiosk write permission and a server-resolved actor', async () => {
    const device = findDevice().mockResolvedValueOnce(null);
    const request = { method: 'POST' as const, url: `${base}/parts/TEST-1/procedure-draft` };
    expect((await app.inject(request)).statusCode).toBe(401);
    expect((await app.inject({ ...request, headers })).statusCode).toBe(401);
    expect(procedures.createDraftDocument).not.toHaveBeenCalled();

    device.mockResolvedValueOnce({ id: 'registered-terminal', name: '試験端末' } as never);
    const response = await app.inject({ ...request, headers });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ documentId: assetId });
    expect(procedures.createDraftDocument).toHaveBeenCalledExactlyOnceWith('TEST-1', {
      holderKey: 'client:registered-terminal', holderLabel: '試験端末',
    });
  });

  it('hands the normalized part to the service without waiting and needs kiosk write permission', async () => {
    suggestions.generateForPart.mockReturnValueOnce(new Promise<void>(() => undefined));
    const request = { method: 'POST' as const, url: `${base}/parts/test-1/suggestions` };
    expect((await app.inject(request)).statusCode).toBe(401);
    expect(suggestions.generateForPart).not.toHaveBeenCalled();
    expect((await app.inject({ ...request, headers })).statusCode).toBe(202);
    expect(suggestions.generateForPart).toHaveBeenCalledExactlyOnceWith('TEST-1');
  });

  it('starts suggestions only behind the kiosk write guard, not the view guard', async () => {
    const viewOnly = Fastify();
    registerErrorHandler(viewOnly);
    registerPhotoProcessAnnotationRoutes(viewOnly, {
      annotations, badges, suggestions,
      allowView: async () => undefined,
      allowWriteKiosk: async () => { throw new ApiError(403, '書き込みできない端末です'); },
    });
    const response = await viewOnly.inject({ method: 'POST', url: `${base}/parts/TEST-1/suggestions`, headers });
    expect(response.statusCode).toBe(403);
    expect(suggestions.generateForPart).not.toHaveBeenCalled();
    await viewOnly.close();
  });

  it('records a shown unbadged suggestion without allowing an unbadged confirmation', async () => {
    findDevice();
    const aiSuggestion = {
      badgeId: null, values: [], text: '', generator: { model: 'test-model', promptVersion: '1' },
    };
    const request = { method: 'POST' as const, url: `${base}/confirmations`, headers };
    expect((await app.inject({ ...request, payload: { ...payload, badgeId: null, aiSuggestion } })).statusCode).toBe(400);
    expect((await app.inject({ ...request, payload: { ...payload, aiSuggestion } })).statusCode).toBe(201);
    expect(annotations.confirm).toHaveBeenCalledExactlyOnceWith({ ...payload, aiSuggestion }, 'registered-terminal');
  });

  afterEach(async () => { await app.close(); vi.restoreAllMocks(); });
  const headers = { 'x-client-key': 'test-kiosk-key' };

  it('lists parts with names, reads the draft, and serves the photo with its MIME type', async () => {
    expect((await app.inject(`${base}/parts`)).statusCode).toBe(401);
    expect((await app.inject({ url: `${base}/parts`, headers })).json()).toEqual({
      parts: [{ partNumber: 'TEST-1', partName: '試験部品', machineNames: ['試験機'] }],
    });
    expect(annotations.listParts).toHaveBeenCalledExactlyOnceWith();
    expect((await app.inject({ url: `${base}/draft?partNumber=TEST-1`, headers })).json().photos).toHaveLength(1);
    const image = await app.inject({ url: `${base}/photos/${assetId}`, headers });
    expect(image.headers['content-type']).toBe('image/png');
    expect(image.headers['x-content-type-options']).toBe('nosniff');
    expect(image.body).toBe('png bytes');
  });

  it('requires a valid registered device and records the server-resolved ID without a JWT role', async () => {
    const device = findDevice().mockResolvedValueOnce(null);
    const request = { method: 'POST' as const, url: `${base}/confirmations`, payload };
    expect((await app.inject(request)).statusCode).toBe(401);
    expect((await app.inject({ ...request, headers })).statusCode).toBe(401);
    const saved = await app.inject({ ...request, headers });
    expect(saved.statusCode).toBe(201);
    expect(device).toHaveBeenCalledWith({ where: { apiKey: 'test-kiosk-key' } });
    expect(annotations.confirm).toHaveBeenCalledExactlyOnceWith(payload, 'registered-terminal');
  });

  it('rejects a supplied device ID and invalid value source before reaching the service', async () => {
    findDevice();
    const request = { method: 'POST' as const, url: `${base}/confirmations`, headers };
    expect((await app.inject({ ...request, payload: { ...payload, clientDeviceId: 'forged' } })).statusCode).toBe(400);
    expect((await app.inject({ ...request, payload: { ...payload, values: [{ ...payload.values[0], source: 'OTHER' }] } })).statusCode).toBe(400);
    expect(annotations.confirm).not.toHaveBeenCalled();
  });

  it('uses the existing read and write guards for the badge list and editor', async () => {
    const path = `${base}/badges`;
    const add = { method: 'POST' as const, url: path, payload: { name: '仕上げ', color: '#90be6d' } };
    expect((await app.inject(add)).statusCode).toBe(401);
    expect((await app.inject({ ...add, headers })).statusCode).toBe(201);
    expect((await app.inject({ url: path, headers })).json()).toEqual([{ id: 'b3', fields: [] }]);
    const patch = { enabled: false, move: 'down', name: '粗研削', color: '#fb8500' };
    expect((await app.inject({ method: 'PATCH', url: `${path}/b3`, headers, payload: patch })).statusCode).toBe(200);
    expect(badges.change).toHaveBeenCalledExactlyOnceWith('b3', patch);
  });
});
