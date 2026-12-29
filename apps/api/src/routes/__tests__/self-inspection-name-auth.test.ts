import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

import { prisma } from '../../lib/prisma.js';
import { resolveInspectorRegistrationForSave } from '../../services/part-measurement/self-inspection/entry-registration.js';
import { requireMeasurementActorAuthentication } from '../../services/part-measurement/self-inspection/measurement-actor-authentication.js';
import { registerPartMeasurementRoutes } from '../part-measurement/index.js';

const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  clientDevice: { findUnique: vi.fn() },
  selfInspectionSession: { findUnique: vi.fn() },
  employee: { findFirst: vi.fn(), findUnique: vi.fn() },
  selfInspectionRegistrationPolicyConfig: { findUnique: vi.fn() },
  selfInspectionMeasurementOperation: { findFirst: vi.fn() },
  selfInspectionLotEntry: { findMany: vi.fn().mockResolvedValue([]) },
  selfInspectionMeasurementValue: { updateMany: vi.fn() },
  selfInspectionRecordApproval: { create: vi.fn() },
  selfInspectionReductionApprover: { findMany: vi.fn(), upsert: vi.fn() },
  selfInspectionChangePoint: { create: vi.fn() },
  selfInspectionMeasurementActorAuthentication: { create: vi.fn(), findUnique: vi.fn() }
}));
vi.mock('../../lib/prisma.js', () => ({
  prisma: { ...db, $executeRaw: vi.fn().mockResolvedValue(0), $transaction: (run: (tx: typeof db) => unknown) => run(db) }
}));

vi.mock('../../services/part-measurement/self-inspection/serialization.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../services/part-measurement/self-inspection/serialization.js')>(),
  buildRecordApprovalReadiness: () => ({ state: 'approvable' }),
  loadPendingReviewCountsBySessionIds: () => new Map(),
  serializeSessionSummary: ({ id }: { id: string }) => ({ id })
}));
vi.mock('../../services/part-measurement/self-inspection-participant-names.query.js', () => ({
  loadParticipantSummariesBySessionIds: () => new Map()
}));
vi.mock('../../services/part-measurement/self-inspection-registration-policy-access.service.js', () => ({
  SelfInspectionRegistrationPolicyAccessService: class { requireAccessPassword = vi.fn() }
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

const reduction = '/part-measurement/self-inspection/reduction';
const approval = `${base}/record-approval/approve`;
const part = { fhincd: 'MD1', processGroup: 'cutting', resourceCd: '581' };
const change = { ...part, kind: 'TOOL_CHANGE' };
const decision = { ...part, periodDays: 90, cpkThreshold: 1.33, direction: 'reduce',
  expectedTarget: { mode: 'fixed_count', fixedCount: 5 } };
function postName(key: string, url: string, extra: object = {}) {
  return app.inject({ method: 'POST', url, headers: { 'x-client-key': key }, payload: { employeeId: employee.id, ...extra } });
}

describe('自主検査の名前確認', () => {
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
    db.employee.findUnique.mockResolvedValue(employee);
    db.selfInspectionReductionApprover.findMany.mockResolvedValue([]);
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

  it.each([
    [`${base}/measurement-actor-name-authentications`, { measurementMode: 'inspector' }],
    [approval, {}],
    [`${reduction}/change-points`, change],
    [`${reduction}/decisions`, decision],
    [`${reduction}/approvers`, { accessPassword: 'test' }]
  ] as const)('未許可端末は %s で社員検索前に403', async (url, extra) => {
    expect((await postName(kiosk.apiKey, url, extra)).statusCode).toBe(403);
    expect(db.employee.findFirst).not.toHaveBeenCalled();
    expect(db.employee.findUnique).not.toHaveBeenCalled();
  });

  it('許可端末の検査員は認証と測定に氏名・コードを残す', async () => {
    const response = await byName(tablet.apiKey, { employeeId: employee.id, measurementMode: 'inspector' });
    expect(response.statusCode).toBe(200);
    const actor = auth.create.mock.calls[0][0].data;
    expect(actor).toMatchObject({ mode: 'INSPECTOR', employeeNfcTagUidSnapshot: null });
    await expect(resolveInspectorRegistrationForSave(null, actor, {}, { requireMeasuringInstrumentTag: false }))
      .resolves.toMatchObject({ inspectorEmployeeId: employee.id, inspectorEmployeeCodeSnapshot: '1234',
        inspectorEmployeeNameSnapshot: '田中', inspectorEmployeeNfcTagUidSnapshot: null });
  });

  it('許可端末の記録承認では社員にタグがあってもUIDを残さない', async () => {
    db.selfInspectionSession.findUnique.mockResolvedValue({ id: sessionId, completedAt: new Date(),
      recordApprovalRequiredAt: new Date(), template: { items: [] }, entries: [], inspectorEntries: [] });
    db.employee.findFirst.mockResolvedValue({ ...employee, nfcTagUid: 'unused' });
    expect((await postName(tablet.apiKey, approval)).statusCode).toBe(200);
    expect(db.selfInspectionRecordApproval.create.mock.calls[0][0].data).toMatchObject({
      approverEmployeeId: employee.id, approverEmployeeCodeSnapshot: '1234', approverEmployeeNameSnapshot: '田中',
      approverEmployeeNfcTagUidSnapshot: null, clientDeviceId: tablet.id
    });
  });

  it('名前確認でも測定した本人の承認は拒否する', async () => {
    db.selfInspectionSession.findUnique.mockResolvedValue({ id: sessionId, recordApprovalRequiredAt: new Date(),
      template: {}, entries: [{ createdByEmployeeId: employee.id }], inspectorEntries: [] });
    expect((await postName(tablet.apiKey, approval)).statusCode).toBe(403);
    expect(db.selfInspectionRecordApproval.create).not.toHaveBeenCalled();
  });

  it('許可端末で変化点を記録する', async () => {
    db.selfInspectionChangePoint.create.mockResolvedValue({ occurredAt: new Date() });
    expect((await postName(tablet.apiKey, `${reduction}/change-points`, change)).statusCode).toBe(200);
    expect(db.selfInspectionChangePoint.create.mock.calls[0][0].data).toMatchObject({
      recordedByEmployeeId: employee.id, recordedByEmployeeCodeSnapshot: '1234', recordedByEmployeeNameSnapshot: '田中'
    });
  });

  it('許可端末で削減承認者を追加する', async () => {
    expect((await postName(tablet.apiKey, `${reduction}/approvers`, { accessPassword: 'test' })).statusCode).toBe(200);
    expect(db.selfInspectionReductionApprover.upsert.mock.calls[0][0].create.employeeId).toBe(employee.id);
  });

  it('許可端末でも削減承認者に登録されていなければ403', async () => {
    db.selfInspectionReductionApprover.findMany.mockResolvedValue([{ employeeId: 'other' }]);
    expect((await postName(tablet.apiKey, `${reduction}/decisions`, decision)).statusCode).toBe(403);
  });

  it('無効な社員を受け付けない', async () => {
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
