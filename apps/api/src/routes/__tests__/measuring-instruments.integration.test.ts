import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';

import { buildServer } from '../../app.js';
import { prisma } from '../../lib/prisma.js';
import { MeasuringInstrumentLoanEventService } from '../../services/measuring-instruments/measuring-instrument-loan-event.service.js';
import {
  createAuthHeader,
  createTestClientDevice,
  createTestEmployee,
  createTestMeasuringInstrumentWithTag,
  createTestUser
} from './helpers.js';

process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/borrow_return';
process.env.JWT_ACCESS_SECRET ??= 'test-access-secret-1234567890';
process.env.JWT_REFRESH_SECRET ??= 'test-refresh-secret-1234567890';

const MIN_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function buildMultipartImageField(
  fieldName: string,
  filename: string,
  buf: Buffer,
  mime: string
): { body: Buffer; contentType: string } {
  const boundary = `----testMiGenreImg${Date.now()}`;
  const crlf = '\r\n';
  const parts: Buffer[] = [];
  const push = (s: string) => parts.push(Buffer.from(s, 'utf8'));
  push(`--${boundary}${crlf}`);
  push(
    `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"${crlf}Content-Type: ${mime}${crlf}${crlf}`
  );
  parts.push(buf);
  push(`${crlf}--${boundary}--${crlf}`);
  return {
    body: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`
  };
}

describe('measuring instrument genres integration', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  let adminToken: string;
  // 点検記録は従業員の削除を止めるので、作った記録はここで消す
  const recordEmployeeIds: string[] = [];

  beforeAll(async () => {
    app = await buildServer();
  });

  beforeEach(async () => {
    const admin = await createTestUser('ADMIN');
    adminToken = admin.token;
  });

  afterAll(async () => {
    await prisma.inspectionRecord.deleteMany({ where: { employeeId: { in: recordEmployeeIds } } });
    await app.close();
  });

  it('returns genre-backed inspection profile for an instrument', async () => {
    const genreResponse = await app.inject({
      method: 'POST',
      url: '/api/measuring-instrument-genres',
      headers: {
        ...createAuthHeader(adminToken),
        'Content-Type': 'application/json'
      },
      payload: {
        name: `ノギス-${randomUUID()}`
      }
    });
    expect(genreResponse.statusCode).toBe(200);
    const genre = genreResponse.json().genre as { id: string; name: string };

    const instrumentResponse = await app.inject({
      method: 'POST',
      url: '/api/measuring-instruments',
      headers: {
        ...createAuthHeader(adminToken),
        'Content-Type': 'application/json'
      },
      payload: {
        name: 'テスト計測機器',
        managementNumber: `MI-${Date.now()}`,
        genreId: genre.id
      }
    });
    expect(instrumentResponse.statusCode).toBe(200);
    const instrument = instrumentResponse.json().instrument as { id: string };

    const itemResponse = await app.inject({
      method: 'POST',
      url: `/api/measuring-instrument-genres/${genre.id}/inspection-items`,
      headers: {
        ...createAuthHeader(adminToken),
        'Content-Type': 'application/json'
      },
      payload: {
        name: '外観点検',
        content: '外観を確認',
        criteria: '異常なし',
        method: '目視',
        order: 1
      }
    });
    expect(itemResponse.statusCode).toBe(200);

    const profileResponse = await app.inject({
      method: 'GET',
      url: `/api/measuring-instruments/${instrument.id}/inspection-profile`,
      headers: createAuthHeader(adminToken)
    });

    expect(profileResponse.statusCode).toBe(200);
    const body = profileResponse.json() as {
      genre: { id: string; name: string } | null;
      inspectionItems: Array<{ name: string; genreId: string }>;
    };
    expect(body.genre?.id).toBe(genre.id);
    expect(body.genre?.name).toBe(genre.name);
    expect(body.inspectionItems).toHaveLength(1);
    expect(body.inspectionItems[0]).toMatchObject({
      name: '外観点検',
      genreId: genre.id
    });
  });

  it('rejects inspection record creation when item genre does not match instrument genre', async () => {
    const genreA = await prisma.measuringInstrumentGenre.create({
      data: { name: `ジャンルA-${randomUUID()}` }
    });
    const genreB = await prisma.measuringInstrumentGenre.create({
      data: { name: `ジャンルB-${randomUUID()}` }
    });
    const instrument = await prisma.measuringInstrument.create({
      data: {
        name: `整合チェック機器-${randomUUID()}`,
        managementNumber: `MI-CHECK-${Date.now()}`,
        genreId: genreA.id
      }
    });
    const inspectionItem = await prisma.inspectionItem.create({
      data: {
        genreId: genreB.id,
        name: `別ジャンル項目-${randomUUID()}`,
        content: '別ジャンル',
        criteria: '一致',
        method: '確認',
        order: 1
      }
    });
    const employee = await createTestEmployee();

    const response = await app.inject({
      method: 'POST',
      url: `/api/measuring-instruments/${instrument.id}/inspection-records`,
      headers: {
        ...createAuthHeader(adminToken),
        'Content-Type': 'application/json'
      },
      payload: {
        employeeId: employee.id,
        inspectionItemId: inspectionItem.id,
        result: 'PASS',
        inspectedAt: new Date().toISOString()
      }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().message).toContain('整合');
  });

  it('allows inspection record creation with x-client-key (without JWT)', async () => {
    const client = await createTestClientDevice();
    const genre = await prisma.measuringInstrumentGenre.create({
      data: { name: `ジャンル-${randomUUID()}` }
    });
    const instrument = await prisma.measuringInstrument.create({
      data: {
        name: `キオスク計測機器-${randomUUID()}`,
        managementNumber: `MI-KIOSK-${Date.now()}`,
        genreId: genre.id
      }
    });
    const inspectionItem = await prisma.inspectionItem.create({
      data: {
        genreId: genre.id,
        name: `点検項目-${randomUUID()}`,
        content: '点検',
        criteria: 'OK',
        method: '目視',
        order: 1
      }
    });
    const employee = await createTestEmployee();
    recordEmployeeIds.push(employee.id);

    const response = await app.inject({
      method: 'POST',
      url: `/api/measuring-instruments/${instrument.id}/inspection-records`,
      headers: {
        'x-client-key': client.apiKey,
        'Content-Type': 'application/json'
      },
      payload: {
        employeeId: employee.id,
        inspectionItemId: inspectionItem.id,
        result: 'PASS',
        inspectedAt: new Date().toISOString()
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().inspectionRecord).toMatchObject({
      measuringInstrumentId: instrument.id,
      inspectionItemId: inspectionItem.id,
      employeeId: employee.id,
      result: 'PASS'
    });
  });

  it('点検記録がある間は計測機器・点検項目・ジャンルを削除できない', async () => {
    const genre = await prisma.measuringInstrumentGenre.create({ data: { name: randomUUID() } });
    const instrument = await prisma.measuringInstrument.create({
      data: { name: '削除テスト', managementNumber: randomUUID(), genreId: genre.id }
    });
    const item = await prisma.inspectionItem.create({
      data: { genreId: genre.id, name: '点検項目', content: '点検', criteria: 'OK', method: '目視', order: 1 }
    });
    const employee = await createTestEmployee();
    recordEmployeeIds.push(employee.id);
    const record = await prisma.inspectionRecord.create({
      data: {
        measuringInstrumentId: instrument.id, inspectionItemId: item.id,
        employeeId: employee.id, result: 'PASS', inspectedAt: new Date()
      }
    });
    // ジャンルの割り当てを外し、点検項目経由の連鎖削除も確認する。
    await prisma.measuringInstrument.update({ where: { id: instrument.id }, data: { genreId: null } });
    const targets = [
      [`/api/measuring-instruments/${instrument.id}`, '点検記録のある計測機器は削除できません'],
      [`/api/inspection-items/${item.id}`, '点検記録のある点検項目は削除できません'],
      [`/api/measuring-instrument-genres/${genre.id}`, '点検記録のある点検項目を含むジャンルは削除できません']
    ] as const;
    for (const [url, message] of targets) {
      const response = await app.inject({ method: 'DELETE', url, headers: createAuthHeader(adminToken) });
      expect(response.statusCode).toBe(409);
      expect(response.json().message).toBe(message);
      expect(await prisma.inspectionRecord.findUnique({ where: { id: record.id } })).toEqual(record);
    }

    await prisma.inspectionRecord.delete({ where: { id: record.id } });
    for (const [url] of targets) {
      const response = await app.inject({ method: 'DELETE', url, headers: createAuthHeader(adminToken) });
      expect(response.statusCode).toBe(200);
    }
    expect(await prisma.measuringInstrument.findUnique({ where: { id: instrument.id } })).toBeNull();
    expect(await prisma.inspectionItem.findUnique({ where: { id: item.id } })).toBeNull();
    expect(await prisma.measuringInstrumentGenre.findUnique({ where: { id: genre.id } })).toBeNull();
  });

  it('stores uploaded genre images under PHOTO_STORAGE_DIR and serves them back', async () => {
    const tempStorageDir = await mkdtemp(path.join(tmpdir(), 'genre-image-storage-'));
    const previousFileStorageRoot = process.env.FILE_STORAGE_ROOT;
    const previousPhotoStorageDir = process.env.PHOTO_STORAGE_DIR;
    process.env.FILE_STORAGE_ROOT = tempStorageDir;
    process.env.PHOTO_STORAGE_DIR = tempStorageDir;

    try {
      const genreResponse = await app.inject({
        method: 'POST',
        url: '/api/measuring-instrument-genres',
        headers: {
          ...createAuthHeader(adminToken),
          'Content-Type': 'application/json'
        },
        payload: {
          name: `画像テスト-${randomUUID()}`
        }
      });
      expect(genreResponse.statusCode).toBe(200);
      const genre = genreResponse.json().genre as { id: string; imageUrlPrimary: string | null };
      const { body, contentType } = buildMultipartImageField('image', 'test.png', MIN_PNG, 'image/png');

      const uploadResponse = await app.inject({
        method: 'POST',
        url: `/api/measuring-instrument-genres/${genre.id}/images/1`,
        headers: { ...createAuthHeader(adminToken), 'content-type': contentType },
        payload: body
      });

      expect(uploadResponse.statusCode).toBe(200);
      const uploadedGenre = uploadResponse.json().genre as { imageUrlPrimary: string };
      expect(uploadedGenre.imageUrlPrimary).toMatch(/^\/api\/storage\/measuring-instrument-genres\/.+\.png$/);

      const filename = path.basename(uploadedGenre.imageUrlPrimary);
      const storedFilePath = path.join(tempStorageDir, 'measuring-instrument-genres', filename);
      await expect(access(storedFilePath)).resolves.toBeUndefined();

      const fileResponse = await app.inject({
        method: 'GET',
        url: uploadedGenre.imageUrlPrimary,
        headers: createAuthHeader(adminToken)
      });

      expect(fileResponse.statusCode).toBe(200);
      expect(fileResponse.headers['content-type']).toContain('image/png');
    } finally {
      if (previousFileStorageRoot == null) delete process.env.FILE_STORAGE_ROOT;
      else process.env.FILE_STORAGE_ROOT = previousFileStorageRoot;
      if (previousPhotoStorageDir == null) delete process.env.PHOTO_STORAGE_DIR;
      else process.env.PHOTO_STORAGE_DIR = previousPhotoStorageDir;
      await rm(tempStorageDir, { recursive: true, force: true });
    }
  });
});

describe('計測機器の持出の取消', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  beforeAll(async () => { app = await buildServer(); });
  afterAll(async () => { await app.close(); });

  it('取消した持出はサイネージの持出中から外れ、持ち出し直すと1件だけ出る', async () => {
    const client = await createTestClientDevice();
    const employee = await createTestEmployee();
    const { instrument, rfidTagUid } = await createTestMeasuringInstrumentWithTag();
    const headers = { 'x-client-key': client.apiKey };
    const borrow = async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/measuring-instruments/borrow',
        headers,
        payload: { instrumentTagUid: rfidTagUid, employeeTagUid: employee.nfcTagUid }
      });
      expect(response.statusCode).toBe(200);
      return response.json().loan.id as string;
    };
    const shownLoanIds = async () =>
      (await new MeasuringInstrumentLoanEventService().getTodayBorrowedRowsJst())
        .filter((row) => row.managementNumber === instrument.managementNumber)
        .map((row) => row.loanId);

    const first = await borrow();
    expect(await shownLoanIds()).toEqual([first]);

    const cancelled = await app.inject({ method: 'POST', url: '/api/tools/loans/cancel', headers, payload: { loanId: first } });
    expect(cancelled.statusCode).toBe(200);
    expect(await shownLoanIds()).toEqual([]);

    const second = await borrow();
    expect(await shownLoanIds()).toEqual([second]);
  });
});
