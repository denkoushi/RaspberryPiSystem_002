import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { buildServer } from '../../app.js';
import { prisma } from '../../lib/prisma.js';
import { createTestClientDevice, createTestEmployee } from './helpers.js';

process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/borrow_return';
process.env.JWT_ACCESS_SECRET ??= 'test-access-secret-1234567890';
process.env.JWT_REFRESH_SECRET ??= 'test-refresh-secret-1234567890';

async function cleanSelfInspectionTables() {
  await prisma.selfInspectionMeasurementValueRevision.deleteMany({});
  await prisma.selfInspectionMeasurementOperation.deleteMany({});
  await prisma.selfInspectionMeasurementActorAuthentication.deleteMany({});
  await prisma.selfInspectionInspectorMeasurementValue.deleteMany({});
  await prisma.selfInspectionInspectorEntry.deleteMany({});
  await prisma.selfInspectionMeasurementValue.deleteMany({});
  await prisma.selfInspectionLotEntryInstrumentUsage.deleteMany({});
  await prisma.selfInspectionLotEntry.deleteMany({});
  await prisma.selfInspectionRecordApproval.deleteMany({});
  await prisma.selfInspectionSession.deleteMany({});
  await prisma.partMeasurementTemplate.deleteMany({});
}

async function createSession(input: { valueKind?: 'NUMERIC' | 'JUDGEMENT' } = {}) {
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const valueKind = input.valueKind ?? 'NUMERIC';
  const template = await prisma.partMeasurementTemplate.create({
    data: {
      fhincd: `AUTH-${suffix}`,
      processGroup: 'CUTTING',
      resourceCd: `AUTH-${suffix}`.slice(0, 30),
      name: `actor auth ${suffix}`,
      selfInspectionMode: 'FIXED_COUNT',
      selfInspectionFixedCount: 1,
      items: {
        create: [
          valueKind === 'JUDGEMENT'
            ? {
                sortOrder: 0,
                datumSurface: 'A',
                measurementPoint: 'ネジ穴深さ 管用',
                measurementLabel: 'ネジ穴深さ',
                displayMarker: '1',
                markerXRatio: '0.2',
                markerYRatio: '0.4',
                valueKind: 'JUDGEMENT',
                nominalValue: null,
                lowerLimit: null,
                upperLimit: null,
                allowNegative: false,
                decimalPlaces: 0
              }
            : {
                sortOrder: 0,
                datumSurface: 'A',
                measurementPoint: 'P1',
                measurementLabel: '寸法1',
                displayMarker: '1',
                markerXRatio: '0.2',
                markerYRatio: '0.4',
                nominalValue: '10',
                lowerLimit: '9.8',
                upperLimit: '10.2',
                allowNegative: false,
                decimalPlaces: 2
              }
        ]
      }
    },
    include: { items: true }
  });
  const session = await prisma.selfInspectionSession.create({
    data: {
      sessionBusinessKey: `actor-auth:${suffix}`,
      templateId: template.id,
      productNo: `PN-${suffix}`,
      processGroup: 'CUTTING',
      resourceCd: template.resourceCd,
      fhincd: template.fhincd,
      fhinmei: 'NFC認証テスト品',
      plannedQuantity: 1,
      expectedEntryCount: 1,
      startedAt: new Date(),
      recordApprovalWorkflowStartedAt: new Date()
    }
  });
  return { session, template, templateItem: template.items[0]! };
}

describe('self-inspection actor NFC authentication and pipe judgement', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    app = await buildServer();
    await app.ready();
  });

  beforeEach(async () => {
    await cleanSelfInspectionTables();
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  async function authenticate(input: {
    sessionId: string;
    employeeTagUid: string;
    clientKey: string;
    measurementMode: 'operator' | 'inspector';
  }) {
    const response = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/self-inspection/sessions/${input.sessionId}/measurement-actor-authentications`,
      headers: { 'x-client-key': input.clientKey },
      payload: {
        employeeTagUid: input.employeeTagUid,
        measurementMode: input.measurementMode
      }
    });
    expect(response.statusCode).toBe(200);
    return response.json().authentication.id as string;
  }

  it('fails closed without a page authentication, binds it to session/mode/device, and preserves the first owner', async () => {
    const kiosk = await createTestClientDevice();
    const otherKiosk = await createTestClientDevice();
    const firstEmployee = await createTestEmployee({ displayName: '初回測定者' });
    const replacementEmployee = await createTestEmployee({ displayName: '交代測定者' });
    const { session, templateItem } = await createSession();
    const otherSession = await createSession();

    const unauthenticated = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/self-inspection/sessions/${session.id}/entries`,
      headers: { 'x-client-key': kiosk.apiKey },
      payload: { entryIndex: 0, values: [{ templateItemId: templateItem.id, value: '10.00' }] }
    });
    expect(unauthenticated.statusCode).toBe(400);

    const firstAuthenticationId = await authenticate({
      sessionId: session.id,
      employeeTagUid: firstEmployee.nfcTagUid,
      clientKey: kiosk.apiKey,
      measurementMode: 'operator'
    });
    const otherSessionAuthenticationId = await authenticate({
      sessionId: otherSession.session.id,
      employeeTagUid: firstEmployee.nfcTagUid,
      clientKey: kiosk.apiKey,
      measurementMode: 'operator'
    });

    const wrongSession = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/self-inspection/sessions/${session.id}/entries`,
      headers: { 'x-client-key': kiosk.apiKey },
      payload: {
        entryIndex: 0,
        measurementActorAuthenticationId: otherSessionAuthenticationId,
        values: [{ templateItemId: templateItem.id, value: '10.00' }]
      }
    });
    expect(wrongSession.statusCode).toBe(403);

    const wrongDevice = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/self-inspection/sessions/${session.id}/entries`,
      headers: { 'x-client-key': otherKiosk.apiKey },
      payload: {
        entryIndex: 0,
        measurementActorAuthenticationId: firstAuthenticationId,
        values: [{ templateItemId: templateItem.id, value: '10.00' }]
      }
    });
    expect(wrongDevice.statusCode).toBe(403);

    const created = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/self-inspection/sessions/${session.id}/entries`,
      headers: { 'x-client-key': kiosk.apiKey },
      payload: {
        entryIndex: 0,
        measurementActorAuthenticationId: firstAuthenticationId,
        values: [{ templateItemId: templateItem.id, value: '10.00' }]
      }
    });
    expect(created.statusCode).toBe(200);
    expect(created.json().entry.createdByEmployeeId).toBe(firstEmployee.id);

    const replacementAuthenticationId = await authenticate({
      sessionId: session.id,
      employeeTagUid: replacementEmployee.nfcTagUid,
      clientKey: kiosk.apiKey,
      measurementMode: 'operator'
    });
    const updated = await app.inject({
      method: 'PATCH',
      url: `/api/part-measurement/self-inspection/sessions/${session.id}/entries/${created.json().entry.id as string}`,
      headers: { 'x-client-key': kiosk.apiKey },
      payload: {
        ifUnmodifiedSince: created.json().entry.updatedAt as string,
        measurementActorAuthenticationId: replacementAuthenticationId,
        values: [{ templateItemId: templateItem.id, value: '10.01' }]
      }
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().entry.createdByEmployeeId).toBe(firstEmployee.id);

    const operations = await prisma.selfInspectionMeasurementOperation.findMany({
      where: { sessionId: session.id },
      orderBy: { occurredAt: 'asc' }
    });
    expect(operations.map((row) => row.authenticationId)).toEqual([
      firstAuthenticationId,
      replacementAuthenticationId
    ]);
    expect(operations.every((row) => row.operationKind === 'ENTRY_CONFIRMED')).toBe(true);
  });

  it('rate-limits repeated NFC actor authentications per kiosk', async () => {
    const kiosk = await createTestClientDevice();
    const employee = await createTestEmployee({ displayName: '認証レート制限測定者' });
    const { session } = await createSession();
    const url = `/api/part-measurement/self-inspection/sessions/${session.id}/measurement-actor-authentications`;
    const options = {
      headers: { 'x-client-key': kiosk.apiKey },
      payload: { employeeTagUid: employee.nfcTagUid, measurementMode: 'operator' }
    };

    for (let attempt = 0; attempt < 20; attempt += 1) {
      const response = await app.inject({ method: 'POST', url, ...options });
      expect(response.statusCode).toBe(200);
    }

    const limited = await app.inject({ method: 'POST', url, ...options });
    expect(limited.statusCode).toBe(429);
  });

  async function createFinalJudgementFixture() {
    const kiosk = await createTestClientDevice();
    const operator = await createTestEmployee({ displayName: '初回作業者A' });
    const editor = await createTestEmployee({ displayName: '訂正作業者B' });
    const inspector = await createTestEmployee({ displayName: '再測定検査員C' });
    const judge = await createTestEmployee({ displayName: '最終判定検査員D' });
    const { session, templateItem } = await createSession();
    await prisma.selfInspectionSession.update({
      where: { id: session.id },
      data: { decisionWorkflow: 'INSPECTOR_FINAL_JUDGEMENT' }
    });
    const auth = (employeeTagUid: string, measurementMode: 'operator' | 'inspector') =>
      authenticate({ sessionId: session.id, clientKey: kiosk.apiKey, employeeTagUid, measurementMode });
    const request = (method: 'POST' | 'PATCH', path: string, payload: object) =>
      app.inject({
        method,
        url: `/api/part-measurement/self-inspection/sessions/${session.id}/${path}`,
        headers: { 'x-client-key': kiosk.apiKey },
        payload
      });
    const created = await request('POST', 'entries', {
      entryIndex: 0,
      measurementActorAuthenticationId: await auth(operator.nfcTagUid, 'operator'),
      values: [{ templateItemId: templateItem.id, value: '10.50', outOfToleranceAcknowledged: true }]
    });
    expect(created.statusCode).toBe(200);
    const operatorEntry = created.json().entry;
    const corrected = await request('PATCH', `entries/${operatorEntry.id}`, {
      ifUnmodifiedSince: operatorEntry.updatedAt,
      measurementActorAuthenticationId: await auth(editor.nfcTagUid, 'operator'),
      values: [{ templateItemId: templateItem.id, value: '10.60', outOfToleranceAcknowledged: true }]
    });
    expect(corrected.statusCode).toBe(200);
    expect(corrected.json().entry.createdByEmployeeId).toBe(operator.id);
    const save = async (employeeTagUid: string, existing?: { id: string; updatedAt: string }, value = '10.05') =>
      request(existing ? 'PATCH' : 'POST', existing ? `inspector-entries/${existing.id}` : 'inspector-entries', {
        entryIndex: 0,
        measurementActorAuthenticationId: await auth(employeeTagUid, 'inspector'),
        ifUnmodifiedSince: existing?.updatedAt,
        values: [{ templateItemId: templateItem.id, value }]
      });
    const createInspectorEntry = async () => {
      const saved = await save(inspector.nfcTagUid);
      expect(saved.statusCode).toBe(200);
      return saved.json().entry as { id: string; updatedAt: string; values: Array<{ id: string }> };
    };
    return { session, templateItem, operator, editor, inspector, judge, auth, request, save, createInspectorEntry };
  }

  it('rejects inspector registration by an operator who corrected the entry', async () => {
    const { editor, save } = await createFinalJudgementFixture();
    const response = await save(editor.nfcTagUid);
    expect(response.statusCode).toBe(409);
    expect(response.json().message).toContain('オペレータ本人');
  });

  it('rejects stale judgement versions after a correction and accepts the current version', async () => {
    const fixture = await createFinalJudgementFixture();
    const viewed = await fixture.createInspectorEntry();
    const authenticationId = await fixture.auth(fixture.judge.nfcTagUid, 'inspector');
    const judge = (inspectorMeasurementValueId?: string) =>
      fixture.request('PATCH', `inspector-entries/${viewed.id}/judgements`, {
        measurementActorAuthenticationId: authenticationId,
        judgements: [{ templateItemId: fixture.templateItem.id, inspectorMeasurementValueId, judgementStatus: 'FINAL_OK' }]
      });

    const correction = await fixture.save(fixture.inspector.nfcTagUid, viewed, '10.06');
    expect(correction.statusCode).toBe(200);
    const correctedValue = correction.json().entry.values[0];
    const stale = await judge(viewed.values[0]!.id);
    expect(stale.statusCode).toBe(409);
    expect((await judge()).statusCode).toBe(400);
    expect(await prisma.selfInspectionInspectorMeasurementValue.findUnique({ where: { id: correctedValue.id } }))
      .toMatchObject({ finalJudgementStatus: null });
    expect(await prisma.selfInspectionMeasurementValue.findFirst({
      where: { entry: { sessionId: fixture.session.id }, templateItemId: fixture.templateItem.id }
    })).toMatchObject({ finalReviewStatus: null });
    const saved = await judge(correctedValue.id);
    expect(saved.statusCode).toBe(200);
    expect(saved.json().entry.values[0]).toMatchObject({ value: '10.06', judgementStatus: 'FINAL_OK' });
  });

  it.each(['operator', 'editor', 'judge'] as const)('rejects an inspector entry edit by %s', async (actor) => {
    const fixture = await createFinalJudgementFixture();
    const entry = await fixture.createInspectorEntry();
    const response = await fixture.save(fixture[actor].nfcTagUid, entry);
    expect(response.statusCode).toBe(409);
    expect(response.json().message).toContain(actor === 'judge' ? fixture.inspector.displayName : 'オペレータ本人');
  });

  it.each([
    [null, 400],
    ['operator', 409],
    ['editor', 409],
    ['judge', 200]
  ] as const)('requires an independent final judgement actor (%s)', async (actor, status) => {
    const fixture = await createFinalJudgementFixture();
    const entry = await fixture.createInspectorEntry();
    const authenticationId = actor ? await fixture.auth(fixture[actor].nfcTagUid, 'inspector') : undefined;
    const response = await fixture.request('PATCH', `inspector-entries/${entry.id}/judgements`, {
      measurementActorAuthenticationId: authenticationId,
      judgements: [{ templateItemId: fixture.templateItem.id, inspectorMeasurementValueId: entry.values[0]!.id, judgementStatus: 'FINAL_OK' }]
    });
    expect(response.statusCode).toBe(status);
    const value = await prisma.selfInspectionMeasurementValue.findFirstOrThrow({
      where: { entry: { sessionId: fixture.session.id, entryIndex: 0 } }
    });
    if (actor === 'judge') {
      expect(value).toMatchObject({
        approvedByUserId: fixture.judge.id,
        approvedByUsername: fixture.judge.displayName
      });
      expect(await prisma.selfInspectionMeasurementOperation.count({
        where: { sessionId: fixture.session.id, authenticationId, entryIndex: 0, mode: 'INSPECTOR' }
      })).toBe(1);
    } else {
      expect(value.finalReviewStatus).toBeNull();
      if (actor) expect(response.json().message).toContain('オペレータ本人');
    }
  });

  it('stores pipe-thread NG as a direct OK/NG judgement and permits inspector remeasurement', async () => {
    const kiosk = await createTestClientDevice();
    const operator = await createTestEmployee({ displayName: '管用測定者' });
    const inspector = await createTestEmployee({ displayName: '管用検査員' });
    const { session, templateItem } = await createSession({ valueKind: 'JUDGEMENT' });
    const operatorAuthenticationId = await authenticate({
      sessionId: session.id,
      employeeTagUid: operator.nfcTagUid,
      clientKey: kiosk.apiKey,
      measurementMode: 'operator'
    });

    const operatorSave = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/self-inspection/sessions/${session.id}/entries`,
      headers: { 'x-client-key': kiosk.apiKey },
      payload: {
        entryIndex: 0,
        measurementActorAuthenticationId: operatorAuthenticationId,
        values: [{ templateItemId: templateItem.id, judgementResult: 'FAIL' }]
      }
    });
    expect(operatorSave.statusCode).toBe(200);
    expect(operatorSave.json().entry.values[0]).toMatchObject({
      value: null,
      judgementResult: 'FAIL',
      reviewStatus: 'NOT_REQUIRED'
    });

    const afterOperator = await prisma.selfInspectionSession.findUniqueOrThrow({
      where: { id: session.id },
      select: { inspectorRemeasurementRequiredAt: true, recordApprovalRequiredAt: true }
    });
    expect(afterOperator.inspectorRemeasurementRequiredAt).toBeTruthy();
    expect(afterOperator.recordApprovalRequiredAt).toBeTruthy();

    const inspectorAuthenticationId = await authenticate({
      sessionId: session.id,
      employeeTagUid: inspector.nfcTagUid,
      clientKey: kiosk.apiKey,
      measurementMode: 'inspector'
    });
    const inspectorSave = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/self-inspection/sessions/${session.id}/inspector-entries`,
      headers: { 'x-client-key': kiosk.apiKey },
      payload: {
        entryIndex: 0,
        measurementActorAuthenticationId: inspectorAuthenticationId,
        values: [{ templateItemId: templateItem.id, judgementResult: 'FAIL' }]
      }
    });
    expect(inspectorSave.statusCode).toBe(200);
    expect(inspectorSave.json().entry.values[0]).toMatchObject({
      operatorJudgementResultSnapshot: 'FAIL',
      judgementResult: 'FAIL',
      differenceValue: null
    });
  });
});
