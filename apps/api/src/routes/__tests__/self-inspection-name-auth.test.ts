import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

import { prisma } from '../../lib/prisma.js';
import { requireMeasurementActorAuthentication } from '../../services/part-measurement/self-inspection/measurement-actor-authentication.js';
import { registerPartMeasurementRoutes } from '../part-measurement/index.js';

const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  clientDevice: { findUnique: vi.fn() },
  selfInspectionSession: { findUnique: vi.fn() },
  employee: { findFirst: vi.fn() },
  selfInspectionMeasurementActorAuthentication: { create: vi.fn(), findUnique: vi.fn() }
}));
vi.mock('../../lib/prisma.js', () => ({
  prisma: { ...db, $transaction: (run: (tx: typeof db) => unknown) => run(db) }
}));

const sessionId = randomUUID();
const employee = { id: randomUUID(), employeeCode: '1234', displayName: '田中', status: 'ACTIVE', nfcTagUid: null };
const tablet = { id: randomUUID(), apiKey: 'tablet', name: '閲覧', selfInspectionNameAuthEnabled: true };
const kiosk = { id: randomUUID(), apiKey: 'kiosk', name: 'キオスク', selfInspectionNameAuthEnabled: false };
const base = `/part-measurement/self-inspection/sessions/${sessionId}`;
const auth = db.selfInspectionMeasurementActorAuthentication;
const app = Fastify();

function byName(key?: string, payload: object = { employeeId: employee.id }) {
  return app.inject({
    method: 'POST', url: `${base}/measurement-actor-name-authentications`,
    headers: key ? { 'x-client-key': key } : {}, payload
  });
}

describe('自主検査の作業者確認', () => {
  beforeAll(async () => {
    app.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
      reply.code(error instanceof ZodError ? 400 : error.statusCode ?? 500).send({ message: error.message });
    });
    await registerPartMeasurementRoutes(app);
    await app.ready();
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => {
    vi.clearAllMocks();
    db.clientDevice.findUnique.mockImplementation(({ where }) =>
      [tablet, kiosk].find(device => device.apiKey === where.apiKey || device.id === where.id) ?? null);
    db.$queryRaw.mockResolvedValue([{ id: sessionId }]);
    db.selfInspectionSession.findUnique.mockResolvedValue({ id: sessionId, completedAt: null });
    db.employee.findFirst.mockResolvedValue(employee);
    auth.create.mockImplementation(({ data }) => ({ ...data, id: randomUUID(), authenticatedAt: new Date() }));
  });

  it.each([
    [kiosk.apiKey, 403], ['unregistered', 403], [undefined, 401]
  ] as const)('許可のないキー %s は社員検索前に拒否する', async (key, status) => {
    const response = await byName(key);
    expect(response.statusCode).toBe(status);
    expect(db.employee.findFirst).not.toHaveBeenCalled();
    expect(auth.create).not.toHaveBeenCalled();
  });

  it('許可端末のタグ未登録社員を作業者として記録し、同じ端末の保存でのみ受け付ける', async () => {
    const response = await byName(tablet.apiKey);
    expect(response.statusCode).toBe(200);
    const { authentication } = response.json();
    expect(authentication).toMatchObject({ measurementMode: 'operator', employee: { id: employee.id } });
    expect(db.employee.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: employee.id } }));
    const { data } = auth.create.mock.calls[0][0];
    expect(data).toMatchObject({
      sessionId, mode: 'OPERATOR', employeeId: employee.id, employeeNameSnapshot: '田中',
      employeeNfcTagUidSnapshot: null, clientDeviceId: tablet.id
    });
    auth.findUnique.mockResolvedValue({ ...data, id: authentication.id, employee });
    const check = (clientDeviceId: string) => requireMeasurementActorAuthentication(prisma, {
      sessionId, authenticationId: authentication.id, mode: 'OPERATOR', clientDeviceId
    });
    await expect(check(tablet.id)).resolves.toMatchObject({ employeeId: employee.id });
    await expect(check(kiosk.id)).rejects.toMatchObject({ statusCode: 403 });
    db.clientDevice.findUnique.mockResolvedValueOnce({ ...tablet, selfInspectionNameAuthEnabled: false });
    await expect(check(tablet.id)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('検査員モードの指定や無効な社員を受け付けない', async () => {
    expect((await byName(tablet.apiKey, { employeeId: employee.id, measurementMode: 'inspector' })).statusCode).toBe(400);
    db.employee.findFirst.mockResolvedValueOnce({ ...employee, status: 'INACTIVE' });
    expect((await byName(tablet.apiKey)).statusCode).toBe(403);
    expect(auth.create).not.toHaveBeenCalled();
  });

  it('名前確認が無効でもキオスクのNFC認証は従来のタグを記録する', async () => {
    db.employee.findFirst.mockResolvedValueOnce({ ...employee, nfcTagUid: 'NFC-1' });
    const response = await app.inject({
      method: 'POST', url: `${base}/measurement-actor-authentications`,
      headers: { 'x-client-key': kiosk.apiKey }, payload: { employeeTagUid: 'NFC-1', measurementMode: 'operator' }
    });
    expect(response.statusCode).toBe(200);
    expect(auth.create.mock.calls[0][0].data).toMatchObject({
      employeeNfcTagUidSnapshot: 'NFC-1', clientDeviceId: kiosk.id
    });
  });
});
